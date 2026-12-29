import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ROLES, isPlatformRole, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { nonEmpty, parseBody } from "@/lib/validation";
import { orderScopeFor } from "@/lib/order-slots";
import { PHONE_INVALID, editedPhone } from "@/lib/phone";
import { tripColumns, tripFieldsSchema } from "@/lib/trip-fields";
import { changesOf, logAction } from "@/server/services/audit";
import { asProviderSees, isKnownGovernorate } from "@/server/services/field-work";
import { orderDetail } from "@/server/services/order-board";
import { tellProvidersEdited } from "@/server/services/order-dispatch";
import { updateTrip } from "@/server/services/orders";
import { orderFailure } from "../order-failure";

type Ctx = { params: Promise<{ id: string }> };

const orderPriority = z.enum(["NORMAL", "URGENT", "CRITICAL"], {
  message: "أولوية غير صالحة",
});

// Only genuinely editable descriptive fields are allow-listed. `status` and
// `paymentStatus` belong to the accept / reject / hold endpoints and are
// deliberately absent, as are the assignment columns and `patientId`.
// `.strict()` so an unexpected key is a 400 rather than being silently ignored.
const updateOrderSchema = z
  .object({
    patientName: nonEmpty.optional(),
    patientPhone: nonEmpty.optional(),
    governorateId: nonEmpty.optional(),
    area: z.string().optional(),
    address: z.string().optional(),
    notes: z.string().optional(),
    priority: orderPriority.optional(),
    // #40 — the call centre corrects a trip's destination when confirming it.
    ...tripFieldsSchema,
  })
  .strict();

// GET /api/orders/[id] — the order in full.
//
// `ROLES.STAFF`, matching the list: a list you cannot open is not a feature.
// Scoped the same way the list is, and a provider reads the job — not the call
// centre's notes of its calls, nor who else is on the order.
export const GET = withAuth<Ctx>(
  { roles: ROLES.STAFF },
  async (req, { params }, identity) => {
    const requestId = req.headers.get("x-request-id") ?? undefined;
    const { id } = await params;
    const notFound = () => fail(ErrorCode.NOT_FOUND, 404, "الطلب غير موجود", { requestId });

    if (isPlatformRole(identity.role)) {
      const order = await orderDetail(id);
      return order ? ok(order, { requestId }) : notFound();
    }

    const own = identity.partnerId ?? "";
    const order = await prisma.order.findFirst({
      // An order outside the caller's scope answers 404, not 403 — the same
      // convention the referral routes use, so an id cannot be probed.
      where: { id, deletedAt: null, ...orderScopeFor(identity) },
      include: {
        governorate: true,
        timeline: { orderBy: { step: "asc" } },
        labSamples: { where: { labId: own, deletedAt: null } },
        radiologyRequests: { where: { centerId: own, deletedAt: null } },
      },
    });
    if (!order) return notFound();
    const [shown] = await asProviderSees(identity, [order]);
    return ok(shown, { requestId });
  }
);

// PATCH /api/orders/[id] — Update order.
//
// This used to spread the raw body into prisma.order.update, so one call could
// set `status` / `paymentStatus`, reassign every partner, or rewrite
// `patientId` — bypassing the entire order lifecycle.
export const PATCH = withAuth<Ctx>(
  { roles: ROLES.OPERATIONS },
  async (req, { params }, identity) => {
    const requestId = req.headers.get("x-request-id") ?? undefined;
    const { id } = await params;
    const input = await parseBody(req, updateOrderSchema);

    const before = await prisma.order.findFirst({ where: { id, deletedAt: null } });
    if (!before) return fail(ErrorCode.NOT_FOUND, 404, "الطلب غير موجود", { requestId });

    // One spelling of a number, so a search by it finds the order — and always a
    // number: it is what the nurse or driver is shown to call.
    const patientPhone = input.patientPhone === undefined ? undefined : editedPhone(input.patientPhone, before.patientPhone);
    if (patientPhone === null) {
      return fail(ErrorCode.VALIDATION_FAILED, 422, PHONE_INVALID, {
        requestId,
        details: [{ field: "patientPhone", code: "custom", message: PHONE_INVALID }],
      });
    }

    // `undefined` leaves a column untouched in Prisma.
    const data = {
      patientName: input.patientName,
      patientPhone,
      governorateId: input.governorateId,
      area: input.area,
      address: input.address,
      notes: input.notes,
      priority: input.priority,
      ...tripColumns(input),
    };

    // A destination governorate is a plain column (Order's one relation to
    // Governorate is the pickup side), so it is checked here instead of by a
    // foreign key.
    if (!(await isKnownGovernorate(input.destinationGovernorateId))) {
      return fail(ErrorCode.INVALID_REFERENCE, 422, "محافظة الوجهة غير موجودة", { requestId });
    }

    if (!(await isKnownGovernorate(input.governorateId))) {
      return fail(ErrorCode.INVALID_REFERENCE, 422, "المحافظة غير موجودة", { requestId });
    }

    // `updateTrip`, not a plain update: turning a priced trip into «ذهاب وعودة»
    // doubles its fare, and the price has to move with it.
    try {
      const updated = await updateTrip(id, data);
      const changes = changesOf(before as Record<string, unknown>, data);
      if (Object.keys(changes).length > 0) {
        await logAction({
          userId: identity.userId,
          action: `تعديل بيانات الطلب ${before.orderNumber}`,
          entityType: "order",
          entityId: id,
          subject: before.orderNumber,
          changes,
        });
        await tellProvidersEdited(id);
      }
      return ok(updated, { requestId });
    } catch (error) {
      return orderFailure(error, requestId);
    }
  }
);

export { updateOrderSchema };
