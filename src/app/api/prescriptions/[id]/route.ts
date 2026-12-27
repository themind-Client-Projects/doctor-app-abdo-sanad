import { z } from "zod";
import type { UserRole } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { AuthError, type Identity, isPlatformRole, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { nonEmpty, parseBody } from "@/lib/validation";
import {
  PrescriptionFlowError,
  discardDraft,
  documentInputSchema,
  moveDispensing,
  routeByCallCentre,
  updateDraft,
} from "@/server/services/prescription-flow";

type Ctx = { params: Promise<{ id: string }> };

// Only the two partners a prescription concerns, plus the platform. LAB /
// NURSE / RADIOLOGY were in ROLES.CLINICAL and could read and rewrite any
// prescription in the system.
const PRESCRIPTION_ROLES = [
  "SUPER_ADMIN",
  "OPERATIONS",
  "DOCTOR",
  "PHARMACY",
] as const satisfies readonly UserRole[];

/**
 * Allow only the prescribing doctor, the assigned pharmacy, or the platform.
 *
 * Called after the row is loaded — the tenant columns live on the row, so
 * ownership cannot be decided from the request alone. Fails closed: a
 * partner-scoped caller with no Partner row matches nobody.
 */
function assertPrescriptionAccess(
  identity: Identity,
  row: { doctorId: string; pharmacyId: string | null; recipientId?: string | null }
): void {
  if (isPlatformRole(identity.role)) return;

  // A doctor is matched on `doctorProfileId`, NOT `partnerId`:
  // `Prescription.doctorId` is a foreign key to `DoctorProfile.id`, so a
  // Partner id could never equal it and the prescribing doctor was locked out
  // of their own prescription — they could not open or correct one.
  if (identity.role === "DOCTOR" && identity.doctorProfileId && row.doctorId === identity.doctorProfileId) {
    return;
  }
  if (identity.role === "PHARMACY" && identity.partnerId && row.pharmacyId === identity.partnerId) {
    return;
  }
  // A lab or radiology request from the doctor's five-kind form (#20) is read
  // by the section it was sent to — the incoming table shows one line, and a
  // lab cannot draw blood for tests it cannot read.
  if (
    (identity.role === "LAB" || identity.role === "RADIOLOGY") &&
    identity.partnerId &&
    row.recipientId === identity.partnerId
  ) {
    return;
  }

  throw new AuthError(403, "ليس لديك صلاحية للوصول إلى هذا المورد");
}

const prescriptionStatus = z.enum(["new", "preparing", "ready", "delivered", "returned"], {
  message: "حالة غير صالحة",
});

/**
 * What may still change once a prescription is sent (#25: «لا يمكن التعديل بعد
 * الإرسال»): where it is on the dispensing ladder, and which pharmacy holds it.
 *
 * `medications` and `notes` were here too. An employee could turn one drug into
 * another on a prescription a doctor had signed, and a pharmacy could rewrite
 * the doctor's instructions before handing it over. `.strict()` refuses both.
 */
const updatePrescriptionSchema = z
  .object({
    status: prescriptionStatus.optional(),
    /** Platform only — the same act, and rules, as `/route-to`. */
    pharmacyId: nonEmpty.optional(),
    /** اسم الصيدلي. When it was dispensed is stamped here, never sent. */
    pharmacistName: z.string().trim().min(2).max(120).optional(),
  })
  .strict()
  .refine((v) => Boolean(v.status) !== Boolean(v.pharmacyId), { message: "غيّر الحالة أو الصيدلية — واحداً فقط" });

// GET /api/prescriptions/[id]
export const GET = withAuth<Ctx>(
  { roles: [...PRESCRIPTION_ROLES, "LAB", "RADIOLOGY"] },
  async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;

  const data = await prisma.prescription.findFirst({ where: { id, deletedAt: null } });
  if (!data) {
    return fail(ErrorCode.NOT_FOUND, 404, "غير موجود", { requestId });
  }

  assertPrescriptionAccess(identity, data);
  // A draft is the doctor's notepad — the platform may read it, no one else.
  if (data.status === "draft" && identity.role !== "DOCTOR" && !isPlatformRole(identity.role)) {
    return fail(ErrorCode.NOT_FOUND, 404, "غير موجود", { requestId });
  }

  return ok(data, { requestId });
  }
);

