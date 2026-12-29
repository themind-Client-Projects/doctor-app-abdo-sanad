import { z } from "zod";
import { tripFieldsSchema } from "@/lib/trip-fields";
import { isKnownGovernorate } from "@/server/services/field-work";
import type { OrderStatus, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ROLES, isPlatformRole, withAuth } from "@/lib/api-auth";
import { orderScopeFor } from "@/lib/order-slots";
import {
  BOARD_INCLUDE,
  OUT_IN_THE_FIELD,
  closedSince,
  describeOrders,
  searchOrderIds,
  type BoardOrder,
} from "@/server/services/order-board";
import { dispatchable } from "@/server/services/order-dispatch";
import { startOfBaghdadDay } from "@/lib/time";
import { createPhoneOrder } from "@/server/services/phone-order";
import { FIELD_ROLES, acceptedOrderIds, asProviderSees } from "@/server/services/field-work";
import { orderFailure } from "./order-failure";
import { slotSchema } from "./slot";
import { ErrorCode, fail, keysetArgs, ok, okList, toPage } from "@/lib/api-response";
import { nonEmpty, paginationSchema, parseBody, parseQuery, serviceTypeSchema } from "@/lib/validation";

const orderStatus = z.enum(
  [
    "NEW",
    "ACCEPTED",
    "ASSIGNED",
    "IN_TRANSIT",
    "ARRIVED",
    "IN_PROGRESS",
    "COMPLETED",
    "CANCELLED",
    "DELAYED",
  ],
  { message: "حالة طلب غير صالحة" }
);
const orderPriority = z.enum(["NORMAL", "URGENT", "CRITICAL"], {
  message: "أولوية غير صالحة",
});
const orderSource = z.enum(["COMPLEX", "SANAD", "DIRECT"], {
  message: "مصدر الطلب غير صالح",
});
/** No card: nothing in the app takes one. */
const orderPaymentMethod = z.enum(["CASH", "WALLET"], { message: "طريقة الدفع غير صالحة" });

/** `?status=` with no value means "no filter", as it did before. */
const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

/**
 * `?status=` used to go straight into a Prisma enum filter, so ?status=foo threw
 * a 500. The operations tracking page also sends several statuses as ONE
 * comma-separated string, which is why that page was permanently empty.
 */
const statusFilter = z
  .string()
  .transform((raw) =>
    raw
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean)
  )
  .refine(
    (values) =>
      values.length > 0 && values.every((value) => orderStatus.safeParse(value).success),
    { message: "حالة طلب غير صالحة" }
  )
  .transform((values) => values as OrderStatus[]);

