import { z } from "zod";
import type { Prisma, UserRole } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { withPatients } from "@/server/services/patient-contacts";
import { AuthError, isPlatformRole, partnerScope, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, keysetArgs, ok, okList, toPage } from "@/lib/api-response";
import { nonEmpty, paginationSchema, parseBody, parseQuery } from "@/lib/validation";
import { PRESCRIPTION_KINDS } from "@/server/services/prescription-docs";
import {
  PrescriptionFlowError,
  createDocument,
  documentInputSchema,
  progressOf,
} from "@/server/services/prescription-flow";

// A prescription concerns exactly two partners: the doctor who wrote it and the
// pharmacy dispensing it. LAB / NURSE / RADIOLOGY were in ROLES.CLINICAL and so
// could list every prescription on the platform — they have no business here.
const PRESCRIPTION_ROLES = [
  "SUPER_ADMIN",
  "OPERATIONS",
  "DOCTOR",
  "PHARMACY",
] as const satisfies readonly UserRole[];

// Prescription.status is a free-text `String` column. Vocabulary from
// prisma/schema.prisma (Prescription).
const prescriptionStatus = z.enum(
  ["draft", "new", "preparing", "ready", "delivered", "returned", "cancelled"],
  { message: "حالة غير صالحة" }
);

/** `?status=` with no value means "no filter", as it did before. */
const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

