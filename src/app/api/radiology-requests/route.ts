import { z } from "zod";
import type { Prisma, UserRole } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { partnerScope, withAuth } from "@/lib/api-auth";
import { keysetArgs, ok, okList, toPage } from "@/lib/api-response";
import { nonEmpty, parseBody, parseQuery } from "@/lib/validation";
import { CLINICAL_INCLUDE, presentStudies, registerStudy } from "@/server/services/clinical-results";
import { searchRadiologyIds } from "@/server/services/worklist-search";
import { clinicalResponse } from "../lab-samples/_lib/clinical-response";

// The centre that holds the study, and the platform. The doctor opens the
// report from the patient's file, where the care relationship is checked.
const RADIOLOGY_ROLES = ["SUPER_ADMIN", "OPERATIONS", "RADIOLOGY"] as const satisfies readonly UserRole[];

const radiologyStatus = z.enum(
  ["scheduled", "imaged", "report_ready", "images_attached", "sent_to_doctor"],
  { message: "حالة غير صالحة" }
);

/** An ISO string or epoch number — a bare coercion would also accept booleans. */
const appointmentDate = z
  .union([z.string(), z.number()], { message: "تاريخ الموعد غير صالح" })
  .pipe(z.coerce.date({ message: "تاريخ الموعد غير صالح" }));

const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

const listQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.preprocess(emptyToUndefined, radiologyStatus.optional()),
  centerId: z.preprocess(emptyToUndefined, nonEmpty.optional()),
  orderId: z.preprocess(emptyToUndefined, nonEmpty.optional()),
  q: z.preprocess(emptyToUndefined, z.string().trim().max(120).optional()),
});

// No `status`, `report` or `images`: a study starts at «الموعد», empty.
const createRadiologyRequestSchema = z
  .object({
    /** Read only from the platform; a centre registers for itself. */
    centerId: z.string().trim().optional(),
    requestType: z
      .string({ message: "نوع الطلب مطلوب" })
      .trim()
      .min(1, { message: "نوع الطلب مطلوب" })
      .max(160),
    equipmentType: z.string().trim().max(160).optional(),
    /** `null` means "no appointment yet". */
    appointmentDate: z.union([z.null(), appointmentDate], { message: "تاريخ الموعد غير صالح" }).optional(),
    orderId: nonEmpty.optional(),
    /** The doctor's request this study answers. */
    prescriptionId: nonEmpty.optional(),
  })
  .strict();

// GET /api/radiology-requests — the worklist, filtered and counted here.
export const GET = withAuth({ roles: RADIOLOGY_ROLES }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { cursor, limit, status, centerId, orderId, q } = parseQuery(req.nextUrl.searchParams, listQuerySchema);

  const base: Prisma.RadiologyRequestWhereInput = { deletedAt: null };
  if (centerId) base.centerId = centerId;
  if (orderId) base.orderId = orderId;
  const ids = await searchRadiologyIds(q);
  if (ids) base.id = { in: ids };
  // Applied LAST so it overrides the client's `?centerId=`.
  Object.assign(base, partnerScope(identity, "centerId"));

  const keyset = keysetArgs(cursor, limit);
  const [rows, counts] = await Promise.all([
    prisma.radiologyRequest.findMany({
      ...keyset,
      where: { AND: [base, status ? { status } : {}, keyset.where ?? {}] },
      include: CLINICAL_INCLUDE,
    }),
    prisma.radiologyRequest.groupBy({ by: ["status"], where: base, _count: { _all: true } }),
  ]);

  const { items, page } = toPage(rows, limit);
  return okList(await presentStudies(items), page, {
    requestId,
    summary: { counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])) },
  });
});

// POST /api/radiology-requests — «حجز فحص».
export const POST = withAuth({ roles: RADIOLOGY_ROLES }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const input = await parseBody(req, createRadiologyRequestSchema);
  return clinicalResponse(requestId, async () =>
    ok(await registerStudy(identity, input), { status: 201, requestId })
  );
});

export { listQuerySchema };
export { createRadiologyRequestSchema };
