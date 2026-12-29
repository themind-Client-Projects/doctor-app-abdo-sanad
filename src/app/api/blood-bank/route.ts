import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { TX_OPTIONS, prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, keysetArgs, ok, okList, toPage } from "@/lib/api-response";
import { nonEmpty, parseBody, parseQuery } from "@/lib/validation";
import { logAction } from "@/server/services/audit";
import { searchBloodIds } from "@/server/services/worklist-search";
import { donorCode } from "@/lib/blood-donor";
import {
  bloodType,
  createBloodBankRequestSchema,
  donorRefusal,
  requestStatus,
  requestType,
} from "@/server/services/blood-bank";

const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

const listQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  // Filters. The screen had these as CLIENT-side filters over whatever page had
  // loaded, so "كل الحالات → مكتمل" searched the newest 100 rows and quietly
  // reported nothing for anything older. A blood bank keeps its history, so
  // that boundary is reached quickly.
  requestType: z.preprocess(emptyToUndefined, requestType.optional()),
  status: z.preprocess(emptyToUndefined, requestStatus.optional()),
  bloodType: z.preprocess(emptyToUndefined, bloodType.optional()),
  governorateId: z.preprocess(emptyToUndefined, nonEmpty.optional()),
  /** #53 — donors already on the public list, or still waiting for approval. */
  approved: z.preprocess(emptyToUndefined, z.enum(["yes", "no"]).optional()),
  /** «المتبرع يملك زر (متاح / غير متاح)» (#53): only those who can come now. */
  available: z.preprocess(emptyToUndefined, z.literal("yes").optional()),
  /** Name, phone, or operation — the three things staff have on a phone call. */
  q: z.preprocess(emptyToUndefined, z.string().trim().max(120).optional()),
});

// GET /api/blood-bank — Blood bank requests (req L433-443)
//
// Was unbounded: requests are kept after they are fulfilled, so this returned
// the entire history of the blood bank on every load.
export const GET = withAuth({ roles: ROLES.OPERATIONS }, async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { cursor, limit, ...filters } = parseQuery(req.nextUrl.searchParams, listQuerySchema);

  const where: Prisma.BloodBankRequestWhereInput = {};
  if (filters.requestType) where.requestType = filters.requestType;
  if (filters.status) where.status = filters.status;
  if (filters.bloodType) where.bloodType = filters.bloodType;
  if (filters.governorateId) where.governorateId = filters.governorateId;
  if (filters.approved) {
    where.requestType = "DONOR";
    where.approvedAt = filters.approved === "yes" ? { not: null } : null;
  }
  if (filters.available) where.available = true;
  // A donor who withdrew is on neither list, as the tiles above them count.
  if ((filters.approved || filters.available) && !filters.status) where.status = { not: "cancelled" };
  // Folded for the hamza and the leading zero, and by the donor's code — the
  // name a «طلب تنسيق» carries.
  const ids = await searchBloodIds(filters.q);
  if (ids) where.id = { in: ids };

  const keyset = keysetArgs(cursor, limit);
  const cursorWhere = "where" in keyset ? keyset.where : undefined;

  // The tiles above the table describe the blood bank, not the filter: they were
  // summed from the filtered page, so choosing «مكتمل» made every one read 0.
  const [rows, open, broadcast, bags, donors, donorsPending, counts] = await Promise.all([
    prisma.bloodBankRequest.findMany({
      ...keyset,
      where: cursorWhere ? { AND: [where, cursorWhere] } : where,
      include: { governorate: { select: { id: true, name: true } } },
    }),
    prisma.bloodBankRequest.count({ where: { requestType: "REQUESTER", status: "new" } }),
    prisma.bloodBankRequest.count({ where: { requestType: "REQUESTER", status: "broadcast" } }),
    prisma.bloodBankRequest.aggregate({
      where: { requestType: "REQUESTER", status: { notIn: ["fulfilled", "cancelled"] } },
      _sum: { bagsNeeded: true },
    }),
    prisma.bloodBankRequest.count({
      where: { requestType: "DONOR", approvedAt: { not: null }, status: { not: "cancelled" } },
    }),
    prisma.bloodBankRequest.count({
      where: { requestType: "DONOR", approvedAt: null, status: { not: "cancelled" } },
    }),
    // The stage strip is the requests' alone: a donor's form is not «طلب جديد».
    prisma.bloodBankRequest.groupBy({ by: ["status"], where: { requestType: "REQUESTER" }, _count: { _all: true } }),
  ]);

  const { items, page } = toPage(rows, limit);
  // «لتتولى الإدارة التواصل مع المتبرع والمحتاج» (#53): the employee has to phone
  // the donor a request names, and the row carried a code and no number.
  const named = await prisma.bloodBankRequest.findMany({
    where: { id: { in: items.map((r) => r.donorId).filter((x): x is string => Boolean(x)) } },
    select: { id: true, fullName: true, phone: true },
  });
  const donorOf = new Map(named.map((d) => [d.id, { ...d, code: donorCode(d.id) }]));
  return okList(items.map((r) => ({ ...r, donor: r.donorId ? (donorOf.get(r.donorId) ?? null) : null })), page, {
    requestId,
    summary: { open, broadcast, bags: bags._sum.bagsNeeded ?? 0, donors, donorsPending, counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])) },
  });
});

// POST /api/blood-bank — Create a request.
//
// Staff take these over the phone as often as through the patient form, so this
// is a first-class entry point, not just the form's endpoint.
export const POST = withAuth({ roles: ROLES.OPERATIONS }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const input = await parseBody(req, createBloodBankRequestSchema);

  const refusal = input.donorId ? await donorRefusal(input.donorId, input.bloodType) : null;
  if (refusal) return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, refusal, { requestId });

  const data = await prisma.$transaction(async (tx) => {
    const row = await tx.bloodBankRequest.create({
      data: {
        requestType: input.requestType,
        userId: input.userId ?? null,
        fullName: input.fullName,
        phone: input.phone,
        photoUrl: input.photoUrl ?? null,
        age: input.age ?? null,
        gender: input.gender ?? null,
        residence: input.residence ?? null,
        landmark: input.landmark ?? null,
        lastDonation: input.lastDonation ?? null,
        operationType: input.operationType ?? null,
        bagsNeeded: input.bagsNeeded ?? null,
        operationPlace: input.operationPlace ?? null,
        notes: input.notes ?? null,
        bloodType: input.bloodType,
        governorateId: input.governorateId ?? null,
        status: input.status,
        // Stamped here rather than taken from the body, for the same reason the
        // PATCH route derives it: it evidences that the case went out to donors.
        broadcastAt: input.status === "broadcast" ? new Date() : null,
        donorId: input.donorId ?? null,
        donorName: input.donorName ?? null,
        area: input.area ?? null,
        drawAppointment: input.drawAppointment ?? null,
        testStatus: input.testStatus ?? null,
        deliveryStatus: input.deliveryStatus ?? null,
      },
      include: { governorate: { select: { id: true, name: true } } },
    });
    await logAction(
      {
        userId: identity.userId,
        action: input.requestType === "DONOR" ? "تسجيل متبرع بالدم" : "تسجيل طلب دم",
        entityType: "blood_bank",
        entityId: row.id,
        subject: row.fullName,
      },
      tx
    );
    return row;
  }, TX_OPTIONS);

  return ok(data, { status: 201, requestId });
});

export { listQuerySchema };
