import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { parseQuery, serviceTypeSchema } from "@/lib/validation";

type Ctx = { params: Promise<{ contractId: string }> };

const querySchema = z.object({ serviceType: serviceTypeSchema.optional() });

// Every version of a contract's percentages, newest first — «كم كانت نسبته
// الشهر الماضي» is what versioning exists to answer.
export const GET = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { contractId } = await params;
  const { serviceType } = parseQuery(req.nextUrl.searchParams, querySchema);
  const data = await prisma.commissionRule.findMany({
    where: { contractId, ...(serviceType ? { serviceType } : {}) },
    orderBy: [{ serviceType: "asc" }, { effectiveFrom: "desc" }],
  });
  return ok(data, { requestId });
});

export { querySchema };
