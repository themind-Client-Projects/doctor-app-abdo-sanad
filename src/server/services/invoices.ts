import { Prisma } from "@prisma/client";
import { TX_OPTIONS, prisma } from "@/lib/prisma";
import { formatCurrency } from "@/lib/format";
import { invoiceNumber } from "@/lib/ledger";
import { changesOf, logAction } from "./audit";
import { notifyPartner } from "./partner-wallet";

/**
 * الفواتير — what the platform bills a partner for.
 *
 * An invoice is a document somebody was given, so it is corrected only while it
 * is still owed. Paid, it can be cancelled and nothing else: its amount and date
 * could be rewritten afterwards, saving the form restamped the day it was paid,
 * and nothing recorded who did either. Every write here is logged and the
 * partner is told.
 */

export class InvoiceError extends Error {
  constructor(
    readonly code: "NOT_FOUND" | "LOCKED",
    message: string
  ) {
    super(message);
    this.name = "InvoiceError";
  }
}

export const INVOICE_INCLUDE = {
  partner: { select: { id: true, name: true, type: true } },
} as const satisfies Prisma.InvoiceInclude;

const PARTNER = { select: { id: true, name: true, type: true, userId: true } } as const;
const OPEN = { notIn: ["paid", "cancelled"] };

export async function createInvoice(params: {
  partnerId: string;
  orderId?: string | null;
  amount: number;
  reason: string;
  dueDate: Date;
  paid: boolean;
  adminId: string;
}) {
  return prisma.$transaction(async (tx) => {
    const partner = await tx.partner.findUnique({ where: { id: params.partnerId }, select: { name: true, userId: true } });
    if (!partner) throw new InvoiceError("NOT_FOUND", "الشريك غير موجود");

    const invoice = await tx.invoice.create({
      data: {
        partnerId: params.partnerId,
        orderId: params.orderId ?? null,
        amount: params.amount,
        reason: params.reason,
        dueDate: params.dueDate,
        status: params.paid ? "paid" : "pending",
        // Never the client's to say: it is when the status became «مدفوعة».
        paidAt: params.paid ? new Date() : null,
      },
      include: INVOICE_INCLUDE,
    });
    const number = invoiceNumber(invoice.seq);
    await logAction(
      {
        userId: params.adminId,
        action: "إصدار فاتورة",
        entityType: "invoice",
        entityId: invoice.id,
        subject: `${number} — ${partner.name}`,
        details: { amount: String(params.amount), reason: params.reason, status: invoice.status },
      },
      tx
    );
    await notifyPartner(tx, partner.userId, {
      title: params.paid ? `فاتورة مدفوعة ${number}` : `فاتورة جديدة ${number}`,
      body: `${formatCurrency(params.amount)} — ${params.reason}`,
      type: "invoice",
    });
    return invoice;
  }, TX_OPTIONS);
}

export async function updateInvoice(
  id: string,
  input: { amount?: number; dueDate?: Date; reason?: string; status?: "paid" | "cancelled" },
  adminId: string
) {
  return prisma.$transaction(async (tx) => {
    const before = await tx.invoice.findUnique({ where: { id }, include: { partner: PARTNER } });
    if (!before) throw new InvoiceError("NOT_FOUND", "الفاتورة غير موجودة");

    if (before.status === "cancelled") throw new InvoiceError("LOCKED", "الفاتورة ملغاة — أصدر فاتورة جديدة");
    const edits = { amount: input.amount, dueDate: input.dueDate, reason: input.reason };
    if (before.status === "paid" && (input.status !== "cancelled" || Object.values(edits).some((v) => v !== undefined))) {
      throw new InvoiceError("LOCKED", "الفاتورة مدفوعة — لا تُعدَّل، ويمكن إلغاؤها فقط");
    }

    // Conditional on the status just read, so two presses of «تسجيل الدفع» are
    // one payment and a cancellation cannot overwrite one made in between.
    const { count } = await tx.invoice.updateMany({
      where: { id, status: before.status === "paid" ? "paid" : OPEN },
      data: {
        ...edits,
        ...(input.status ? { status: input.status } : {}),
        // `paidAt` survives a cancellation: it is what says money was received.
        ...(input.status === "paid" ? { paidAt: new Date() } : {}),
      },
    });
    if (count === 0) throw new InvoiceError("LOCKED", "تغيّرت الفاتورة للتو — حدّث الصفحة");

    const after = await tx.invoice.findUniqueOrThrow({ where: { id }, include: INVOICE_INCLUDE });
    const number = invoiceNumber(after.seq);
    const snapshot = (i: { amount: Prisma.Decimal; dueDate: Date; reason: string | null; status: string }) => ({
      amount: i.amount.toString(),
      dueDate: i.dueDate.toISOString(),
      reason: i.reason,
      status: i.status,
    });
    await logAction(
      {
        userId: adminId,
        action:
          input.status === "paid" ? "تسجيل دفع فاتورة" : input.status === "cancelled" ? "إلغاء فاتورة" : "تعديل فاتورة",
        entityType: "invoice",
        entityId: id,
        subject: `${number} — ${before.partner.name}`,
        changes: changesOf(snapshot(before), snapshot(after)),
      },
      tx
    );
    await notifyPartner(tx, before.partner.userId, {
      title:
        input.status === "paid"
          ? `سُجّل دفع الفاتورة ${number}`
          : input.status === "cancelled"
            ? `أُلغيت الفاتورة ${number}`
            : `عُدّلت الفاتورة ${number}`,
      body: [formatCurrency(after.amount.toString()), after.reason].filter(Boolean).join(" — "),
      type: "invoice",
    });
    return after;
  }, TX_OPTIONS);
}

export async function deleteInvoice(id: string, adminId: string) {
  return prisma.$transaction(async (tx) => {
    const invoice = await tx.invoice.findUnique({ where: { id }, include: { partner: PARTNER } });
    if (!invoice) throw new InvoiceError("NOT_FOUND", "الفاتورة غير موجودة");
    // `paidAt`, not the status: marked ملغاة first, a paid invoice could then
    // be deleted and its money left unexplained.
    const { count } = await tx.invoice.deleteMany({ where: { id, paidAt: null, status: { not: "paid" } } });
    if (count === 0) throw new InvoiceError("LOCKED", "لا يمكن حذف فاتورة دُفعت — يمكن إلغاؤها فقط");

    const number = invoiceNumber(invoice.seq);
    await logAction(
      {
        userId: adminId,
        action: "حذف فاتورة",
        entityType: "invoice",
        entityId: id,
        subject: `${number} — ${invoice.partner.name}`,
        details: { amount: invoice.amount.toString(), reason: invoice.reason, status: invoice.status },
      },
      tx
    );
    if (invoice.status !== "cancelled") {
      await notifyPartner(tx, invoice.partner.userId, {
        title: `أُلغيت الفاتورة ${number}`,
        body: [formatCurrency(invoice.amount.toString()), invoice.reason].filter(Boolean).join(" — "),
        type: "invoice",
      });
    }
  }, TX_OPTIONS);
}
