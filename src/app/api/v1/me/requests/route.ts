import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { intakeSchema } from "@/lib/intake";
import { missingPlace } from "@/lib/place-needed";
import { orderChanged } from "@/server/services/patient-notices";

/**
 * POST /api/v1/me/requests — a request the patient sends to the CALL CENTRE,
 * not to a provider they picked.
 *
 * Three of the owner's answers end in the same place:
 *  - #45: no doctor free at the time asked → «تحويل الطلب لمركز الاتصال»;
 *  - #47: home care — the patient fills «استمارة بيانات وتقييم حالة المريض» so
 *    the call centre can choose «الكادر المناسب»;
 *  - #51: surgery — the patient gives المحافظة والمنطقة and is directed to the
 *    nearest contracted hospital. "Nearest" is the call centre's judgement from
 *    that text; nothing computes a distance.
 *
 * The order is created NEW with no provider, exactly as a phone call to the
 * call centre would be, and lands on its orders screen to accept and dispatch.
 * Nothing is priced or paid here.
 */

const REQUESTABLE = ["IN_PERSON_CONSULT", "ONLINE_CONSULT", "HOME_VISIT", "NURSING", "PHYSIOTHERAPY", "HOME_BLOOD_DRAW", "SURGERY"] as const;

/** Where each kind of job happens, as its web form asks. A consultation needs no place. */
const PLACE_NEEDED: Partial<Record<(typeof REQUESTABLE)[number], Parameters<typeof missingPlace>[1]>> = {
  HOME_VISIT: ["governorateId", "area", "address"],
  NURSING: ["governorateId", "area", "address"],
  PHYSIOTHERAPY: ["governorateId", "area", "address"],
  HOME_BLOOD_DRAW: ["governorateId", "area", "address"],
  SURGERY: ["governorateId", "area"],
};

const schema = z
  .object({
    serviceType: z.enum(REQUESTABLE, { message: "نوع الخدمة غير صالح" }),
    governorateId: z.string().trim().min(1).optional(),
    area: z.string().trim().max(120).optional(),
    address: z.string().trim().max(240).optional(),
    notes: z.string().trim().max(1000).optional(),
    /** The storefront it was sent from: the order is priced by it later. */
    source: z.enum(["DIRECT", "SANAD", "COMPLEX"]).default("DIRECT"),
    /** The patient's own words, kept whole for the call centre — #47's form. */
    intake: intakeSchema.optional(),
  })
  .strict();

export const POST = withAuth({}, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const input = await parseBody(req, schema);

  const patient = await prisma.user.findUnique({
    where: { id: identity.userId },
    select: { name: true, phone: true, isActive: true, governorateId: true, area: true },
  });
  if (!patient?.isActive) return fail(ErrorCode.FORBIDDEN, 403, "الحساب غير مفعّل", { requestId });
  // The call centre's first act is to phone the patient back.
  if (!patient.name || !patient.phone) {
    return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "أكمل اسمك ورقم هاتفك قبل إرسال الطلب", { requestId });
  }
  if (input.governorateId) {
    const gov = await prisma.governorate.findUnique({ where: { id: input.governorateId }, select: { id: true } });
    if (!gov) return fail(ErrorCode.INVALID_REFERENCE, 422, "المحافظة غير موجودة", { requestId });
  }

  const governorateId = input.governorateId ?? patient.governorateId;
  // The saved area belongs to the saved governorate: with another one chosen,
  // the call centre read «البصرة · الكرادة».
  const area = input.area || (governorateId === patient.governorateId ? patient.area : null);
  const missing = missingPlace({ governorateId, area, address: input.address }, PLACE_NEEDED[input.serviceType] ?? []);
  if (missing.length > 0) {
    return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, missing[0].message, { requestId, details: missing });
  }

  const order = await prisma.order.create({
    data: {
      patientId: identity.userId,
      patientName: patient.name,
      patientPhone: patient.phone,
      serviceType: input.serviceType,
      status: "NEW",
      source: input.source,
      governorateId,
      area,
      address: input.address ?? null,
      notes: input.notes ?? null,
      intake: (input.intake ?? undefined) as Prisma.InputJsonValue | undefined,
      // «طلب مباشر من المريض» in every «المرسل» column (#12).
      timeline: {
        create: { step: 1, title: "تم إنشاء الطلب", completedAt: new Date(), completedBy: identity.userId },
      },
    },
    select: { id: true, orderNumber: true },
  });

  await orderChanged(order.id, "PLACED");

  return ok(order, { status: 201, requestId });
});

export { schema as serviceRequestSchema };
