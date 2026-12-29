import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { TX_OPTIONS, prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, keysetArgs, ok, okList, toPage } from "@/lib/api-response";
import { paginationSchema, parseBody, parseQuery } from "@/lib/validation";
import { digitsOf, normalizePhone } from "@/lib/phone";
import { USER_ROLE_LABELS } from "@/lib/labels";
import { logAction } from "@/server/services/audit";
import { PROVIDER_ROLES, canHavePassword, hashPassword, passwordSchema } from "@/server/services/user-admin";

const userRole = z.enum([
  "SUPER_ADMIN",
  "OPERATIONS",
  "DOCTOR",
  "LAB",
  "PHARMACY",
  "NURSE",
  "DRIVER",
  "RADIOLOGY",
  "PATIENT",
]);

const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

// `cursor`/`limit` select keyset paging; `page`/`pageSize` stay for the existing
// dashboard screens. Not `.strict()` — an unknown query key is still ignored.
const listQuerySchema = paginationSchema.extend({
  role: z.preprocess(emptyToUndefined, userRole.optional()),
  /**
   * Name, email or phone. Server-side, because the screens load 100 rows and
   * searched those in the browser — so account 101 could not be found at all,
   * on a platform where every patient is an account.
   */
  q: z.preprocess(emptyToUndefined, z.string().trim().min(1).max(80).optional()),
  status: z.preprocess(emptyToUndefined, z.enum(["active", "inactive"]).optional()),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  /** Also count every account by role — over the platform, not this page. */
  census: z.enum(["true", "false"]).optional(),
});

/**
 * A typed phone, whole or in part, in the spelling the numbers are stored in.
 *
 * «0780100» found nobody: a number is stored `964780…`, and the leading zero is
 * in no stored number. Null when the text is not a number at all — a search for
 * «علي 2» is about a name.
 */
function phoneDigits(q: string): string | null {
  if (/\p{L}/u.test(q)) return null;
  const digits = digitsOf(q).replace(/^00/, "");
  const national = digits.replace(/^964/, "").replace(/^0/, "");
  return national.length >= 2 ? national : null;
}

// `.strict()` so an unexpected key is a 400 rather than being silently ignored.
const createUserSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    email: z.string().trim().toLowerCase().email({ message: "البريد الإلكتروني غير صالح" }).optional(),
    phone: z.string().trim().min(6).optional(),
    role: userRole.default("PATIENT"),
    governorateId: z.string().trim().min(1).optional(),
    isActive: z.boolean().default(true),
    /**
     * The initial password, for staff.
     *
     * Without it an account created here could not sign in at all: the password
     * grant needs a hash, `PATCH` deliberately refuses to write one, and the
     * only other way to set one was a CLI script on the server.
     */
    password: passwordSchema.optional(),
  })
  .strict()
  .refine((v) => Boolean(v.email || v.phone), {
    message: "البريد الإلكتروني أو رقم الهاتف مطلوب",
    path: ["email"],
  });

const USER_SELECT = {
  id: true,
  name: true,
  email: true,
  phone: true,
  role: true,
  isActive: true,
  image: true,
  governorateId: true,
  governorate: { select: { name: true } },
  area: true,
  createdAt: true,
  // Whether the account CAN sign in with a password — never the hash itself.
  passwordHash: true,
  partner: { select: { id: true, name: true, deletedAt: true } },
} as const satisfies Prisma.UserSelect;

/** The hash leaves the server as a boolean, and never as itself. */
function present<T extends { passwordHash: string | null }>(row: T) {
  const { passwordHash, ...rest } = row;
  return { ...rest, hasPassword: passwordHash !== null };
}

