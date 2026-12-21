import { SETTLEMENT_PARTY_LABELS } from "@/lib/labels";

/**
 * What the money screens call things — shared by the API, the owner's pages and
 * the provider's المالية. No prisma here: client components import it.
 */

/** `Transaction.kind`. Null is an old row whose origin the backfill could not tell. */
export const TRANSACTION_KINDS = ["SETTLEMENT", "REVERSAL", "DEBT", "PAYOUT", "ADJUSTMENT"] as const;
export type TransactionKind = (typeof TRANSACTION_KINDS)[number];

export const TRANSACTION_KIND_LABELS: Record<TransactionKind, string> = {
  SETTLEMENT: "تسوية طلب",
  REVERSAL: "عكس تسوية",
  DEBT: "تسديد دين",
  PAYOUT: "تحويل إلى الشريك",
  ADJUSTMENT: "إضافة رصيد",
};

/**
 * A movement's wording as a person reads it.
 *
 * Settlement wrote the party as the enum — «تسوية الطلب — PARTNER». New rows
 * say «الشريك»; the old ones are a ledger and are translated on the way out,
 * not rewritten.
 */
export function movementText(description: string | null): string | null {
  if (!description) return null;
  return description.replace(/— ([A-Z]+)$/, (whole, party: string) => {
    const label = (SETTLEMENT_PARTY_LABELS as Record<string, string>)[party];
    return label ? `— ${label}` : whole;
  });
}

/** «F-0012» — the number an invoice is quoted by. */
export const invoiceNumber = (seq: number): string => `F-${String(seq).padStart(4, "0")}`;

export type InvoiceState = "pending" | "overdue" | "paid" | "cancelled";

/** Late is a matter of the date. Stored, it would need a job to flip it. */
export function invoiceState(invoice: { status: string; dueDate: Date | string }, now = new Date()): InvoiceState {
  if (invoice.status === "paid" || invoice.status === "cancelled") return invoice.status;
  return new Date(invoice.dueDate) < now ? "overdue" : "pending";
}

export const INVOICE_STATE_LABELS: Record<InvoiceState, { label: string; tone: "warning" | "danger" | "positive" | "neutral" }> = {
  pending: { label: "مستحقة", tone: "warning" },
  overdue: { label: "متأخرة", tone: "danger" },
  paid: { label: "مدفوعة", tone: "positive" },
  cancelled: { label: "ملغاة", tone: "neutral" },
};

export const DEBT_STATE_LABELS: Record<InvoiceState, { label: string; tone: "warning" | "danger" | "positive" | "neutral" }> = {
  pending: { label: "مستحق", tone: "warning" },
  overdue: { label: "متأخر", tone: "danger" },
  paid: { label: "مُسدَّد", tone: "positive" },
  cancelled: { label: "ملغى", tone: "neutral" },
};
