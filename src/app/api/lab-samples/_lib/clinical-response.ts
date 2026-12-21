import { ErrorCode, fail } from "@/lib/api-response";
import { ClinicalError } from "@/server/services/clinical-results";

const CODE = {
  403: ErrorCode.FORBIDDEN,
  404: ErrorCode.NOT_FOUND,
  409: ErrorCode.INVALID_STATE_TRANSITION,
  422: ErrorCode.BUSINESS_RULE_VIOLATION,
} as const;

/** Run one act on a sample or a study, answering a refusal in the contract. */
export async function clinicalResponse(requestId: string | undefined, run: () => Promise<Response>) {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ClinicalError) return fail(CODE[error.status], error.status, error.message, { requestId });
    throw error;
  }
}
