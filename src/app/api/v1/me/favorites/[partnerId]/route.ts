import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";

type Ctx = { params: Promise<{ partnerId: string }> };

// DELETE — unsave. Only my own row can be removed: the user id comes from the
// session, never from the request.
export const DELETE = withAuth<Ctx>({ roles: ["PATIENT"] }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { partnerId } = await params;
  await prisma.favorite.deleteMany({ where: { userId: identity.userId, partnerId } });
  return ok({ partnerId, saved: false }, { requestId });
});
