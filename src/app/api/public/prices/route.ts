import type { OrderSource, ServiceType } from "@prisma/client";
import { z } from "zod";
import { withMaybeAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { prisma } from "@/lib/prisma";
import { TRIP_TYPES } from "@/lib/trip-fields";
import { parseQuery, serviceTypeSchema } from "@/lib/validation";
import { sellsIn } from "@/server/services/channel-pool";
import { PricingError, quoteService } from "@/server/services/pricing";

/**
 * GET /api/public/prices — what a service costs in a given storefront.
 *
 * The figure comes from `quoteService()`, the same function that prices the
 * order. This route used to read `PriceConfig` by itself and left out two
 * things the admin edits beside the price: a switched-off service still showed
 * a fare, and a standing discount was charged but never advertised.
 *
 * `partnerId` adds what is particular to one provider (their own offer, their
 * contract's floor), and a provider who does not offer the service has no price
 * for it: the booking would be refused. A signed-in patient's membership is counted too, so the
 * figure shown before «تأكيد» is the one the booking records.
 */

const querySchema = z.object({
  service: serviceTypeSchema,
  channel: z.enum(["DIRECT", "SANAD", "COMPLEX"]).default("DIRECT"),
  partnerId: z.string().trim().min(1).max(60).optional(),
  /** ROUND_TRIP is two trips at the fare. Ignored for any other service. */
  tripType: z.enum(TRIP_TYPES).optional(),
  /** «كود الخصم», for a signed-in patient: a code is one use for each of them.
   *  Looked at here and spent by the booking. */
  couponCode: z.string().trim().min(1).max(40).optional(),
});

/** The same questions `POST /api/v1/me/bookings` asks before it takes a booking. */
const offers = async (partnerId: string, serviceType: ServiceType, channel: OrderSource) =>
  (await prisma.serviceConfig.count({
    where: {
      partnerId,
      serviceType,
      status: { in: ["ACTIVE", "REACTIVATED"] },
      partner: { status: "ACTIVE", deletedAt: null, AND: [sellsIn(channel)] },
    },
  })) > 0;

export const GET = withMaybeAuth(async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { service, channel, partnerId, tripType, couponCode } = parseQuery(req.nextUrl.searchParams, querySchema);

  const unavailable = () =>
    ok({ serviceType: service, channel, available: false, price: null, listPrice: null }, { requestId });
  if (partnerId && !(await offers(partnerId, service, channel))) return unavailable();

  const refuseCode = (message: string) =>
    fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, message, {
      requestId,
      details: [{ field: "couponCode", code: "invalid", message }],
    });
  if (couponCode && identity?.role !== "PATIENT") return refuseCode("سجّل الدخول لاستخدام كود الخصم");

  try {
    const quote = await quoteService({
      serviceType: service,
      source: channel,
      partnerId: partnerId ?? null,
      tripType: tripType ?? null,
      couponCode: couponCode ?? null,
      userId: identity?.role === "PATIENT" ? identity.userId : null,
    });
    return ok(
      {
        serviceType: service,
        channel,
        available: true,
        price: Number(quote.totalAmount),
        /** Before the discount; equal to `price` when there is none. */
        listPrice: Number(quote.subtotal),
        /** Did the code bring the price down? False when a larger discount
         *  already applies, and then it is not spent. Null when none was sent. */
        couponApplied: couponCode ? quote.appliedCoupon !== null : null,
      },
      { requestId }
    );
  } catch (error) {
    // No price row, or one the admin switched off. `null`, not 0 — an unpriced
    // service is not a free one.
    if (error instanceof PricingError && error.code === "NO_PRICE") {
      return unavailable();
    }
    if (error instanceof PricingError) return refuseCode(error.message);
    throw error;
  }
});

export { querySchema as pricesQuerySchema };