// `cursor`/`limit` select keyset paging; `page`/`pageSize` stay for the existing
// dashboard screens. Not `.strict()` — an unknown query key is still ignored.
const listQuerySchema = paginationSchema.extend({
  patientId: z.preprocess(emptyToUndefined, nonEmpty.optional()),
  doctorId: z.preprocess(emptyToUndefined, nonEmpty.optional()),
  pharmacyId: z.preprocess(emptyToUndefined, nonEmpty.optional()),
  status: z.preprocess(emptyToUndefined, prescriptionStatus.optional()),
  kind: z.preprocess(emptyToUndefined, z.enum(PRESCRIPTION_KINDS).optional()),
  /** `awaiting=routing` — the call centre's queue (#23, #24). Platform only. */
  awaiting: z.preprocess(emptyToUndefined, z.literal("routing").optional()),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

/**
 * The five-kind document (owner's answers #20–#24) — see `documentInputSchema`.
 * Kept under its old name: `scripts/generate-openapi.ts` publishes it, and
 * every body the old contract accepted is still accepted.
 */
const createPrescriptionSchema = documentInputSchema;

// GET /api/prescriptions — List prescriptions.
// Previously took no filters at all, so a pharmacy had to page through every
// prescription in the system to find its own.
export const GET = withAuth({ roles: PRESCRIPTION_ROLES }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { page, pageSize, patientId, doctorId, pharmacyId, status, kind, awaiting, cursor, limit } = parseQuery(
    req.nextUrl.searchParams,
    listQuerySchema
  );

  const where: Prisma.PrescriptionWhereInput = { deletedAt: null };
  if (patientId) where.patientId = patientId;
  if (kind) where.kind = kind;
  if (awaiting === "routing") {
    // «توجيه عام عبر التطبيق», or a patient asking for delivery: sent, held by
    // nobody, and not yet dealt with.
    Object.assign(where, { routeVia: "CALL_CENTRE", status: "new", routedAt: null });
  }
  if (doctorId) where.doctorId = doctorId;
  if (pharmacyId) where.pharmacyId = pharmacyId;
  if (status) where.status = status;

  // Tenant scope, applied LAST so it overrides the client-supplied filters —
  // those may only narrow within the caller's own slice, never widen past it.
  // A platform role gets `{}` and still sees everything.
  if (identity.role === "PHARMACY") {
    // `pharmacyId` is only ever written on a SENT pharmacy prescription, so
    // this already excludes drafts and other kinds — stated anyway, because
    // the pharmacy's queue must not depend on how another screen writes.
    Object.assign(where, partnerScope(identity, "pharmacyId"), { kind: "PHARMACY" });
    where.status = status && status !== "draft" ? status : { not: "draft" };
  } else if (identity.role === "DOCTOR") {
    Object.assign(where, { doctorId: identity.doctorProfileId ?? "" });
  } else if (isPlatformRole(identity.role)) {
    // A doctor's unsent draft is not the platform's work queue — only asked
    // for by name.
    if (!status) where.status = { not: "draft" };
  } else if (!isPlatformRole(identity.role)) {
    // Unreachable while PRESCRIPTION_ROLES holds, but keeps the default at
    // "match nothing" if a role is ever added to the list without a scope.
    where.id = "";
  }

  // The worklist has to say WHO the prescription is for. The order carries the
  // contact details as given at booking — but `orderId` is OPTIONAL, and every
  // prescription a doctor writes in clinic has none. Those rows rendered
  // "بلا طلب مرتبط" and no patient at all, so `withPatients` below fills the
  // name in from the account for exactly those.
  const include = {
    order: {
      select: { id: true, orderNumber: true, patientName: true, patientPhone: true },
    },
    doctor: { select: { user: { select: { name: true } } } },
  } as const;

  // Keyset paging — preferred. Offset paging over `createdAt desc` duplicates
  // and skips rows as new prescriptions are written between requests.
  if (cursor !== undefined || limit !== undefined) {
    const take = limit ?? 20;
    const keyset = keysetArgs(cursor, take);
    const cursorWhere = "where" in keyset ? keyset.where : undefined;

    const rows = await prisma.prescription.findMany({
      ...keyset,
      include,
      where: cursorWhere ? { AND: [where, cursorWhere] } : where,
    });

    const { items, page: pageMeta } = toPage(rows, take);
    return okList(await decorate(items), pageMeta, { requestId });
  }

  // Legacy offset mode — response shape unchanged for existing callers.
  const [data, total] = await Promise.all([
    prisma.prescription.findMany({
      where,
      include,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.prescription.count({ where }),
  ]);

  return okList(
    await decorate(data),
    { nextCursor: null, hasMore: page * pageSize < total, limit: pageSize },
    { requestId, legacy: { total, page, pageSize } }
  );
});

/**
 * Patient, recipient and progress for each row — what the doctor's table shows
 * in «الاسم · الجهة المُرسَل إليها · الحالة» (#17).
 */
async function decorate<
  T extends {
    id: string;
    patientId: string;
    status: string;
    pharmacyId: string | null;
    recipientId: string | null;
    plannedRecipientId: string | null;
  },
>(rows: T[]) {
  const partnerIds = [
    ...new Set(rows.flatMap((r) => [r.pharmacyId, r.recipientId, r.plannedRecipientId]).filter(Boolean)),
  ] as string[];
  const [withPeople, progress, partners] = await Promise.all([
    withPatients(rows),
    progressOf(rows),
    prisma.partner.findMany({ where: { id: { in: partnerIds } }, select: { id: true, name: true } }),
  ]);
  const names = new Map(partners.map((p) => [p.id, p.name]));
  return withPeople.map((r) => {
    const holder = r.pharmacyId ?? r.recipientId ?? r.plannedRecipientId;
    return {
      ...r,
      recipient: holder ? { id: holder, name: names.get(holder) ?? null } : null,
      progress: progress.get(r.id) ?? null,
    };
  });
}

// POST /api/prescriptions — write a document: saved as a draft, or sent.
//
// A PHARMACY must not write prescriptions. It was in this route's role list
// with the body's `doctorId` trusted, so a pharmacy could mint a prescription
// under any doctor's name, routed to itself — and then "dispense" it.
// Prescribing is the doctor's act; `prescription-flow.ts` takes the doctor
// from the session and refuses a patient the doctor is not treating.
export const POST = withAuth({ roles: PRESCRIPTION_ROLES }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const input = await parseBody(req, createPrescriptionSchema);

  if (identity.role === "PHARMACY") {
    throw new AuthError(403, "الوصفة يكتبها الطبيب — الصيدلية تسجّل الصرف فقط");
  }

  try {
    return ok(await createDocument(identity, input), { status: 201, requestId });
  } catch (error) {
    if (error instanceof PrescriptionFlowError) {
      const code = {
        400: ErrorCode.VALIDATION_FAILED,
        403: ErrorCode.FORBIDDEN,
        404: ErrorCode.NOT_FOUND,
        409: ErrorCode.INVALID_STATE_TRANSITION,
        422: ErrorCode.BUSINESS_RULE_VIOLATION,
      }[error.status];
      return fail(code, error.status, error.message, { requestId });
    }
    throw error;
  }
});

/**
 * Re-exported for `scripts/generate-openapi.ts`.
 *
 * The published OpenAPI schema for this endpoint is derived from THIS object via
 * `z.toJSONSchema`, so the contract handed to the mobile team and the validation
 * the server actually runs cannot drift apart.
 */
export { createPrescriptionSchema };
