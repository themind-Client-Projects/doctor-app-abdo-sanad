import { Prisma } from "@prisma/client";
import { TX_OPTIONS, prisma } from "@/lib/prisma";
import { PROVIDER_SLOT, isProviderRole } from "@/lib/order-slots";
import { formatCurrency } from "@/lib/format";
import { unsettledOrderWhere } from "@/server/services/commission";
import { logAction } from "@/server/services/audit";

/**
 * A partner's wallet as the OWNER moves it — payouts, adjustments and debts.
 *
 * Settlement (`commission.ts`) is the only thing that EARNS money into a
 * wallet: it credits `balance` and `totalEarnings` together, per settled order.
 * Everything here is the owner acting on that money afterwards, and none of it
 * touches `totalEarnings` — a payout is money leaving the platform to the
 * partner, not money the partner stops having earned.
 *
 * The rule this module exists to enforce: THE LEDGER AND THE BALANCE MOVE
 * TOGETHER. `POST /api/wallets/[partnerId]/transfers` inserted a Transaction
 * row and never touched `Wallet.balance`, so a payout appeared in the history
 * while the balance kept showing money already paid out — and a DEBIT had no
 * guard, so nothing stopped paying out more than was held.
 */

const D = Prisma.Decimal;

export class PartnerWalletError extends Error {
  constructor(
    readonly code: "INSUFFICIENT_BALANCE" | "NOT_FOUND" | "ALREADY_SETTLED" | "DEBTS_OPEN" | "KEY_REUSED",
    message: string
  ) {
    super(message);
    this.name = "PartnerWalletError";
  }
}

/** A row with this id exists already — here, a movement with the same key. */
const isUniqueClash = (error: unknown) => (error as { code?: string } | null)?.code === "P2002";

/** The partner, and their wallet — made on first use. Onboarding makes one, but
 *  a complex's owner and older partners have none, and a debt recorded on them
 *  was counted in the total and shown on no row. */
async function partnerWithWallet(tx: Prisma.TransactionClient, partnerId: string) {
  const partner = await tx.partner.findUnique({
    where: { id: partnerId },
    select: { id: true, name: true, userId: true, wallet: true },
  });
  if (!partner) throw new PartnerWalletError("NOT_FOUND", "الشريك غير موجود");
  const wallet =
    partner.wallet ?? (await tx.wallet.upsert({ where: { partnerId }, update: {}, create: { partnerId } }));
  return { ...partner, wallet };
}

const OPEN_DEBT = { notIn: ["paid", "cancelled"] };

/**
 * Pay a partner out (DEBIT) or adjust them up (CREDIT) — atomically.
 *
 * The DEBIT guard is in the UPDATE's own predicate, the same pattern as the
 * patient wallet: a read-then-write check is a race two concurrent payouts
 * both win.
 *
 * `key` is made by the caller, once per form, and becomes the movement's own
 * id. The primary key is then what refuses a second payment when an answer was
 * lost and the button pressed again: the first movement is returned instead.
 */