function flowFailure(error: PrescriptionFlowError, requestId?: string) {
  const code = {
    400: ErrorCode.VALIDATION_FAILED,
    403: ErrorCode.FORBIDDEN,
    404: ErrorCode.NOT_FOUND,
    409: ErrorCode.INVALID_STATE_TRANSITION,
    422: ErrorCode.BUSINESS_RULE_VIOLATION,
  }[error.status];
  return fail(code, error.status, error.message, { requestId });
}

// PUT /api/prescriptions/[id] — rewrite a DRAFT, and optionally send it.
//
// #25: «لا يمكن التعديل بعد الإرسال». Only a draft is editable, which is the
// whole of what «حفظ كمسودة» (#18) is for.
export const PUT = withAuth<Ctx>({ roles: ["SUPER_ADMIN", "OPERATIONS", "DOCTOR"] }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, documentInputSchema);
  try {
    return ok(await updateDraft(identity, id, input), { requestId });
  } catch (error) {
    if (error instanceof PrescriptionFlowError) return flowFailure(error, requestId);
    throw error;
  }
});

// DELETE /api/prescriptions/[id] — discard a draft. A sent one is cancelled.
export const DELETE = withAuth<Ctx>({ roles: ["SUPER_ADMIN", "OPERATIONS", "DOCTOR"] }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  try {
    await discardDraft(identity, id);
    return ok({ deleted: true }, { requestId });
  } catch (error) {
    if (error instanceof PrescriptionFlowError) return flowFailure(error, requestId);
    throw error;
  }
});

// PATCH /api/prescriptions/[id] — one rung of dispensing, or the pharmacy that
// is to dispense it.
export const PATCH = withAuth<Ctx>({ roles: PRESCRIPTION_ROLES }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;

  const existing = await prisma.prescription.findFirst({
    where: { id, deletedAt: null },
    select: { doctorId: true, pharmacyId: true, status: true },
  });
  if (!existing) {
    return fail(ErrorCode.NOT_FOUND, 404, "غير موجود", { requestId });
  }
  assertPrescriptionAccess(identity, existing);

  // A draft is edited through PUT; a sent one can only be cancelled (#25).
  if (identity.role === "DOCTOR") {
    return fail(
      ErrorCode.INVALID_STATE_TRANSITION,
      409,
      existing.status === "draft"
        ? "عدّل المسودة من نموذج الوصفة"
        : "لا يمكن تعديل الوصفة بعد إرسالها — يمكنك إلغاؤها فقط",
      { requestId }
    );
  }

  const input = await parseBody(req, updatePrescriptionSchema);
  // A draft has not been sent and a cancelled one was withdrawn.
  if (existing.status === "draft" || existing.status === "cancelled") {
    return fail(ErrorCode.INVALID_STATE_TRANSITION, 409, "هذه الوصفة ليست قيد التنفيذ", { requestId });
  }

  try {
    if (input.pharmacyId) {
      // A pharmacy must not be able to hand on the work it holds.
      await routeByCallCentre(identity, id, { recipientId: input.pharmacyId });
      return ok(await prisma.prescription.findUniqueOrThrow({ where: { id } }), { requestId });
    }
    return ok(await moveDispensing(identity, id, { status: input.status!, pharmacistName: input.pharmacistName }), {
      requestId,
    });
  } catch (error) {
    if (error instanceof PrescriptionFlowError) return flowFailure(error, requestId);
    throw error;
  }
});

export { updatePrescriptionSchema };
