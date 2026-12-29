import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { formatCurrency } from "@/lib/format";
import { money, parseBody } from "@/lib/validation";
import { AdjustmentKeyReused, InsufficientBalance, adjustByAdmin } from "@/server/services/patient-wallet";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Admin view of, and adjustments to, a patient's wallet — "admin can add money
 * to wallet".
 *
 * A single `amount` that must be positive, plus a direction, rather than a
 * signed number: a stray minus sign on a top-up would silently drain an account
 * instead of failing.
 */
const adjustSchema = z
  .object({
    direction: z.enum(["CREDIT", "DEBIT"]),
    amount: money(z.number().positive({ message: "المبلغ يجب أن يكون أكبر من صفر" })),
    reason: z.enum(["TOPUP", "REFUND", "REWARD", "PAYMENT"]).default("TOPUP"),
    description: z.string().trim().max(160).optional(),
    /** Made once per opened form; a repeat returns the first result. */
    key: z.string().uuid().optional(),
  })
  .strict();

export const GET = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;

  const patient = await prisma.user.findUnique({ where: { id }, select: { id: true, name: true } });
  if (!patient) return fail(ErrorCode.NOT_FOUND, 404, "المستخدم غير موجود", { requestId });

  // Read-only for the same reason as the patient's own view: two admins
  // opening the same patient at once must not race to create their wallet.
  const wallet = await prisma.patientWallet.findUnique({
    where: { userId: id },
    select: { id: true, balance: true },
  });
  if (!wallet) return ok({ patient, balance: 0, transactions: [] }, { requestId });

  const transactions = await prisma.patientTransaction.findMany({
    where: { walletId: wallet.id },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: {
      id: true, amount: true, type: true, reason: true, description: true, createdAt: true,
      order: { select: { orderNumber: true, serviceType: true, source: true } },
    },
  });

  return ok({ patient, balance: wallet.balance, transactions }, { requestId });
});

export const POST = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, adjustSchema);

  const patient = await prisma.user.findFirst({
    where: { id, deletedAt: null },
    select: { id: true, name: true, role: true },
  });
  if (!patient) return fail(ErrorCode.NOT_FOUND, 404, "المستخدم غير موجود", { requestId });
  // Any account id was accepted, so a provider could be given money they have
  // no screen to spend.
  if (patient.role !== "PATIENT") {
    return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "المحفظة للمرضى فقط", { requestId });
  }

  try {
    const { balance, repeated } = await adjustByAdmin({
      patient,
      direction: input.direction,
      amount: input.amount,
      reason: input.reason === "PAYMENT" ? "TOPUP" : input.reason,
      description: input.description || undefined,
      adminId: identity.userId,
      key: input.key,
    });
    return ok({ balance, repeated }, { requestId });
  } catch (error) {
    if (error instanceof InsufficientBalance) {
      return fail(
        ErrorCode.BUSINESS_RULE_VIOLATION,
        422,
        `الرصيد غير كافٍ — الرصيد الحالي ${formatCurrency(error.balance)} والمطلوب ${formatCurrency(error.required)}`,
        { requestId }
      );
    }
    if (error instanceof AdjustmentKeyReused) {
      return fail(ErrorCode.DUPLICATE_RESOURCE, 409, error.message, { requestId });
    }
    throw error;
  }
});

export { adjustSchema };
