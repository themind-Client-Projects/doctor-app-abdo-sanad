import { z } from "zod";
import { withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody } from "@/lib/validation";
import { INCOMING_REJECT_REASON_LABELS } from "@/lib/labels";
import { INCOMING_ACTIONS, INCOMING_SOURCES } from "@/server/services/incoming-rules";
import { IncomingError, SECTION_ROLES, actOnIncoming } from "@/server/services/incoming-work";

type Ctx = { params: Promise<{ source: string; id: string }> };

const reasons = Object.keys(INCOMING_REJECT_REASON_LABELS) as [
  keyof typeof INCOMING_REJECT_REASON_LABELS,
  ...(keyof typeof INCOMING_REJECT_REASON_LABELS)[],
];

// `.strict()` so a client cannot slip a status or a timestamp in beside the
// action: every stamp is the server's clock and the caller's identity.
const actSchema = z
  .object({
    action: z.enum(INCOMING_ACTIONS),
    reason: z.enum(reasons).optional(),
    note: z.string().trim().max(300).optional(),
    partnerId: z.string().trim().min(1).optional(),
    /** #28/#38 — «أرسلت» on a billed referral: the patient's cash received. */
    cashReceived: z.boolean().optional(),
    /** «أرسلت» on a prescription: the name that signs for it. */
    pharmacistName: z.string().trim().min(2, { message: "اكتب اسم الصيدلي" }).max(120).optional(),
  })
  .strict();

const CODE_FOR = {
  400: ErrorCode.VALIDATION_FAILED,
  403: ErrorCode.FORBIDDEN,
  404: ErrorCode.NOT_FOUND,
  409: ErrorCode.INVALID_STATE_TRANSITION,
  422: ErrorCode.BUSINESS_RULE_VIOLATION,
} as const;

// POST /api/incoming/[source]/[id] — one press: استلمت / جهزت / أرسلت / رفض /
// تراجع. The rules (forced order, reject on new work only, the five-minute
// undo) are in `incoming-rules.ts`; this route only parses and reports.
export const POST = withAuth<Ctx>(
  { roles: ["SUPER_ADMIN", ...SECTION_ROLES] },
  async (req, { params }, identity) => {
    const requestId = req.headers.get("x-request-id") ?? undefined;
    const { source, id } = await params;
    const parsedSource = z.enum(INCOMING_SOURCES).safeParse(source);
    if (!parsedSource.success) {
      return fail(ErrorCode.NOT_FOUND, 404, "الطلب غير موجود", { requestId });
    }
    const input = await parseBody(req, actSchema);

    try {
      await actOnIncoming(identity, parsedSource.data, id, input);
      return ok({ done: true }, { requestId });
    } catch (error) {
      if (error instanceof IncomingError) {
        return fail(CODE_FOR[error.status], error.status, error.message, { requestId });
      }
      throw error;
    }
  }
);

export { actSchema };
