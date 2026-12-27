import { z } from "zod";
import type { Prisma, UserRole } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { partnerScope, withAuth } from "@/lib/api-auth";
import { keysetArgs, ok, okList, toPage } from "@/lib/api-response";
import { nonEmpty, parseBody, parseQuery } from "@/lib/validation";
import { CLINICAL_INCLUDE, presentSamples, registerSample } from "@/server/services/clinical-results";
import { searchLabSampleIds } from "@/server/services/worklist-search";
import { clinicalResponse } from "./_lib/clinical-response";

// The lab that holds the sample, and the platform. Doctors, nurses, pharmacies
// and centres were in the list too: none has a sample of its own to read, and
// each could register a finished one on any patient's order.
const LAB_ROLES = ["SUPER_ADMIN", "OPERATIONS", "LAB"] as const satisfies readonly UserRole[];

const sampleStatus = z.enum(
  ["received", "in_lab", "testing", "ready", "sent_to_doctor", "sent_to_patient"],
  { message: "حالة غير صالحة" }
);

/** `?status=` with no value means "no filter". */
const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

const listQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.preprocess(emptyToUndefined, sampleStatus.optional()),
  labId: z.preprocess(emptyToUndefined, nonEmpty.optional()),
  orderId: z.preprocess(emptyToUndefined, nonEmpty.optional()),
  q: z.preprocess(emptyToUndefined, z.string().trim().max(120).optional()),
});

// `status` and `results` are absent: a sample is registered at its first rung,
// empty, and earns the rest.
const createLabSampleSchema = z
  .object({
    /** Read only from the platform; a lab registers for itself. */
    labId: z.string().trim().optional(),
    sampleType: z
      .string({ message: "نوع العينة مطلوب" })
      .trim()
      .min(1, { message: "نوع العينة مطلوب" })
      .max(160),
    nurseId: nonEmpty.optional(),
    orderId: nonEmpty.optional(),
    /** The doctor's request this sample answers. */
    prescriptionId: nonEmpty.optional(),
  })
  .strict();

// GET /api/lab-samples — the worklist, filtered and counted here rather than
// over whichever hundred rows the screen had loaded.
export const GET = withAuth({ roles: LAB_ROLES }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { cursor, limit, status, labId, orderId, q } = parseQuery(req.nextUrl.searchParams, listQuerySchema);

  const base: Prisma.LabSampleWhereInput = { deletedAt: null };
  if (labId) base.labId = labId;
  if (orderId) base.orderId = orderId;
  const ids = await searchLabSampleIds(q);
  if (ids) base.id = { in: ids };
  // Applied LAST so it overrides the client's `?labId=`.
  Object.assign(base, partnerScope(identity, "labId"));

  const keyset = keysetArgs(cursor, limit);
  const [rows, counts] = await Promise.all([
    prisma.labSample.findMany({
      ...keyset,
      where: { AND: [base, status ? { status } : {}, keyset.where ?? {}] },
      include: CLINICAL_INCLUDE,
    }),
    // Whatever stage is chosen, the strip still says how many wait at the others.
    prisma.labSample.groupBy({ by: ["status"], where: base, _count: { _all: true } }),
  ]);

  const { items, page } = toPage(rows, limit);
  return okList(await presentSamples(items), page, {
    requestId,
    summary: { counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])) },
  });
});

// POST /api/lab-samples — «استلام عينة».
export const POST = withAuth({ roles: LAB_ROLES }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const input = await parseBody(req, createLabSampleSchema);
  return clinicalResponse(requestId, async () =>
    ok(await registerSample(identity, input), { status: 201, requestId })
  );
});

export { listQuerySchema };
export { createLabSampleSchema };
