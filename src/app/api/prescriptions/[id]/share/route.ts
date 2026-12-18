import { withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { ShareError, shareLinkFor } from "@/server/services/prescription-share";

type Ctx = { params: Promise<{ id: string }> };

const CODE = { 403: ErrorCode.FORBIDDEN, 404: ErrorCode.NOT_FOUND, 409: ErrorCode.INVALID_STATE_TRANSITION } as const;

// POST /api/prescriptions/[id]/share — #29: a link to the document that opens
// without signing in, and the WhatsApp message carrying it to the patient.
export const POST = withAuth<Ctx>({ roles: ["SUPER_ADMIN", "OPERATIONS", "DOCTOR"] }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  try {
    return ok(await shareLinkFor(identity, id, req.nextUrl.origin), { requestId });
  } catch (error) {
    if (error instanceof ShareError) return fail(CODE[error.status], error.status, error.message, { requestId });
    throw error;
  }
});
