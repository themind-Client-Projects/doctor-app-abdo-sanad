import { z } from "zod";
import { TX_OPTIONS, prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { OPEN_BLOOD_STATUSES, donorCode, firstName } from "@/lib/blood-donor";

const schema = z.object({ donorId: z.string().trim().min(1) }).strict();

// POST /api/v1/me/blood-bank/coordinate — «طلب تنسيق التبرع» (owner's answer
// #53): «يُرسل الطلب مباشرة إلى لوحة إدارة التطبيق / مركز الاتصال لتتولى الإدارة
// التواصل مع المتبرع والمحتاج وتنسيق عملية التبرع بشكل آمن».
//
// A blood request on the staff screen, naming the donor the patient chose.
// The patient never learns the donor's number; the call centre phones both.
export const POST = withAuth({}, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { donorId } = await parseBody(req, schema);

  const donor = await prisma.bloodBankRequest.findFirst({
    where: { id: donorId, requestType: "DONOR", approvedAt: { not: null }, available: true, status: { not: "cancelled" } },
    select: { id: true, fullName: true, bloodType: true, governorateId: true },
  });
  if (!donor) return fail(ErrorCode.NOT_FOUND, 404, "المتبرع غير متاح حالياً", { requestId });

  const me = await prisma.user.findUnique({
    where: { id: identity.userId },
    select: { name: true, phone: true, governorateId: true, area: true },
  });
  // The call centre's first act is to phone the person asking.
  if (!me?.name || !me.phone) {
    return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "أكمل اسمك ورقم هاتفك قبل طلب التنسيق", { requestId });
  }
  const { name: fullName, phone } = me;

  // A second tap is the same request. Both taps are read under one lock, or
  // two arriving together would each find none and each create one.
  const { row, already } = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`blood:${identity.userId}:${donor.id}`}))`;
    const open = await tx.bloodBankRequest.findFirst({
      where: {
        userId: identity.userId,
        requestType: "REQUESTER",
        donorId: donor.id,
        status: { in: [...OPEN_BLOOD_STATUSES] },
      },
      select: { id: true, status: true },
    });
    if (open) return { row: open, already: true };

    const created = await tx.bloodBankRequest.create({
      data: {
        requestType: "REQUESTER",
        userId: identity.userId,
        fullName,
        phone,
        bloodType: donor.bloodType,
        governorateId: me.governorateId ?? donor.governorateId,
        area: me.area ?? null,
        // The donor the patient asked for, for the employee to call.
        donorId: donor.id,
        donorName: `${firstName(donor.fullName)} (${donorCode(donor.id)})`,
        notes: "طلب تنسيق تبرع من قائمة المتبرعين",
        status: "new",
      },
      select: { id: true, status: true },
    });
    return { row: created, already: false };
  }, TX_OPTIONS);
  return ok({ ...row, already }, { status: already ? 200 : 201, requestId });
});

export { schema as coordinateDonationSchema };
