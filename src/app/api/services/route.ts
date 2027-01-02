import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma, TX_OPTIONS } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok, okList } from "@/lib/api-response";
import { parseBody, parseQuery, serviceTypeSchema } from "@/lib/validation";
import { SERVICE_TYPE_LABELS } from "@/lib/labels";
import { roundShare } from "@/lib/shares";
import { logAction } from "@/server/services/audit";
import { serviceStatus, workHoursSchema } from "./schema";

/**
 * Platform-wide service configuration — "إدارة الخدمات" (req L183-198).
 */

const listQuerySchema = z.object({
  partnerId: z.string().trim().min(1).optional(),
  serviceType: serviceTypeSchema.optional(),
  status: serviceStatus.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(100),
  /** The last row's id — `ServiceConfig` has no `createdAt` to page over. */
  cursor: z.string().trim().min(1).optional(),
});

const createSchema = z
  .object({
    partnerId: z.string({ message: "الشريك مطلوب" }).trim().min(1, { message: "الشريك مطلوب" }),
    serviceType: serviceTypeSchema,
    status: serviceStatus.default("ACTIVE"),
    dailyCapacity: z.number().int().min(0).max(10_000).nullable().optional(),
    isHomeService: z.boolean().default(false),
    isBloodDraw: z.boolean().default(false),
    governorates: z.array(z.string()).optional(),
    workHours: workHoursSchema.nullable().optional(),
    /**
     * نسبة الشريك من ١٠٠, asked for only when the partner's contract has no rule
     * for this service. Same rule as onboarding: the rest is the platform's.
     */
    partnerShare: z.number().finite().min(1).max(100).optional(),
  })
  .strict();

const PARTNER = { select: { id: true, name: true, type: true, status: true } } as const;

export const GET = withAuth({ roles: ROLES.OPERATIONS }, async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { partnerId, serviceType, status, limit, cursor } = parseQuery(
    req.nextUrl.searchParams,
    listQuerySchema
  );

  const where: Prisma.ServiceConfigWhereInput = {
    // Archived partners' services were still listed, and could be «activated».
    partner: { deletedAt: null },
    ...(partnerId ? { partnerId } : {}),
    ...(serviceType ? { serviceType } : {}),
    ...(status ? { status } : {}),
  };

  const rows = await prisma.serviceConfig.findMany({
    where,
    take: limit + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    orderBy: [{ partnerId: "asc" }, { serviceType: "asc" }, { id: "asc" }],
    include: { partner: PARTNER },
  });
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;

  // A service with no open rule takes bookings that can never be settled.
  const rules = await prisma.commissionRule.findMany({
    where: { effectiveTo: null, contract: { partnerId: { in: [...new Set(items.map((r) => r.partnerId))] } } },
    select: { serviceType: true, contract: { select: { partnerId: true } } },
  });
  const ruled = new Set(rules.map((r) => `${r.contract.partnerId}:${r.serviceType}`));

  return okList(
    items.map((r) => ({ ...r, hasRule: ruled.has(`${r.partnerId}:${r.serviceType}`) })),
    { nextCursor: hasMore ? items[items.length - 1].id : null, hasMore, limit },
    { requestId }
  );
});

// POST /api/services — enable a service for a partner, with the percentage it
// is settled at when the contract has none yet.
export const POST = withAuth({ roles: ROLES.ADMIN }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const input = await parseBody(req, createSchema);

  const partner = await prisma.partner.findFirst({
    where: { id: input.partnerId, deletedAt: null },
    select: {
      name: true,
      serviceConfigs: { where: { serviceType: input.serviceType }, select: { id: true } },
      contract: {
        select: {
          id: true,
          services: true,
          commissionRules: { where: { serviceType: input.serviceType, effectiveTo: null }, select: { id: true } },
        },
      },
    },
  });
  if (!partner) return fail(ErrorCode.NOT_FOUND, 404, "الشريك غير موجود", { requestId });
  const label = SERVICE_TYPE_LABELS[input.serviceType];
  if (partner.serviceConfigs.length > 0) {
    return fail(ErrorCode.DUPLICATE_RESOURCE, 409, `خدمة «${label}» معرّفة لهذا الشريك بالفعل — عدّلها`, { requestId });
  }
  const { contract } = partner;
  if (!contract) {
    return fail(
      ErrorCode.BUSINESS_RULE_VIOLATION,
      422,
      "لا عقد لهذا الشريك — أنشئه من صفحته ← «العقود» أولاً، فلا يُسوّى طلب بلا عقد",
      { requestId }
    );
  }
  const needsRule = contract.commissionRules.length === 0;
  if (needsRule && input.partnerShare === undefined) {
    return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, `لا نسبة لخدمة «${label}» في عقد هذا الشريك — أدخل نسبته منها`, {
      requestId,
    });
  }
  if (!needsRule && input.partnerShare !== undefined) {
    return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "لهذه الخدمة نسبة سارية — تُعدَّل من محرك النسب", { requestId });
  }

  const data = await prisma.$transaction(async (tx) => {
    const created = await tx.serviceConfig.create({
      // Explicit allow-list — never spread the body into Prisma.
      data: {
        partnerId: input.partnerId,
        serviceType: input.serviceType,
        status: input.status,
        dailyCapacity: input.dailyCapacity ?? null,
        isHomeService: input.isHomeService,
        isBloodDraw: input.isBloodDraw,
        ...(input.governorates ? { governorates: input.governorates } : {}),
        ...(input.workHours ? { workHours: input.workHours } : {}),
      },
      include: { partner: PARTNER },
    });
    if (needsRule && input.partnerShare !== undefined) {
      const partnerShare = roundShare(input.partnerShare);
      await tx.commissionRule.create({
        // In force from now — never backdated over orders already placed.
        data: {
          contractId: contract.id,
          serviceType: input.serviceType,
          partnerShare,
          waridShare: roundShare(100 - partnerShare),
        },
      });
    }
    // The contract lists what it covers; onboarding writes the same list.
    const listed = Array.isArray(contract.services) ? (contract.services as string[]) : [];
    if (!listed.includes(input.serviceType)) {
      await tx.contract.update({ where: { id: contract.id }, data: { services: [...listed, input.serviceType] } });
    }
    await logAction(
      {
        userId: identity.userId,
        action: `إضافة خدمة «${label}»`,
        entityType: "service",
        entityId: created.id,
        subject: partner.name,
        details: input.partnerShare === undefined ? undefined : { partnerShare: input.partnerShare },
      },
      tx
    );
    return created;
  }, TX_OPTIONS);

  return ok(data, { status: 201, requestId });
});

export { listQuerySchema };
export { createSchema };
