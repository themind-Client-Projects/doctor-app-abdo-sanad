import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";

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

const schema = z
  .object({
    serviceType: z.enum(REQUESTABLE, { message: "نوع الخدمة غير صالح" }),
    governorateId: z.string().trim().min(1).optional(),
    area: z.string().trim().max(120).optional(),
    address: z.string().trim().max(240).optional(),
    notes: z.string().trim().max(1000).optional(),
    /** The patient's own words, kept whole for the call centre — #47's form. */
    intake: z
      .object({
        healthStatus: z.string().trim().max(1000).optional(),
        careNeeds: z.string().trim().max(1000).optional(),
        specialty: z.string().trim().max(120).optional(),
        doctorName: z.string().trim().max(160).optional(),
        preferredDate: z.string().trim().max(40).optional(),
        /** The service picked on the form, in the patient's words. */
        service: z.string().trim().max(120).optional(),
        /** Who to call — #47's form is often filled for a parent or a child. */
        contactName: z.string().trim().max(120).optional(),
        contactPhone: z.string().trim().max(20).optional(),
        additionalServices: z.array(z.string().trim().max(60)).max(10).optional(),
        notes: z.string().trim().max(1000).optional(),
      })
      .strict()
      .optional(),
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

  const order = await prisma.order.create({
    data: {
      patientId: identity.userId,
      patientName: patient.name,
      patientPhone: patient.phone,
      serviceType: input.serviceType,
      status: "NEW",
      source: "DIRECT",
      governorateId: input.governorateId ?? patient.governorateId,
      area: input.area ?? patient.area,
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

  return ok(order, { status: 201, requestId });
});
