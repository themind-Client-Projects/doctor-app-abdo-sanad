import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, keysetArgs, ok, okList, toPage } from "@/lib/api-response";
import { paginationSchema, parseQuery } from "@/lib/validation";
import { liveComplex } from "@/server/services/complex-membership";
import { completedOrdersOf } from "@/server/services/platform-figures";

const partnerType = z.enum(
  ["DOCTOR", "LAB", "PHARMACY", "NURSE", "DRIVER", "RADIOLOGY"],
  { message: "نوع الشريك غير صالح" }
);

const partnerStatus = z.enum(["ACTIVE", "SUSPENDED", "PENDING", "PAUSED"], {
  message: "حالة غير صالحة",
});

// `cursor`/`limit` select keyset paging; `page`/`pageSize` stay for the existing
// dashboard screens. Not `.strict()` — an unknown query key is still ignored.
const listQuerySchema = paginationSchema.extend({
  type: partnerType.optional(),
  status: partnerStatus.optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  /** Restrict to partners selling through one storefront. */
  channel: z.enum(["DIRECT", "SANAD", "COMPLEX"]).optional(),
  /** «المؤرشفون» — retired partners only. The owner's; dispatch never sees one. */
  archived: z.enum(["true", "false"]).optional(),
});

// GET /api/partners — List all partners (req L128-182).
// The dispatch centre has its own list: /api/operations/providers.
export const GET = withAuth({ roles: ROLES.OPERATIONS }, async (req, _ctx, identity) => {
  // Clamped by `paginationSchema`: pageSize was unbounded and a non-numeric
  // ?page produced skip: NaN.
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { page, pageSize, type, status, cursor, limit, channel, archived } = parseQuery(
    req.nextUrl.searchParams,
    listQuerySchema
  );

  if (archived === "true" && identity.role !== "SUPER_ADMIN") {
    return fail(ErrorCode.FORBIDDEN, 403, "الشركاء المؤرشفون من صلاحية الإدارة", { requestId });
  }

  const where: Prisma.PartnerWhereInput = {
    // Partners are retired by soft-delete, so historical orders keep naming who
    // served them. Without this they would keep appearing in dispatch pickers.
    deletedAt: archived === "true" ? { not: null } : null,
    ...(type ? { type } : {}),
    ...(status ? { status } : {}),
    // Membership is a row, so "in this storefront" is an indexed join rather
    // than a boolean scan — and it can say "suspended in Sanad only".
    ...(channel ? { channels: { some: { channel, status: { not: "SUSPENDED" } } } } : {}),
  };

  const include = {
    user: {
      select: {
        id: true,
        email: true,
        phone: true,
        // What the edit form shows for a doctor — PATCH accepts these three.
        doctorProfile: { select: { specialtyId: true, experience: true, gender: true } },
      },
    },
    governorate: { select: { id: true, name: true } },
    complex: { select: { id: true, name: true } },
    // Which partners own a medical complex — `MedicalComplex.partnerId` is
    // @unique, so a complex IS a partner plus this row. The admin screen had a
    // "المجمعات الطبية" tab filtering on `type: "COMPLEX"`, a value the
    // `UserRole` enum has never contained, so that tab always came back empty.
    ownedComplex: { select: { id: true, name: true, deletedAt: true } },
    channels: { select: { channel: true, status: true } },
    contract: { select: { id: true, isActive: true, endDate: true } },
  } as const;

  /** `completedOrders` is counted: the table printed `Partner.totalTasks`, which only the seed ever wrote. */
  const present = async <
    T extends { id: string; totalTasks: number; ownedComplex: { id: string; name: string; deletedAt: Date | null } | null },
  >(
    rows: T[]
  ) => {
    const done = await completedOrdersOf(rows.map((r) => r.id));
    return rows.map(({ totalTasks: _seeded, ...r }) => {
      void _seeded;
      return { ...r, ownedComplex: liveComplex(r.ownedComplex), completedOrders: done.get(r.id) ?? 0 };
    });
  };

  // Keyset paging — preferred. Offset paging over `createdAt desc` duplicates
  // and skips rows as new partners are onboarded between requests.
  if (cursor !== undefined || limit !== undefined) {
    const take = limit ?? 20;
    const keyset = keysetArgs(cursor, take);
    const cursorWhere = "where" in keyset ? keyset.where : undefined;

    const rows = await prisma.partner.findMany({
      ...keyset,
      where: cursorWhere ? { AND: [where, cursorWhere] } : where,
      include,
    });

    const { items, page: pageMeta } = toPage(rows, take);
    return okList(await present(items), pageMeta, { requestId });
  }

  // Legacy offset mode — response shape unchanged for existing callers.
  const [partners, total] = await Promise.all([
    prisma.partner.findMany({
      where,
      include,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.partner.count({ where }),
  ]);

  return okList(
    await present(partners),
    { nextCursor: null, hasMore: page * pageSize < total, limit: pageSize },
    { requestId, legacy: { total, page, pageSize } }
  );
});

export { listQuerySchema };
