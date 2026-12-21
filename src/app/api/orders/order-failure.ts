import { ErrorCode, fail } from "@/lib/api-response";
import { SlotError } from "@/server/services/appointments";
import { OrderError } from "@/server/services/orders";
import { PricingError } from "@/server/services/pricing";

/**
 * A refused order action as a response. One mapping for every order route: the
 * price route answered 404 «not found» for an order that was simply under way.
 * Anything that is not a refusal is thrown on.
 */
export function orderFailure(error: unknown, requestId?: string) {
  if (error instanceof OrderError) {
    switch (error.code) {
      case "NOT_FOUND":
        return fail(ErrorCode.NOT_FOUND, 404, error.message, { requestId });
      case "FORBIDDEN":
        return fail(ErrorCode.FORBIDDEN, 403, error.message, { requestId });
      case "STEP_ALREADY_DONE":
        return fail(ErrorCode.DUPLICATE_RESOURCE, 409, error.message, { requestId });
      case "INVALID_TRANSITION":
      case "OUT_OF_ORDER":
      case "ALREADY_SETTLED":
        return fail(ErrorCode.INVALID_STATE_TRANSITION, 409, error.message, { requestId });
      default:
        return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, error.message, { requestId });
    }
  }
  if (error instanceof PricingError) {
    return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, error.message, { requestId });
  }
  if (error instanceof SlotError) {
    return fail(
      error.status === 404
        ? ErrorCode.NOT_FOUND
        : error.status === 409
          ? ErrorCode.DUPLICATE_RESOURCE
          : ErrorCode.BUSINESS_RULE_VIOLATION,
      error.status,
      error.message,
      { requestId }
    );
  }
  throw error;
}
