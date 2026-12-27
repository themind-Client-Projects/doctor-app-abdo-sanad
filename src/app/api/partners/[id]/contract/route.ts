import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma, TX_OPTIONS } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody, serviceTypeSchema } from "@/lib/validation";
import { sortedJson } from "@/lib/sorted-json";
import { changesOf, logAction } from "@/server/services/audit";

type Ctx = { params: Promise<{ id: string }> };

// A string first: `z.coerce.date()` alone turns `null` into 1970.
const day = (message: string) => z.string({ message }).trim().min(1, { message }).pipe(z.coerce.date({ message }));
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, { message: "الوقت غير صالح" });

/**
 * The whole contract, as the owner's form sends it. `partnerId` comes from the
 * URL only.
 *
 * A key left out is left alone; an empty list, `{}` or `null` empties it. These
 * were free-form Json, so `minPrices: {"X": "n/a"}` could be stored and then
 * silently ignored by the price engine that reads it.
 */
const contractSchema = z
  .object({
    startDate: day("تاريخ البداية مطلوب"),
    endDate: day("تاريخ الانتهاء مطلوب"),
    services: z.array(serviceTypeSchema).max(20).optional(),
    /** By name, as the services screen and the patient app store them. */
    governorates: z.array(z.string().trim().min(1)).max(40).optional(),
    // End may be before start: «08:00 – 00:00» is until midnight.
    workHours: z.object({ start: clock, end: clock }).strict().nullable().optional(),
    minPrices: z
      .partialRecord(
        serviceTypeSchema,
        z.number({ message: "الحد الأدنى رقم" }).positive({ message: "الحد الأدنى أكبر من صفر" }).max(1_000_000_000)
      )
      .optional(),
    terms: z.string().trim().max(10_000).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((v) => v.endDate > v.startDate, {
    message: "تاريخ الانتهاء يجب أن يكون بعد تاريخ البداية",
    path: ["endDate"],
  });

const asList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** Onboarding stored a governorate's id where every reader expects its name. */
async function governorateNames(value: unknown): Promise<string[]> {
  const list = asList(value);
  if (list.length === 0) return [];
  const rows = await prisma.governorate.findMany({ where: { id: { in: list } }, select: { id: true, name: true } });
  const byId = new Map(rows.map((g) => [g.id, g.name]));
  return [...new Set(list.map((v) => byId.get(v) ?? v))];
}

// GET /api/partners/[id]/contract
export const GET = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const data = await prisma.contract.findUnique({
    where: { partnerId: id },
    include: { commissionRules: { where: { effectiveTo: null }, orderBy: { serviceType: "asc" } } },
  });
  if (!data) return fail(ErrorCode.NOT_FOUND, 404, "لا عقد لهذا الشريك", { requestId });
  return ok({ ...data, governorates: await governorateNames(data.governorates) }, { requestId });
});

// PUT /api/partners/[id]/contract — write the contract, or renew it.
//
// Settlement refuses a partner whose contract has ended, and nothing in the app
// could move the date: the endpoint existed and no screen called it.
export const PUT = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, contractSchema);

  const [partner, before] = await Promise.all([
    prisma.partner.findFirst({ where: { id, deletedAt: null }, select: { name: true } }),
    prisma.contract.findUnique({ where: { partnerId: id } }),
  ]);
  if (!partner) return fail(ErrorCode.NOT_FOUND, 404, "الشريك غير موجود", { requestId });

  if (input.governorates?.length) {
    const known = new Set([
      ...(await prisma.governorate.findMany({ select: { name: true } })).map((g) => g.name),
      ...(await governorateNames(before?.governorates)),
    ]);
    const unknown = input.governorates.filter((g) => !known.has(g));
    if (unknown.length > 0) {
      return fail(ErrorCode.INVALID_REFERENCE, 422, `محافظة غير معروفة: ${unknown.join("، ")}`, { requestId });
    }
  }

  // Explicit allow-list — never spread the request body into Prisma.
  const fields = {
    startDate: input.startDate,
    endDate: input.endDate,
    services: input.services && [...new Set(input.services)],
    governorates: input.governorates && [...new Set(input.governorates)],
    workHours: input.workHours === null ? {} : input.workHours,
    minPrices: input.minPrices as Prisma.InputJsonValue | undefined,
    terms: input.terms === undefined ? undefined : input.terms || null,
    isActive: input.isActive,
  };

  const data = await prisma.$transaction(async (tx) => {
    const saved = await tx.contract.upsert({
      where: { partnerId: id },
      update: fields,
      create: { partnerId: id, ...fields },
    });
    const changes = before
      ? changesOf(
          {
            ...before,
            startDate: before.startDate.toISOString(),
            endDate: before.endDate.toISOString(),
            workHours: sortedJson(before.workHours),
            minPrices: sortedJson(before.minPrices),
          } as Record<string, unknown>,
          {
            ...fields,
            startDate: fields.startDate.toISOString(),
            endDate: fields.endDate.toISOString(),
            workHours: sortedJson(fields.workHours),
            minPrices: sortedJson(fields.minPrices),
          }
        )
      : {};
    if (!before || Object.keys(changes).length > 0) {
      await logAction(
        {
          userId: identity.userId,
          action: before ? "تعديل عقد شريك" : "إنشاء عقد شريك",
          entityType: "contract",
          entityId: saved.id,
          subject: partner.name,
          changes,
        },
        tx
      );
    }
    return saved;
  }, TX_OPTIONS);

  return ok(data, { requestId });
});

export { contractSchema };
