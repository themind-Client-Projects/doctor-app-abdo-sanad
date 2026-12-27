import { z } from "zod";
import { prisma, TX_OPTIONS } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { keysetArgs, ok, okList, toPage } from "@/lib/api-response";
import { parseBody, parseQuery } from "@/lib/validation";
import { logAction } from "@/server/services/audit";
import { membershipFailure, openComplex } from "@/server/services/complex-membership";

const listQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const createComplexSchema = z
  .object({
    partnerId: z.string({ message: "اختر الشريك المالك" }).trim().min(1, { message: "اختر الشريك المالك" }),
    name: z.string({ message: "اسم المجمع مطلوب" }).trim().min(2, { message: "اسم المجمع مطلوب" }).max(120),
    /**
     * Sections to open the complex with.
     *
     * A complex created without any showed "لا أقسام" and needed a second trip
     * through a separate dialog before it described anything. Optional, because
     * they can still be managed afterwards.
     */
    // Deliberately lenient per item: the form is a textarea, so a trailing
    // blank line is a normal thing to send, not a validation error. Blanks and
    // duplicates are dropped by `openComplex` rather than rejected here.
    departments: z.array(z.string().max(80)).max(30).optional(),
  })
  .strict();

const INCLUDE = {
  departments: { orderBy: { name: "asc" } },
  partners: { where: { deletedAt: null }, select: { id: true, name: true, type: true } },
  // «تعليق المجمع / تفعيله»: a complex is on or off with the partner who owns it.
  partner: { select: { id: true, name: true, status: true } },
} as const;

// GET /api/complexes — was unbounded, and each row drags its whole `departments`
// and `partners` array with it, so the payload grew faster than the row count.
export const GET = withAuth({ roles: ROLES.OPERATIONS }, async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { cursor, limit } = parseQuery(req.nextUrl.searchParams, listQuerySchema);
  const keyset = keysetArgs(cursor, limit);

  const rows = await prisma.medicalComplex.findMany({
    where: { AND: [{ deletedAt: null }, keyset.where ?? {}] },
    include: INCLUDE,
    orderBy: keyset.orderBy,
    take: keyset.take,
  });

  const { items, page } = toPage(rows, limit);
  return okList(items, page, { requestId });
});

// POST /api/complexes — the body used to be spread straight into create.
export const POST = withAuth({ roles: ROLES.ADMIN }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const input = await parseBody(req, createComplexSchema);

  try {
    // One transaction: a complex whose sections half-landed would show a
    // partial structure with nothing saying so.
    const data = await prisma.$transaction(async (tx) => {
      const complex = await openComplex(tx, input);
      await logAction(
        { userId: identity.userId, action: "إضافة مجمع", entityType: "complex", entityId: complex.id, subject: input.name },
        tx
      );
      return tx.medicalComplex.findUniqueOrThrow({ where: { id: complex.id }, include: INCLUDE });
    }, TX_OPTIONS);
    return ok(data, { status: 201, requestId });
  } catch (error) {
    const refused = membershipFailure(error, requestId);
    if (refused) return refused;
    throw error;
  }
});

export { listQuerySchema };
export { createComplexSchema };
