import { z } from "zod";
import type { Prisma, UserRole } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { patientHomeAddresses, withPatients } from "@/server/services/patient-contacts";
import { searchPrescriptionIds } from "@/server/services/worklist-search";
import { prescriptionNext } from "@/lib/clinical-stages";
import { alreadyDelivered } from "@/lib/medicine-delivery";
import { AuthError, isPlatformRole, partnerScope, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, keysetArgs, ok, okList, toPage } from "@/lib/api-response";
import { nonEmpty, parseBody, parseQuery } from "@/lib/validation";
import { PRESCRIPTION_KINDS } from "@/server/services/prescription-docs";
import {
  PrescriptionFlowError,
  createDocument,
  deliveriesOnHold,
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

// Not `.strict()` — an unknown query key is still ignored.
const listQuerySchema = z.object({
  patientId: z.preprocess(emptyToUndefined, nonEmpty.optional()),
  doctorId: z.preprocess(emptyToUndefined, nonEmpty.optional()),
  pharmacyId: z.preprocess(emptyToUndefined, nonEmpty.optional()),
  status: z.preprocess(emptyToUndefined, prescriptionStatus.optional()),
  kind: z.preprocess(emptyToUndefined, z.enum(PRESCRIPTION_KINDS).optional()),
  /** The call centre's two tabs (#23, #24): waiting for it, and dealt with. */
  awaiting: z.preprocess(emptyToUndefined, z.enum(["routing", "routed"]).optional()),
  /** `none` — a prescription no pharmacy holds. */
  held: z.preprocess(emptyToUndefined, z.enum(["yes", "none"]).optional()),
  q: z.preprocess(emptyToUndefined, z.string().trim().max(120).optional()),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

/**
 * The five-kind document (owner's answers #20–#24) — see `documentInputSchema`.
 * Kept under its old name: `scripts/generate-openapi.ts` publishes it, and
 * every body the old contract accepted is still accepted but one with an
 * `orderId`, which the server decides.
 */
const createPrescriptionSchema = documentInputSchema;

// GET /api/prescriptions — List prescriptions.
// Previously took no filters at all, so a pharmacy had to page through every
// prescription in the system to find its own.
export const GET = withAuth({ roles: PRESCRIPTION_ROLES }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { patientId, doctorId, pharmacyId, status, kind, awaiting, held, q, cursor, limit } = parseQuery(
    req.nextUrl.searchParams,
    listQuerySchema
  );

  const where: Prisma.PrescriptionWhereInput = { deletedAt: null };
  if (patientId) where.patientId = patientId;
  if (kind) where.kind = kind;
  if (awaiting === "routing") {
    // «توجيه عام عبر التطبيق», or a patient asking for delivery: sent, held by
    // nobody, and not yet dealt with.
    Object.assign(where, {
      routeVia: "CALL_CENTRE",
      status: "new",
      routedAt: null,
      pharmacyId: null,
      recipientId: null,
    });
  }
  if (awaiting === "routed") {
    Object.assign(where, { routeVia: "CALL_CENTRE", routedAt: { not: null }, status: { not: "draft" } });
  }
  if (doctorId) where.doctorId = doctorId;
  if (held) where.pharmacyId = held === "yes" ? { not: null } : null;
  if (pharmacyId) where.pharmacyId = pharmacyId;
  const ids = await searchPrescriptionIds(q);
  if (ids) where.id = { in: ids };

  // Tenant scope, applied LAST so it overrides the client-supplied filters —
  // those may only narrow within the caller's own slice, never widen past it.
  // A platform role gets `{}` and still sees everything.
  if (identity.role === "PHARMACY") {
    // `pharmacyId` is only ever written on a SENT pharmacy prescription, so
    // this already excludes drafts and other kinds — stated anyway, because
    // the pharmacy's queue must not depend on how another screen writes.
    Object.assign(where, partnerScope(identity, "pharmacyId"), { kind: "PHARMACY" });
    where.status = { not: "draft" };
  } else if (identity.role === "DOCTOR") {
    Object.assign(where, { doctorId: identity.doctorProfileId ?? "" });
  } else if (isPlatformRole(identity.role)) {
    // A doctor's unsent draft is not the platform's work queue — only asked
    // for by name.
    if (status !== "draft" && !where.status) where.status = { not: "draft" };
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
      select: { id: true, orderNumber: true, status: true, serviceType: true, patientName: true, patientPhone: true },
    },
    doctor: { select: { user: { select: { name: true } } } },
  } as const;

  // Applied to the rows and not to the counts: the strip still says how many
  // wait at the other stages.
  const narrowed: Prisma.PrescriptionWhereInput = status ? { status } : {};
  const keyset = keysetArgs(cursor, limit);
  const [rows, counts] = await Promise.all([
    prisma.prescription.findMany({ ...keyset, include, where: { AND: [where, narrowed, keyset.where ?? {}] } }),
    prisma.prescription.groupBy({ by: ["status"], where, _count: { _all: true } }),
  ]);

  const { items, page } = toPage(rows, limit);
  const shown = await decorate(items);
  // "Nearest" is the employee's judgement, so the row has to say where the
  // patient is.
  const homes = awaiting && isPlatformRole(identity.role) ? await patientHomeAddresses(items.map((r) => r.patientId)) : null;
  return okList(
    homes ? shown.map((r) => ({ ...r, address: homes.get(r.patientId) ?? null })) : shown,
    page,
    { requestId, summary: { counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])) } }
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
    routeVia: string | null;
    routedAt: Date | null;
    orderId: string | null;
    expiresAt: Date | null;
    order: { status: string; serviceType: string } | null;
  },
>(rows: T[]) {
  const partnerIds = [
    ...new Set(rows.flatMap((r) => [r.pharmacyId, r.recipientId, r.plannedRecipientId]).filter(Boolean)),
  ] as string[];
  const [withPeople, progress, onHold, partners] = await Promise.all([
    withPatients(rows),
    progressOf(rows),
    deliveriesOnHold(rows),
    prisma.partner.findMany({ where: { id: { in: partnerIds } }, select: { id: true, name: true } }),
  ]);
  const names = new Map(partners.map((p) => [p.id, p.name]));
  return withPeople.map((r) => {
    const holder = r.pharmacyId ?? r.recipientId ?? r.plannedRecipientId;
    return {
      ...r,
      recipient: holder ? { id: holder, name: names.get(holder) ?? null } : null,
      progress: progress.get(r.id) ?? null,
      /** The next rung of dispensing, or why it must wait. */
      next: prescriptionNext(r.status, {
        pharmacy: r.pharmacyId !== null,
        expired: r.expiresAt !== null && r.expiresAt.getTime() < Date.now() && !alreadyDelivered(r.order),
        onHold: onHold.has(r.id),
      }),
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
export { listQuerySchema };
