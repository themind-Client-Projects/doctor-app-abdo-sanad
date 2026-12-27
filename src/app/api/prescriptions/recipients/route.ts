import { z } from "zod";
import { withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { parseQuery } from "@/lib/validation";
import { PRESCRIPTION_KINDS } from "@/server/services/prescription-docs";
import { recipientsFor } from "@/server/services/prescription-flow";

const querySchema = z.object({ kind: z.enum(PRESCRIPTION_KINDS) }).strict();

// GET /api/prescriptions/recipients?kind= — where the doctor may send this kind.
//
// A doctor-safe list instead of `/api/partners`, which is operations-only and
// returns far more than a name. Pharmacies are platform-wide («داخل مجمعه أو
// من القائمة», #24) — name and area, which the public pharmacy page already
// shows; labs and radiology centres come from the doctor's own complex (#23).
export const GET = withAuth({ roles: ["DOCTOR", "SUPER_ADMIN", "OPERATIONS"] }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { kind } = parseQuery(req.nextUrl.searchParams, querySchema);
  return ok(await recipientsFor(identity, kind), { requestId });
});

export { querySchema };