// GET /api/users — List users (req L265)
export const GET = withAuth({ roles: ROLES.ADMIN }, async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { page, pageSize, role, q, status, cursor, limit, census } = parseQuery(
    req.nextUrl.searchParams,
    listQuerySchema
  );

  const filters: Prisma.UserWhereInput[] = [
    // A deleted account is gone from the owner's point of view. It is kept in
    // the table only so its orders and records still resolve a name.
    { deletedAt: null },
  ];
  if (role) filters.push({ role });
  if (status) filters.push({ isActive: status === "active" });
  if (q) {
    const digits = phoneDigits(q);
    filters.push({
      OR: [
        { name: { contains: q, mode: "insensitive" } },
        { email: { contains: q, mode: "insensitive" } },
        ...(digits ? [{ phone: { contains: digits } }] : []),
      ],
    });
  }
  const where: Prisma.UserWhereInput = { AND: filters };

  // Keyset paging — preferred. Offset paging over `createdAt desc` duplicates
  // and skips rows as new users are created between requests.
  if (cursor !== undefined || limit !== undefined) {
    const take = limit ?? 20;
    const keyset = keysetArgs(cursor, take);
    const cursorWhere = "where" in keyset ? keyset.where : undefined;

    const rows = await prisma.user.findMany({
      ...keyset,
      where: cursorWhere ? { AND: [where, cursorWhere] } : where,
      select: USER_SELECT,
    });

    const { items, page: pageMeta } = toPage(rows, take);
    const byRole =
      census === "true"
        ? await prisma.user.groupBy({ by: ["role"], where: { deletedAt: null }, _count: { _all: true } })
        : null;
    return okList(items.map(present), pageMeta, {
      requestId,
      ...(byRole ? { summary: Object.fromEntries(byRole.map((r) => [r.role, r._count._all])) } : {}),
    });
  }

  // Legacy offset mode — response shape unchanged for existing callers.
  const [users, total] = await Promise.all([
    prisma.user.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: USER_SELECT,
    }),
    prisma.user.count({ where }),
  ]);

  return okList(
    users.map(present),
    { nextCursor: null, hasMore: page * pageSize < total, limit: pageSize },
    { requestId, legacy: { total, page, pageSize } }
  );
});

// POST /api/users — Create a user.
// Previously spread the raw body into prisma.user.create, so an anonymous
// caller could POST {"role":"SUPER_ADMIN"} and mint an admin.
export const POST = withAuth({ roles: ROLES.ADMIN }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const input = await parseBody(req, createUserSchema);

  // Stored canonical, like every other write path. Raw, `07701234567` became a
  // row the OTP sign-in — which normalises — could never find, so the same
  // person's first login silently created a second account.
  let phone: string | null = null;
  if (input.phone) {
    phone = normalizePhone(input.phone);
    if (!phone) {
      return fail(ErrorCode.VALIDATION_FAILED, 400, "رقم الهاتف غير صالح", {
        requestId,
        details: [{ field: "phone", code: "invalid", message: "رقم الهاتف غير صالح" }],
      });
    }
  }

  // A provider account is half of a pair. `POST /api/partners/onboard` creates
  // the User, the Partner, its channels and its Wallet in one transaction; made
  // here, a DOCTOR would sign in to a dashboard that finds no partner behind
  // it, and its first settled order would fail for want of a wallet.
  if (PROVIDER_ROLES.includes(input.role)) {
    return fail(
      ErrorCode.BUSINESS_RULE_VIOLATION,
      422,
      "حسابات الأطباء والمختبرات والصيدليات تُنشأ من صفحة الشركاء — تُنشئ الحساب وسجل الشريك معاً",
      { requestId }
    );
  }

  // The password sign-in is by email; a staff account with a phone alone was
  // created, listed, and could never be opened.
  if (canHavePassword(input.role) && !input.email) {
    return fail(ErrorCode.VALIDATION_FAILED, 400, "حساب الموظف يحتاج بريداً إلكترونياً — به يدخل إلى لوحته", {
      requestId,
      details: [{ field: "email", code: "required", message: "البريد الإلكتروني مطلوب لحساب الموظف" }],
    });
  }

  if (input.password && !canHavePassword(input.role)) {
    return fail(
      ErrorCode.BUSINESS_RULE_VIOLATION,
      422,
      "المرضى يدخلون برمز الهاتف أو Google — لا تُعيَّن لهم كلمة مرور",
      { requestId }
    );
  }

  const passwordHash = input.password ? await hashPassword(input.password) : null;

  const created = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        name: input.name ?? null,
        email: input.email ?? null,
        phone,
        role: input.role,
        governorateId: input.governorateId ?? null,
        isActive: input.isActive,
        passwordHash,
      },
      select: USER_SELECT,
    });
    await logAction(
      {
        userId: identity.userId,
        action: `إنشاء حساب ${USER_ROLE_LABELS[input.role]}`,
        entityType: "user",
        entityId: user.id,
        subject: user.name ?? user.email ?? user.phone,
        details: { role: input.role, email: user.email, phone, withPassword: passwordHash !== null },
      },
      tx
    );
    return user;
  }, TX_OPTIONS);

  return ok(present(created), { status: 201, requestId });
});

export { listQuerySchema };
export { createUserSchema };
