import { Prisma } from "@prisma/client";
import { prisma, TX_OPTIONS } from "@/lib/prisma";
import { formatCurrency } from "@/lib/format";
import { logAction } from "./audit";
import { notifyPatient } from "./patient-notices";

/**
 * The patient wallet — a prepaid balance the patient spends, distinct from
 * `Wallet`, which is the provider EARNINGS ledger `settleOrder` writes.
 *
 * One invariant governs everything here: **balance == sum of transactions**.
 * Every mutation therefore writes the movement and adjusts the balance inside
 * the SAME transaction, and the balance is never assigned — only incremented,
 * so two concurrent debits cannot both read the old value and write back a
 * total that forgets one of them.
 */

/** Money is Decimal end to end; a float would drift on the third IQD. */
const D = Prisma.Decimal;

export class InsufficientBalance extends Error {
  constructor(
    readonly balance: string,
    readonly required: string
  ) {
    super("الرصيد غير كافٍ");
    this.name = "InsufficientBalance";
  }
}

export type WalletReason = "TOPUP" | "PAYMENT" | "REFUND" | "REWARD";

/**
 * Resolve the wallet, creating it on first use so an older account still works.
 *
 * `upsert` is NOT atomic against a unique constraint: Prisma reads, then
 * writes. Two requests arriving together both see "no wallet" and both insert,
 * and the loser gets P2002 — which `withAuth` maps to a 409. That is exactly
 * what the patient app produced, because React's dev double-invoke fires the
 * wallet fetch twice at once.
 *
 * So the insert ignores a row that is already there, and the wallet is read
 * after it: whichever request lost the race gets the one the winner made.
 */
export async function ensureWallet(userId: string, tx: Prisma.TransactionClient = prisma) {
  const existing = await tx.patientWallet.findUnique({ where: { userId } });
  if (existing) return existing;

  // ON CONFLICT DO NOTHING, then read. Catching the unique clash and reading
  // again only worked outside a transaction: inside one, Postgres refuses every
  // statement after the failed insert, so two first top-ups at the same moment
  // answered 500.
  await tx.patientWallet.createMany({ data: [{ userId }], skipDuplicates: true });
  return tx.patientWallet.findUniqueOrThrow({ where: { userId } });
}

export type CreditParams = {
  userId: string;
  amount: number | Prisma.Decimal;
  reason: Extract<WalletReason, "TOPUP" | "REFUND" | "REWARD">;
  description?: string;
  orderId?: string | null;
  /** Made by the form, once; becomes the movement's id. See `adjustByAdmin`. */
  key?: string;
};

/**
 * Add money to a patient's wallet — the admin top-up ("admin can add money to
 * wallet"), and also how a refund lands.
 *
 * Pass `tx` to join a caller's transaction. A payment settlement has to mark
 * the intent settled and credit the balance atomically: done separately, a
 * failure between them leaves the intent flagged as paid with no money added,
 * and every webhook retry short-circuits on "already settled" — so the patient
 * pays and silently receives nothing.
 */
export async function creditWallet(params: CreditParams, tx?: Prisma.TransactionClient) {
  const amount = new D(params.amount);
  if (amount.lte(0)) throw new Error("المبلغ يجب أن يكون أكبر من صفر");

  if (tx) return creditIn(tx, params, amount);
  return prisma.$transaction((inner) => creditIn(inner, params, amount), TX_OPTIONS);
}

async function creditIn(
  tx: Prisma.TransactionClient,
  params: CreditParams,
  amount: Prisma.Decimal
) {
  {
    const wallet = await ensureWallet(params.userId, tx);

    await tx.patientTransaction.create({
      data: {
        ...(params.key ? { id: params.key } : {}),
        walletId: wallet.id,
        orderId: params.orderId ?? null,
        amount,
        type: "CREDIT",
        reason: params.reason,
        description: params.description ?? null,
      },
    });

    // Money arriving is an action on the patient's record. A membership's own
    // refund (no order on it) is told by the membership notice instead.
    if (params.reason !== "REFUND" || params.orderId) {
      await notifyPatient(
        params.userId,
        {
          title: params.reason === "REFUND" ? "استُرجع مبلغ إلى محفظتك" : "أُضيف مبلغ إلى محفظتك",
          body: [formatCurrency(Number(amount)), params.description].filter(Boolean).join(" — "),
          type: "wallet",
        },
        tx
      );
    }

    // `increment`, not a computed assignment: two concurrent credits must not
    // both read the same starting balance and write back a total missing one.
    return tx.patientWallet.update({
      where: { id: wallet.id },
      data: { balance: { increment: amount } },
    });
  }
}

/**
 * Take money out — what "the wallet should decrease after going to a doctor or
 * a lab" means in practice.
 *
 * Refuses to overdraw. The check and the write are in one transaction and the
 * update carries the balance condition in its own predicate, so a double-tap
 * cannot pass the check twice and drive the balance negative.
 */
export type DebitParams = {
  userId: string;
  amount: number | Prisma.Decimal;
  description?: string;
  orderId?: string | null;
  key?: string;
};

