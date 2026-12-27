import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { donorCode } from "@/lib/blood-donor";
import { REQUESTER_FIELDS_MESSAGE, bloodType } from "@/server/services/blood-bank";

/**
 * بنك الدم — the patient's half (owner's answer #53).
 *
 * GET: my donor registration (approved yet? available?) and my blood requests.
 * POST: register as a donor, or ask for blood. Both land on the staff blood-bank
 * screen as rows the call centre already works. A donor does not appear on the
 * public list until the admin approves the form.
 *
 * The staff POST takes the whole record, workflow fields included. This one
 * takes only what a patient fills in; status, approval and matching stay the
 * staff's.
 */

const text = (max: number) => z.string().trim().max(max).optional();

const schema = z
  .object({
    requestType: z.enum(["DONOR", "REQUESTER"], { message: "اختر: متبرع أو طالب دم" }),
    fullName: z.string().trim().min(3, { message: "الاسم الثلاثي مطلوب" }).max(120),
    phone: z.string().trim().min(6, { message: "رقم الهاتف مطلوب" }).max(32),
    bloodType,
    governorateId: z.string().trim().min(1, { message: "المحافظة مطلوبة" }),
    /** «المحافظة والمنطقة» — the area is what the public list shows. */
    area: text(120),
    landmark: text(160),
    age: z.number().int().min(1).max(120).optional(),
    gender: z.enum(["MALE", "FEMALE"]).optional(),
    lastDonation: z.coerce.date().optional(),
    operationType: text(160),
    bagsNeeded: z.number().int().min(1).max(50).optional(),
    operationPlace: text(240),
  })
  .strict()
  .refine((v) => v.requestType !== "REQUESTER" || Boolean(v.operationType && v.bagsNeeded && v.operationPlace), {
    message: REQUESTER_FIELDS_MESSAGE,
    path: ["operationType"],
  });

export const GET = withAuth({}, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const rows = await prisma.bloodBankRequest.findMany({
    where: { userId: identity.userId },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: {
      id: true,
      requestType: true,
      status: true,
      bloodType: true,
      area: true,
      available: true,
      approvedAt: true,
      operationType: true,
      bagsNeeded: true,
      operationPlace: true,
      donorId: true,
      drawAppointment: true,
      createdAt: true,
      governorate: { select: { name: true } },
    },
  });
  const donor = rows.find((r) => r.requestType === "DONOR" && r.status !== "cancelled") ?? null;
  // The donor's own next draw — the time only, never whose request it is.
  const draw = donor
    ? await prisma.bloodBankRequest.findFirst({
        where: { donorId: donor.id, status: "matched", drawAppointment: { gte: new Date() } },
        orderBy: { drawAppointment: "asc" },
        select: { drawAppointment: true },
      })
    : null;
  return ok(
    {
      donor: donor
        ? {
            id: donor.id,
            bloodType: donor.bloodType,
            governorate: donor.governorate?.name ?? null,
            area: donor.area,
            approved: donor.approvedAt !== null,
            available: donor.available,
            nextDraw: draw?.drawAppointment ?? null,
          }
        : null,
      // `donorName` stays with the staff: they may write the donor's full name
      // there, and the patient is only ever shown the public code (#53).
      requests: rows
        .filter((r) => r.requestType === "REQUESTER")
        .map((r) => ({
          id: r.id,
          status: r.status,
          bloodType: r.bloodType,
          governorate: r.governorate?.name ?? null,
          area: r.area,
          operationType: r.operationType,
          operationPlace: r.operationPlace,
          bagsNeeded: r.bagsNeeded,
          donorId: r.donorId,
          donorCode: r.donorId ? donorCode(r.donorId) : null,
          drawAppointment: r.status === "matched" ? r.drawAppointment : null,
          createdAt: r.createdAt,
        })),
    },
    { requestId }
  );
});

export const POST = withAuth({}, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const input = await parseBody(req, schema);

  const gov = await prisma.governorate.findUnique({ where: { id: input.governorateId }, select: { id: true } });
  if (!gov) return fail(ErrorCode.INVALID_REFERENCE, 422, "المحافظة غير موجودة", { requestId });

  // One live donor registration per person: a second form would list them
  // twice, or leave an old, unapproved one beside an approved one.
  if (input.requestType === "DONOR") {
    const existing = await prisma.bloodBankRequest.findFirst({
      where: { userId: identity.userId, requestType: "DONOR", status: { not: "cancelled" } },
      select: { id: true },
    });
    if (existing) return fail(ErrorCode.DUPLICATE_RESOURCE, 409, "أنت مسجّل متبرعاً مسبقاً", { requestId });
  }

  const row = await prisma.bloodBankRequest.create({
    data: {
      requestType: input.requestType,
      userId: identity.userId,
      fullName: input.fullName,
      phone: input.phone,
      bloodType: input.bloodType,
      governorateId: input.governorateId,
      area: input.area ?? null,
      landmark: input.landmark ?? null,
      age: input.age ?? null,
      gender: input.gender ?? null,
      lastDonation: input.lastDonation ?? null,
      operationType: input.requestType === "REQUESTER" ? (input.operationType ?? null) : null,
      bagsNeeded: input.requestType === "REQUESTER" ? (input.bagsNeeded ?? null) : null,
      operationPlace: input.requestType === "REQUESTER" ? (input.operationPlace ?? null) : null,
      status: "new",
    },
    select: { id: true, requestType: true, status: true },
  });
  return ok(row, { status: 201, requestId });
});

export { schema as bloodBankFormSchema };
