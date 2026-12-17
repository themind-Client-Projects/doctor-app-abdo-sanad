import { ErrorCode, fail } from "@/lib/api-response";
import { PrescriptionFlowError } from "@/server/services/prescription-flow";

/**
 * Run one step of the prescription flow and report its refusal in the
 * response contract. `_lib` is a private folder — no route is served from it.
 */
export async function flowResponse(requestId: string | undefined, run: () => Promise<Response>) {
  try {
    return await run();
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
}