export async function debitWallet(params: DebitParams, tx?: Prisma.TransactionClient) {
  const amount = new D(params.amount);
  if (amount.lte(0)) throw new Error("المبلغ يجب أن يكون أكبر من صفر");

  // Joins a caller's transaction, exactly as `creditWallet` does. Buying a
  // membership has to take the money and grant the membership atomically:
  // separately, a failure between them charges the patient and hands them
  // nothing, which is the one outcome that must be impossible. This function
  // opened its own transaction and so could not be nested, which is the
  // asymmetry that made that impossible to write correctly.
  if (tx) return debitIn(tx, params, amount);
  return prisma.$transaction((inner) => debitIn(inner, params, amount), TX_OPTIONS);
}

async function debitIn(
  tx: Prisma.TransactionClient,
  params: DebitParams,
  amount: Prisma.Decimal
) {
  const wallet = await ensureWallet(params.userId, tx);

  // The guard lives in the WHERE clause, not in an `if` above it: an `if`
  // that reads the balance and then updates is a race two concurrent
  // requests both win.
  const { count } = await tx.patientWallet.updateMany({
    where: { id: wallet.id, balance: { gte: amount } },
    data: { balance: { decrement: amount } },
  });

  if (count === 0) {
    throw new InsufficientBalance(wallet.balance.toString(), amount.toString());
  }

  const transaction = await tx.patientTransaction.create({
    data: {
      ...(params.key ? { id: params.key } : {}),
      walletId: wallet.id,
      orderId: params.orderId ?? null,
      amount,
      type: "DEBIT",
      reason: "PAYMENT",
      description: params.description ?? null,
    },
  });

  const updated = await tx.patientWallet.findUniqueOrThrow({ where: { id: wallet.id } });
  // The transaction id comes back so a caller can record WHICH debit paid for
  // what it just created — the audit trail from a membership back to the money.
  return Object.assign(updated, { transactionId: transaction.id });
}

/** The key was used for a different movement — a form reopened with a stale key. */
export class AdjustmentKeyReused extends Error {}

/**
 * The owner adding or taking money by hand.
 *
 * The movement, its log line and the patient's notice are ONE transaction. The
 * log was written after the money moved, so a failure there answered «فشل» over
 * a credit that had happened — and the retry credited twice. `key` closes the
 * same hole for an answer lost on the way back: it is the movement's primary
 * key, so a repeat finds the first and moves nothing.
 */
export async function adjustByAdmin(params: {
  patient: { id: string; name: string | null };
  direction: "CREDIT" | "DEBIT";
  amount: number;
  reason: Extract<WalletReason, "TOPUP" | "REFUND" | "REWARD">;
  description?: string;
  adminId: string;
  key?: string;
}): Promise<{ balance: Prisma.Decimal; repeated: boolean }> {
  const { patient, direction, key } = params;
  const amount = new D(params.amount);

  const earlier = async () => {
    if (!key) return null;
    const row = await prisma.patientTransaction.findUnique({ where: { id: key }, include: { wallet: true } });
    if (!row) return null;
    if (row.wallet.userId !== patient.id || row.type !== direction || !row.amount.equals(amount)) {
      throw new AdjustmentKeyReused("سُجّلت عملية مختلفة بهذا النموذج — أغلقه وافتحه من جديد");
    }
    return { balance: row.wallet.balance, repeated: true };
  };

  const done = await earlier();
  if (done) return done;

  try {
    return await prisma.$transaction(async (tx) => {
      const wallet =
        direction === "CREDIT"
          ? await creditWallet(
              {
                userId: patient.id,
                amount,
                reason: params.reason,
                description: params.description ?? "إيداع من الإدارة",
                key,
              },
              tx
            )
          : await debitWallet(
              { userId: patient.id, amount, description: params.description ?? "خصم من الإدارة", key },
              tx
            );

      // `creditWallet` tells the patient itself; money taken away was silent.
      if (direction === "DEBIT") {
        await notifyPatient(
          patient.id,
          {
            title: "خُصم مبلغ من محفظتك",
            body: [formatCurrency(params.amount), params.description].filter(Boolean).join(" — "),
            type: "wallet",
          },
          tx
        );
      }

      // Money moved by hand is the first thing anyone asks about later.
      const subject = patient.name ?? patient.id;
      await logAction(
        {
          userId: params.adminId,
          action: `${direction === "CREDIT" ? "إيداع" : "خصم"} ${formatCurrency(params.amount)} ${
            direction === "CREDIT" ? "إلى" : "من"
          } محفظة ${subject}`,
          entityType: "patient_wallet",
          entityId: patient.id,
          subject,
          details: { direction, amount: params.amount, ...(direction === "CREDIT" ? { reason: params.reason } : {}) },
        },
        tx
      );
      return { balance: wallet.balance, repeated: false };
    }, TX_OPTIONS);
  } catch (error) {
    // Two at the same moment: however the second failed, the first stands.
    if (key && ((error as { code?: string } | null)?.code === "P2002" || error instanceof InsufficientBalance)) {
      const first = await earlier();
      if (first) return first;
    }
    throw error;
  }
}

