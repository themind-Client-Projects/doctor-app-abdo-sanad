import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { invoiceNumber, invoiceState } from "@/lib/ledger";
import { dateish, money, parseBody } from "@/lib/validation";
import { INVOICE_INCLUDE, InvoiceError, deleteInvoice, updateInvoice } from "@/server/services/invoices";

type Ctx = { params: Promise<{ id: string }> };

/**
 * `partnerId` is deliberately unwritable — reassigning an issued invoice to a
 * different partner is not an edit, and would silently move a debt. The status
 * moves one way: owed → «مدفوعة» or «ملغاة», and paid → «ملغاة».
 */
const updateSchema = z
  .object({
    amount: money(z.number().positive({ message: "المبلغ يجب أن يكون أكبر من صفر" })).optional(),
    dueDate: dateish.optional(),
    reason: z.string().trim().min(3, { message: "اذكر سبب الفاتورة" }).max(300).optional(),
    status: z.enum(["paid", "cancelled"]).optional(),
  })
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: "لا يوجد تعديل" });

const refused = (error: InvoiceError, requestId?: string) =>
  error.code === "NOT_FOUND"
    ? fail(ErrorCode.NOT_FOUND, 404, error.message, { requestId })
    : fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, error.message, { requestId });

const present = <T extends { seq: number; status: string; dueDate: Date }>(i: T) => ({
  ...i,
  number: invoiceNumber(i.seq),
  state: invoiceState(i),
});

export const GET = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;

  const data = await prisma.invoice.findUnique({ where: { id }, include: INVOICE_INCLUDE });
  if (!data) return fail(ErrorCode.NOT_FOUND, 404, "الفاتورة غير موجودة", { requestId });
  return ok(present(data), { requestId });
});

export const PATCH = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, updateSchema);
  try {
    return ok(present(await updateInvoice(id, input, identity.userId)), { requestId });
  } catch (error) {
    if (error instanceof InvoiceError) return refused(error, requestId);
    throw error;
  }
});

export const DELETE = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  try {
    await deleteInvoice(id, identity.userId);
    return ok({ message: "تم حذف الفاتورة" }, { requestId });
  } catch (error) {
    if (error instanceof InvoiceError) return refused(error, requestId);
    throw error;
  }
});

export { updateSchema };