export async function recordPartnerTransfer(params: {
  partnerId: string;
  type: "CREDIT" | "DEBIT";
  amount: number | Prisma.Decimal;
  description?: string;
  orderId?: string | null;
  adminId: string;
  key?: string;
}) {
  const amount = new D(params.amount);

  /** What this key already did, if anything. */
  const earlier = async () => {
    if (!params.key) return null;
    const row = await prisma.transaction.findUnique({ where: { id: params.key }, include: { wallet: true } });
    if (!row) return null;
    const { wallet, ...transaction } = row;
    if (wallet.partnerId !== params.partnerId || row.type !== params.type || !row.amount.equals(amount)) {
      throw new PartnerWalletError("KEY_REUSED", "سُجّلت عملية مختلفة بهذا النموذج — أغلقه وافتحه من جديد");
    }
    return { transaction, wallet, repeated: true };
  };

  const done = await earlier();
  if (done) return done;

  try {
    return await prisma.$transaction(async (tx) => {
      const partner = await partnerWithWallet(tx, params.partnerId);
      const wallet = partner.wallet;

      if (params.type === "DEBIT") {
        // Cash the partner still holds for the app (#38/#39) comes first: paying
        // out a balance while they owe more than it let the money leave twice —
        // the payout, and the cash never handed back. Net the debt against the
        // balance («خصم من رصيده») first, then pay out what remains.
        const open = await tx.debt.aggregate({
          where: { partnerId: params.partnerId, status: OPEN_DEBT },
          _sum: { amount: true },
        });
        const owed = open._sum.amount ?? new D(0);
        // The debt is part of the predicate too: checked before it, two payouts
        // at once each saw room for themselves and together left less than owed.
        const { count } = await tx.wallet.updateMany({
          where: { id: wallet.id, balance: { gte: amount.plus(owed) } },
          data: { balance: { decrement: amount } },
        });
        if (count === 0) {
          const held = (await tx.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balance;
          throw owed.gt(0) && amount.lte(held)
            ? new PartnerWalletError(
                "DEBTS_OPEN",
                `على الشريك مبالغ مستحقة للتطبيق بقيمة ${formatCurrency(owed.toString())} — سدّدها من رصيده أولاً ثم حوّل الباقي`
              )
            : new PartnerWalletError(
                "INSUFFICIENT_BALANCE",
                `المبلغ أكبر من رصيد الشريك (${formatCurrency(held.toString())})`
              );
        }
      } else {
        await tx.wallet.update({ where: { id: wallet.id }, data: { balance: { increment: amount } } });
      }

      const transaction = await tx.transaction.create({
        data: {
          ...(params.key ? { id: params.key } : {}),
          walletId: wallet.id,
          amount,
          type: params.type,
          kind: params.type === "DEBIT" ? "PAYOUT" : "ADJUSTMENT",
          description:
            params.description?.trim() ||
            (params.type === "DEBIT" ? "تحويل إلى الشريك" : "إضافة رصيد من الإدارة"),
          orderId: params.orderId ?? null,
        },
      });

      await logAction(
        {
          userId: params.adminId,
          action: params.type === "DEBIT" ? "تحويل مستحقات إلى شريك" : "إضافة رصيد لمحفظة شريك",
          entityType: "partner_wallet",
          entityId: params.partnerId,
          subject: partner.name,
          details: { amount: amount.toString(), type: params.type, transactionId: transaction.id },
        },
        tx
      );

      await notifyPartner(tx, partner.userId, {
        title: params.type === "DEBIT" ? "حُوّلت إليك مستحقاتك" : "أُضيف رصيد إلى محفظتك",
        body: `${formatCurrency(amount.toString())} — ${transaction.description}`,
        type: "wallet",
      });

      const updated = await tx.wallet.findUniqueOrThrow({ where: { id: wallet.id } });
      return { transaction, wallet: updated, repeated: false };
    }, TX_OPTIONS);
  } catch (error) {
    // The same key at the same moment: whichever way the second one failed —
    // on the key, or on the balance the first had just taken — the first stands.
    if (params.key && (isUniqueClash(error) || error instanceof PartnerWalletError)) {
      const first = await earlier();
      if (first) return first;
    }
    throw error;
  }
}

/* ---------------------------------- debts --------------------------------- */

/** A debt past its due date that nobody has settled. Computed, never stored —
 *  a status column would need a job to flip it, and would be wrong until then. */
export function debtState(debt: { status: string; dueDate: Date }, now = new Date()) {
  if (debt.status === "paid") return "paid" as const;
  if (debt.status === "cancelled") return "cancelled" as const;
  return debt.dueDate < now ? ("overdue" as const) : ("pending" as const);
}

/** A line in the partner's own feed about their account with the platform. */
export async function notifyPartner(
  tx: Prisma.TransactionClient,
  userId: string | null,
  notice: { title: string; body: string; type: "debt" | "invoice" | "wallet" }
) {
  if (userId) await tx.notification.create({ data: { userId, ...notice } });
}

/** Money the partner owes the platform — a penalty, an advance, a correction. */
export async function recordDebt(params: {
  partnerId: string;
  amount: number;
  reason: string;
  dueDate: Date;
  adminId: string;
}) {
  return prisma.$transaction(async (tx) => {
    const partner = await partnerWithWallet(tx, params.partnerId);
    const debt = await tx.debt.create({
      data: {
        partnerId: partner.id,
        amount: new D(params.amount),
        reason: params.reason,
        dueDate: params.dueDate,
        status: "pending",
      },
    });

    await logAction(
      {
        userId: params.adminId,
        action: "تسجيل دين على شريك",
        entityType: "debt",
        entityId: debt.id,
        subject: partner.name,
        details: { amount: String(params.amount), reason: params.reason },
      },
      tx
    );

    // The partner has to learn they owe money, not discover it in a statement.
    await notifyPartner(tx, partner.userId, {
      title: "تم تسجيل مبلغ مستحق عليك",
      body: `${formatCurrency(params.amount)} — ${params.reason}`,
      type: "debt",
    });

    return debt;
  }, TX_OPTIONS);
}

/**
 * Withdraw a debt that should not have been recorded.
 *
 * The only way out of a mistake was «سُدِّد خارجياً», which records a payment
 * nobody made. The row stays, marked ملغى, with the reason in the log.
 */
export async function cancelDebt(params: { debtId: string; partnerId: string; reason: string; adminId: string }) {
  return prisma.$transaction(async (tx) => {
    const debt = await tx.debt.findFirst({
      where: { id: params.debtId, partnerId: params.partnerId },
      include: { partner: { select: { name: true, userId: true } } },
    });
    if (!debt) throw new PartnerWalletError("NOT_FOUND", "الدين غير موجود");
    const { count } = await tx.debt.updateMany({
      where: { id: debt.id, status: OPEN_DEBT },
      data: { status: "cancelled" },
    });
    if (count === 0) throw new PartnerWalletError("ALREADY_SETTLED", "هذا الدين مُسدَّد أو ملغى مسبقاً");

    await logAction(
      {
        userId: params.adminId,
        action: "إلغاء دين على شريك",
        entityType: "debt",
        entityId: debt.id,
        subject: debt.partner.name,
        details: { amount: debt.amount.toString(), debt: debt.reason, reason: params.reason },
      },
      tx
    );
    await notifyPartner(tx, debt.partner.userId, {
      title: "أُلغي مبلغ كان مستحقاً عليك",
      body: [formatCurrency(debt.amount.toString()), debt.reason].filter(Boolean).join(" — "),
      type: "debt",
    });
    return tx.debt.findUniqueOrThrow({ where: { id: debt.id } });
  }, TX_OPTIONS);
}

/**
 * Close a debt — paid in cash/bank, or taken out of the partner's own balance.
 *
 * `fromWallet` debits the wallet and records the Transaction in the SAME
 * transaction that marks the debt paid, with the balance guard in the
 * predicate: a debt settled from money the partner does not have would leave a
 * negative balance and a debt that reads as paid.
 */
export async function settleDebt(params: {
  debtId: string;
  partnerId: string;
  fromWallet: boolean;
  adminId: string;
}) {
  return prisma.$transaction(async (tx) => {
    // Scoped to the partner in the URL, so a debt id from another partner is a
    // not-found rather than a settlement against the wrong account.
    const debt = await tx.debt.findFirst({
      where: { id: params.debtId, partnerId: params.partnerId },
      include: { partner: { select: { name: true, userId: true } } },
    });
    if (!debt) throw new PartnerWalletError("NOT_FOUND", "الدين غير موجود");
    if (debt.status === "paid" || debt.status === "cancelled") {
      throw new PartnerWalletError("ALREADY_SETTLED", "هذا الدين مُسدَّد مسبقاً");
    }

    if (params.fromWallet) {
      const wallet = await tx.wallet.findUnique({ where: { partnerId: params.partnerId } });
      if (!wallet) throw new PartnerWalletError("INSUFFICIENT_BALANCE", "لا رصيد لهذا الشريك ليُخصم منه");

      // As much as the balance covers. A nurse holding 50,000 cash with a
      // 35,000 share used to be stuck: the debt could only be settled whole,
      // so the balance could not be set against it. Now the 35,000 goes to the
      // debt and 15,000 stays owed — what they actually hand back.
      const paid = D.min(wallet.balance, debt.amount);
      if (paid.lte(0)) {
        throw new PartnerWalletError(
          "INSUFFICIENT_BALANCE",
          "لا رصيد لهذا الشريك ليُخصم منه"
        );
      }
      const { count } = await tx.wallet.updateMany({
        where: { id: wallet.id, balance: { gte: paid } },
        data: { balance: { decrement: paid } },
      });
      if (count === 0) throw new PartnerWalletError("INSUFFICIENT_BALANCE", "تغيّر رصيد الشريك للتو — أعد المحاولة");

      await tx.transaction.create({
        data: {
          walletId: wallet.id,
          amount: paid,
          type: "DEBIT",
          kind: "DEBT",
          description: `تسديد دين — ${debt.reason ?? ""}`.trim(),
        },
      });

      if (paid.lt(debt.amount)) {
        // Part-paid: the debt now holds what is still owed, and stays open.
        const n = await tx.debt.updateMany({
          where: { id: debt.id, status: OPEN_DEBT, amount: debt.amount },
          data: { amount: debt.amount.minus(paid) },
        });
        if (n.count === 0) throw new PartnerWalletError("ALREADY_SETTLED", "تغيّر الدين للتو — أعد المحاولة");
        await logAction(
          {
            userId: params.adminId,
            action: "تسديد جزئي لدين من رصيد الشريك",
            entityType: "debt",
            entityId: debt.id,
            subject: debt.partner.name,
            details: { paid: paid.toString(), remaining: debt.amount.minus(paid).toString() },
          },
          tx
        );
        await notifyPartner(tx, debt.partner.userId, {
          title: "سُدِّد جزء من دينك من رصيد محفظتك",
          body: [
            `خُصم ${formatCurrency(paid.toString())} وبقي ${formatCurrency(debt.amount.minus(paid).toString())}`,
            debt.reason,
          ]
            .filter(Boolean)
            .join(" — "),
          type: "debt",
        });
        return tx.debt.findUniqueOrThrow({ where: { id: debt.id } });
      }
    }

    // Only a debt still open can be closed — the status is in the predicate,
    // so two admins settling the same debt cannot both debit the wallet.
    const { count } = await tx.debt.updateMany({
      where: { id: debt.id, status: OPEN_DEBT },
      data: { status: "paid" },
    });
    if (count === 0) throw new PartnerWalletError("ALREADY_SETTLED", "هذا الدين مُسدَّد مسبقاً");

    await logAction(
      {
        userId: params.adminId,
        action: params.fromWallet ? "تسديد دين من رصيد الشريك" : "تسجيل تسديد دين",
        entityType: "debt",
        entityId: debt.id,
        subject: debt.partner.name,
        details: { amount: debt.amount.toString(), fromWallet: params.fromWallet },
      },
      tx
    );
    await notifyPartner(tx, debt.partner.userId, {
      title: params.fromWallet ? "سُدِّد دينك من رصيد محفظتك" : "سُجِّل تسديد دينك",
      body: [formatCurrency(debt.amount.toString()), debt.reason].filter(Boolean).join(" — "),
      type: "debt",
    });

    return tx.debt.findUniqueOrThrow({ where: { id: debt.id } });
  }, TX_OPTIONS);
}

/* --------------------------------- dues ----------------------------------- */

/**
 * "المستحقات" — the value of work delivered and not yet settled: the orders'
 * full price, before the platform's share comes out of it. The screens say so.
 *
 * NOT `Wallet.pendingAmount`: that column is a number nothing maintains, and it
 * read zero for every partner on the owner's screen. This is the same figure
 * the partner's own earnings screen already computes — completed, priced,
 * unsettled orders in the one slot this partner's type occupies.
 */
export async function partnerDues(partnerId: string): Promise<Prisma.Decimal> {
  const partner = await prisma.partner.findUnique({
    where: { id: partnerId },
    select: { type: true },
  });
  if (!partner || !isProviderRole(partner.type)) return new D(0);

  const slot = PROVIDER_SLOT[partner.type];
  const result = await prisma.order.aggregate({
    where: unsettledOrderWhere({ [slot]: partnerId }),
    _sum: { totalAmount: true },
  });
  return result._sum.totalAmount ?? new D(0);
}
