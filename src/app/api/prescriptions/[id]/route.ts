import { z } from "zod";
import type { Prisma, UserRole } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { AuthError, type Identity, isPlatformRole, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { nonEmpty, parseBody } from "@/lib/validation";
import { medicationSchema } from "@/server/services/referral-forms";
import {
  PrescriptionFlowError,
  discardDraft,
  documentInputSchema,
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

// Free-text `String` column — see prisma/schema.prisma (Prescription).
const prescriptionStatus = z.enum(["new", "preparing", "ready", "delivered", "returned"], {
  message: "حالة غير صالحة",
});

/**
 * The same table the create route enforces — not a looser copy.
 *
 * This was `z.array(z.record(z.string(), z.unknown()))`: any object at all. The
 * create route was tightened and this one was missed, which left the hole open
 * on the path that matters MORE — a prescription can be edited after a pharmacy
 * has seen it, so a dose could be removed from a live one.
 */
const medications = z
  .array(medicationSchema, { message: "الأدوية غير صالحة" })
  .min(1, { message: "أضف دواءً واحداً على الأقل" })
  .max(30);

// The body was spread into update, so anyone could rewrite `medications` — a
// forged dosage on a dispensed prescription is a patient-safety issue, not just
// a data one. doctorId / patientId are deliberately absent, and `.strict()`
// makes an unknown key a 400.
const updatePrescriptionSchema = z
  .object({
    medications: medications.optional(),
    status: prescriptionStatus.optional(),
    pharmacyId: nonEmpty.optional(),
    orderId: nonEmpty.optional(),
    notes: z.string().optional(),
    /**
     * اسم الصيدلي — "تم صرف الأدوية" on the form is a box somebody signs.
     * `dispensedAt` is stamped server-side from the status, never sent: a
     * client-supplied dispensing time could disagree with the record it dates.
     */
    pharmacistName: z.string().trim().min(2).max(120).optional(),
  })
  .strict();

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

// PATCH /api/prescriptions/[id] — Update a prescription.
export const PATCH = withAuth<Ctx>({ roles: PRESCRIPTION_ROLES }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, updatePrescriptionSchema);

  const existing = await prisma.prescription.findFirst({
    where: { id, deletedAt: null },
    select: { id: true, doctorId: true, pharmacyId: true, status: true, expiresAt: true, kind: true },
  });
  if (!existing) {
    return fail(ErrorCode.NOT_FOUND, 404, "غير موجود", { requestId });
  }

  // Load first, then check ownership — a forged dosage on somebody else's
  // prescription is a patient-safety issue, not just a data one.
  assertPrescriptionAccess(identity, existing);

  // #25: «لا يمكن التعديل بعد الإرسال؛ يُسمح للطبيب بالإلغاء فقط». This PATCH
  // let the prescribing doctor rewrite the drugs on a prescription the
  // pharmacy was already preparing. A draft is edited through PUT; a sent one
  // can only be cancelled.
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
  // A draft has not been sent and a cancelled one was withdrawn: neither is
  // anyone's to move along the dispensing ladder.
  if (existing.status === "draft" || existing.status === "cancelled") {
    return fail(ErrorCode.INVALID_STATE_TRANSITION, 409, "هذه الوصفة ليست قيد التنفيذ", { requestId });
  }
  // `pharmacyId` routes a PHARMACY prescription. A lab or radiology request is
  // routed through /route, which writes the column its kind is held by.
  if (input.pharmacyId !== undefined && existing.kind !== "PHARMACY") {
    return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "هذا الطلب ليس وصفة صيدلية", { requestId });
  }

  // Routing a prescription to a pharmacy belongs to the platform now that the
  // doctor's own edits stop at sending (above). A pharmacy must not be able to
  // reassign the work it holds.
  const mayRoute = isPlatformRole(identity.role);

  // The DRUGS are the prescriber's. The route's own comment says a forged
  // dosage is a patient-safety issue, but `medications` was written from the
  // body for whoever passed the ownership check — so the dispensing pharmacy
  // could change the dose or the drug after the doctor signed it, then hand
  // over what it had just written. Same for `orderId`, which let a pharmacy
  // relink a prescription to a different order.
  if (!mayRoute) {
    if (input.medications !== undefined) {
      return fail(
        ErrorCode.FORBIDDEN,
        403,
        "قائمة الأدوية يعدّلها الطبيب المُعالج فقط",
        { requestId }
      );
    }
    if (input.orderId !== undefined) {
      return fail(ErrorCode.FORBIDDEN, 403, "ربط الوصفة بطلب يتم من الطبيب أو الإدارة", { requestId });
    }
  }

  // "صالحة لمدة 30 يوماً" is printed on the paper, so dispensing against an
  // expired one has to be refused rather than merely discouraged.
  const expired = existing.expiresAt !== null && existing.expiresAt.getTime() < Date.now();
  if (expired && input.status === "delivered") {
    return fail(
      ErrorCode.BUSINESS_RULE_VIOLATION,
      422,
      "انتهت صلاحية الوصفة — يلزم إصدار وصفة جديدة",
      { requestId }
    );
  }

  // Stamped here, from the status — the moment the record says it was handed
  // over is the moment it changed, not a time the client chose.
  const dispensing = input.status === "delivered" && existing.status !== "delivered";

  // `undefined` leaves a column untouched in Prisma.
  const data = await prisma.prescription.update({
    where: { id },
    data: {
      medications: mayRoute ? (input.medications as Prisma.InputJsonValue | undefined) : undefined,
      status: input.status,
      pharmacyId: mayRoute ? input.pharmacyId : undefined,
      orderId: mayRoute ? input.orderId : undefined,
      notes: input.notes,
      pharmacistName: input.pharmacistName,
      ...(dispensing ? { dispensedAt: new Date(), dispensedById: identity.userId } : {}),
    },
  });

  return ok(data, { requestId });
});
