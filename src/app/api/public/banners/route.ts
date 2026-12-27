import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { withPublic } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { parseQuery } from "@/lib/validation";

const querySchema = z.object({ placement: z.enum(["HOME", "HOMECARE"]) }).strict();

// GET /api/public/banners?placement=HOMECARE — the live banners for one place.
//
// The رعاية منزلية page's banner (owner's answer #47) is the admin's to set
// from الإعلانات; this is how the page finds it. Public, like the storefront:
// the page is browsable signed-out.
export const GET = withPublic(async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { placement } = parseQuery(req.nextUrl.searchParams, querySchema);
  const now = new Date();
  const data = await prisma.banner.findMany({
    where: {
      isActive: true,
      placement,
      AND: [
        { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
        { OR: [{ endsAt: null }, { endsAt: { gte: now } }] },
      ],
    },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }],
    take: 5,
    select: { id: true, title: true, subtitle: true, imageUrl: true, href: true },
  });
  return ok(data, { requestId });
});

export { querySchema as bannersQuerySchema };
