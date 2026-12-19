import { ErrorCode, fail } from "@/lib/api-response";
import { StorageError } from "@/server/services/file-storage";

const CODE = {
  400: ErrorCode.VALIDATION_FAILED,
  403: ErrorCode.FORBIDDEN,
  404: ErrorCode.NOT_FOUND,
  409: ErrorCode.INVALID_STATE_TRANSITION,
  413: ErrorCode.VALIDATION_FAILED,
  415: ErrorCode.VALIDATION_FAILED,
  503: ErrorCode.BUSINESS_RULE_VIOLATION,
} as const;

/** Run a storage action, answering a StorageError with its own status and words. */
export async function storageResponse(requestId: string | undefined, run: () => Promise<Response>) {
  try {
    return await run();
  } catch (error) {
    if (error instanceof StorageError) return fail(CODE[error.status], error.status, error.message, { requestId });
    throw error;
  }
}

/** The one file in a multipart body. */
export async function formFile(req: Request, field = "file"): Promise<{ file: unknown; form: FormData }> {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw new StorageError(400, "أرسل الملف كنموذج (multipart/form-data)");
  }
  return { file: form.get(field), form };
}