/** The owner's answer #43: a visit to the clinic is paid in cash at the clinic. */
export const walletMayPay = (serviceType: string) => serviceType !== "IN_PERSON_CONSULT";

/**
 * Pay for an order from the wallet, if the admin has switched electronic
 * deduction on.
 *
 * Returns `null` when the flag is off, so the caller falls through to whatever
 * payment method the order already carries rather than silently doing nothing.
 * The flag is read here — not at the call site — so there is exactly one place
 * that decides whether deduction happens.
 */
export async function payOrderFromWallet(orderId: string) {
  const flag = await prisma.featureFlag.findUnique({
    where: { key: "booking.electronic_deduction" },
    select: { isEnabled: true },
  });
  if (!flag?.isEnabled) return null;

  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      patientId: true,
      totalAmount: true,
      paymentStatus: true,
      serviceType: true,
    },
  });
  if (!order?.totalAmount || !walletMayPay(order.serviceType)) return null;
  // Never charge twice for the same order.
  if (order.paymentStatus === "PAID") return null;
  const totalAmount = order.totalAmount;

  // ONE transaction: the order is claimed as paid and the wallet debited
  // together. They were two writes, so a failure between them left the
  // patient charged with the order still UNPAID — never refundable, and at
  // «مكتمل» the provider then asked them for the cash again. The claim's
  // `paymentStatus` condition also makes two concurrent payments one.
  return prisma.$transaction(async (tx) => {
    const claim = await tx.order.updateMany({
      where: { id: order.id, paymentStatus: { not: "PAID" } },
      data: { paymentStatus: "PAID", paymentMethod: "WALLET" },
    });
    if (claim.count === 0) return null;
    return debitWallet(
      { userId: order.patientId, amount: totalAmount, orderId: order.id, description: "دفع رسوم خدمة" },
      tx
    );
  }, TX_OPTIONS);
}

/**
 * Give the money back when an order is cancelled.
 *
 * `payOrderFromWallet` takes the fee the moment an order is priced, and nothing
 * ever put it back: a wallet-paid order that operations or the patient then
 * cancelled left the balance short by the full amount, with a DEBIT in the
 * ledger and no matching CREDIT. The patient's statement showed them paying for
 * a service that never happened.
 *
 * Only refunds what this platform actually took: an order paid in CASH has no
 * wallet debit to reverse, and one already REFUNDED is left alone.
 *
 * **Idempotent** — the PAID → REFUNDED flip is conditional and shares the
 * credit's transaction, so a cancel pressed twice, or two at once, pays back
 * once.
 *
 * Returns what happened rather than throwing, so a cancellation is never
 * blocked by a refund that could not be made — the service is cancelled either
 * way, and an unreturned fee is a finance problem, not a reason to leave the
 * order live.
 */
export async function refundOrderToWallet(params: {
  orderId: string;
  description?: string;
}): Promise<{ refunded: boolean; amount: string | null; reason: string | null }> {
  const order = await prisma.order.findUnique({
    where: { id: params.orderId },
    select: {
      id: true,
      patientId: true,
      totalAmount: true,
      paymentStatus: true,
      paymentMethod: true,
    },
  });

  if (!order) return { refunded: false, amount: null, reason: "الطلب غير موجود" };
  if (order.paymentMethod !== "WALLET" || order.paymentStatus !== "PAID") {
    // Nothing was taken from the wallet, so there is nothing to give back.
    return { refunded: false, amount: null, reason: null };
  }
  // What was actually taken for this order, from the ledger — not the order's
  // current `totalAmount`, which a re-price could have moved since. Refunding
  // the current figure gave back more, or less, than the patient paid. An order
  // marked wallet-paid with no debit row (seeded data from before the ledger)
  // falls back to its total.
  const debited = await prisma.patientTransaction.aggregate({
    where: { orderId: order.id, type: "DEBIT", reason: "PAYMENT" },
    _sum: { amount: true },
  });
  const amount = debited._sum.amount && new D(debited._sum.amount).gt(0)
    ? new D(debited._sum.amount)
    : order.totalAmount
      ? new D(order.totalAmount)
      : new D(0);
  if (amount.lte(0)) return { refunded: false, amount: null, reason: null };

  // The claim IS the idempotency guard: flipping PAID → REFUNDED under that
  // very condition, inside the transaction that credits. A look-up for an
  // earlier REFUND row, outside the transaction, let two cancels pressed at
  // once (the patient and the call centre, or a double tap) both pass it and
  // both credit — the fee paid back twice.
  const refunded = await prisma.$transaction(async (tx) => {
    const claim = await tx.order.updateMany({
      where: { id: order.id, paymentStatus: "PAID", paymentMethod: "WALLET" },
      data: { paymentStatus: "REFUNDED" },
    });
    if (claim.count === 0) return false;
    await creditWallet(
      {
        userId: order.patientId,
        amount,
        reason: "REFUND",
        orderId: order.id,
        description: params.description ?? "استرجاع رسوم طلب ملغي",
      },
      tx
    );
    return true;
  }, TX_OPTIONS);

  return refunded
    ? { refunded: true, amount: amount.toString(), reason: null }
    : { refunded: false, amount: null, reason: null };
}
