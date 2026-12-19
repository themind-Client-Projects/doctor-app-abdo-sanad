import { withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { patientFiles } from "@/server/services/stored-files";

// GET /api/v1/me/files — the files my doctors put in my record (#30:
// «يراه الطبيب الرافع والمريض»).
export const GET = withAuth({ roles: ["PATIENT"] }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  return ok(await patientFiles(identity, identity.userId), { requestId });
});