// `cursor`/`limit` select keyset paging; `page`/`pageSize` stay for the existing
// dashboard screens. Not `.strict()` — an unknown query key is still ignored.
const listQuerySchema = paginationSchema.extend({
  status: z.preprocess(emptyToUndefined, statusFilter.optional()),
  priority: z.preprocess(emptyToUndefined, orderPriority.optional()),
  serviceType: z.preprocess(emptyToUndefined, serviceTypeSchema.optional()),
  source: z.preprocess(emptyToUndefined, orderSource.optional()),
  /** Number, patient, phone, governorate or area — over every order. */
  q: z.preprocess(emptyToUndefined, z.string().trim().max(80).optional()),
  /** `me` — «طلباتي»; `none` — nobody has taken it. The call centre's only. */
  owner: z.preprocess(emptyToUndefined, z.enum(["me", "none"]).optional()),
  /** Everything not finished. */
  open: z.enum(["1"]).optional(),
  /** Completed or cancelled today, Baghdad time. */
  closed: z.enum(["today"]).optional(),
  /** A nurse or a driver was sent for it. */
  field: z.enum(["1"]).optional(),
  /** No sample received for it yet — what a lab may still link one to. */
  unsampled: z.enum(["1"]).optional(),
  /** What the dispatch board can assign. The call centre's only. */
  dispatchable: z.enum(["1"]).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const patientDetail = z
  .string({ message: "بيانات المريض ونوع الخدمة مطلوبة" })
  .trim()
  .min(1, { message: "بيانات المريض ونوع الخدمة مطلوبة" });

// `.strict()` so an unexpected key is a 400 rather than being silently ignored —
// the body used to be read field by field but with no validation, so a missing
// patientId produced a Prisma crash rather than a 400, and an arbitrary string
// could be written into an enum column.
const createOrderSchema = z
  .object({
    patientId: patientDetail,
    patientName: patientDetail,
    patientPhone: patientDetail,
    serviceType: serviceTypeSchema,
    priority: orderPriority.default("NORMAL"),
    source: orderSource.default("DIRECT"),
    governorateId: nonEmpty.optional(),
    area: nonEmpty.optional(),
    address: nonEmpty.optional(),
    paymentMethod: orderPaymentMethod.default("CASH"),
    notes: nonEmpty.optional(),
    /** The doctor and time agreed on the phone, for a consultation. */
    providerId: nonEmpty.optional(),
    slot: slotSchema.optional(),
    // #33/#40 — a trip's destination and kind, taken on the phone.
    ...tripFieldsSchema,
  })
  .strict();

// GET /api/orders — List orders with filters
export const GET = withAuth({ roles: ROLES.STAFF }, async (req, _ctx, identity) => {
  // Clamped by `paginationSchema`: an unbounded pageSize dumped the whole table,
  // and a non-numeric ?page produced skip: NaN and a 500.
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { page, pageSize, status, priority, serviceType, source, q, owner, open, closed, field, unsampled, ...more } =
    parseQuery(req.nextUrl.searchParams, listQuerySchema);
  const { cursor, limit } = more;
  const callCentre = isPlatformRole(identity.role);

  // Scoped to the caller, ALWAYS.
  //
  // This was OPERATIONS-only, which is why the partner dashboard had no way to
  // read a nurse's visits or a driver's trips and its pages pointed at
  // `/api/dashboard/*` routes that were never built. Opening it to staff is only
  // safe because the scope is applied here rather than trusted from a query
  // parameter: a partner sees the orders in THEIR assignment column and no
  // others, and a partner row that is missing matches nothing.
  const where: Prisma.OrderWhereInput = { ...orderScopeFor(identity), deletedAt: null };
  if (status) where.status = status.length === 1 ? status[0] : { in: status };
  else if (open) where.status = { notIn: ["COMPLETED", "CANCELLED"] };
  if (priority) where.priority = priority;
  if (serviceType) where.serviceType = serviceType;
  if (source) where.source = source;
  if (owner && callCentre) where.operationsEmployeeId = owner === "me" ? identity.userId : null;
  // The screen searched the hundred newest it had loaded; an older order was
  // «not found» by its own number.
  const found = await searchOrderIds(q);
  // The search reads the phone and the area: before «موافق» a nurse or driver
  // could confirm either by typing it.
  const matching =
    found && (FIELD_ROLES as readonly string[]).includes(identity.role)
      ? [...(await acceptedOrderIds(identity, found))]
      : found;
  const scoped: Prisma.OrderWhereInput = {
    AND: [
      where,
      ...(matching ? [{ id: { in: matching } }] : []),
      ...(closed ? [closedSince(startOfBaghdadDay())] : []),
      ...(field ? [OUT_IN_THE_FIELD] : []),
      ...(unsampled ? [{ labSamples: { none: { deletedAt: null } } }] : []),
      ...(more.dispatchable && callCentre ? [await dispatchable()] : []),
    ],
  };

  // Whoever answers the phones sees who holds an order and who refused it; a
  // provider sees the job.
  const present = async (rows: BoardOrder[]) =>
    callCentre ? describeOrders(rows) : asProviderSees(identity, rows.map(jobOnly));

  // Keyset paging — preferred. Offset paging over `createdAt desc` duplicates
  // and skips rows as new orders arrive between requests.
  if (cursor !== undefined || limit !== undefined) {
    const take = limit ?? 20;
    const keyset = keysetArgs(cursor, take);
    const cursorWhere = "where" in keyset ? keyset.where : undefined;

    const rows = await prisma.order.findMany({
      ...keyset,
      where: cursorWhere ? { AND: [scoped, cursorWhere] } : scoped,
      include: BOARD_INCLUDE,
    });

    const { items, page: pageMeta } = toPage(rows, take);
    return okList(await present(items), pageMeta, { requestId });
  }

  // Legacy offset mode — response shape unchanged for existing callers.
  const [orders, total] = await Promise.all([
    prisma.order.findMany({
      where: scoped,
      include: BOARD_INCLUDE,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.order.count({ where: scoped }),
  ]);

  return okList(
    await present(orders),
    { nextCursor: null, hasMore: page * pageSize < total, limit: pageSize },
    { requestId, legacy: { total, page, pageSize } }
  );
});

/** Without the other providers' names and phones; `asProviderSees` drops the rest. */
function jobOnly(o: BoardOrder) {
  const {
    assignedDoctor: _d,
    assignedLab: _l,
    assignedPharmacy: _p,
    assignedRadiology: _r,
    assignedNurse: _n,
    assignedDriver: _v,
    ...job
  } = o;
  void [_d, _l, _p, _r, _n, _v];
  return job;
}

// POST /api/orders — «طلب هاتفي», an order taken over the phone.
export const POST = withAuth({ roles: ROLES.OPERATIONS }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const input = await parseBody(req, createOrderSchema);
  if (!(await isKnownGovernorate(input.destinationGovernorateId))) {
    return fail(ErrorCode.INVALID_REFERENCE, 422, "محافظة الوجهة غير موجودة", { requestId });
  }
  if (!(await isKnownGovernorate(input.governorateId))) {
    return fail(ErrorCode.INVALID_REFERENCE, 422, "المحافظة غير موجودة", { requestId });
  }
  try {
    return ok(await createPhoneOrder(input, identity.userId), { status: 201, requestId });
  } catch (error) {
    return orderFailure(error, requestId);
  }
});

export { listQuerySchema };
export { createOrderSchema };
