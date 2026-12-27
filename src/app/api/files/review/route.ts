import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { parseQuery } from "@/lib/validation";
import { storageReady } from "@/server/services/file-storage";
import { PROVIDER_MEDIA, fileUrl } from "@/server/services/stored-files";

const LIMIT = 200;
const querySchema = z.object({ status: z.enum(["PENDING", "APPROVED", "REJECTED"]).default("PENDING") });

// GET /api/files/review?status= — what providers uploaded (#41, #54): waiting
// for the admin by default, and what was approved or refused, so a decision can
// be seen again and an approved picture taken down.
export const GET = withAuth({ roles: ROLES.ADMIN }, async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { status } = parseQuery(req.nextUrl.searchParams, querySchema);
  const where = { status, purpose: { in: [...PROVIDER_MEDIA] }, deletedAt: null };
  const [rows, total] = await Promise.all([
    prisma.storedFile.findMany({
      where,
      // Oldest first while waiting; newest first once decided.
      orderBy: { createdAt: status === "PENDING" ? "asc" : "desc" },
      take: LIMIT,
      select: { id: true, purpose: true, name: true, contentType: true, partnerId: true, reviewNote: true, createdAt: true },
    }),
    prisma.storedFile.count({ where }),
  ]);
  const partners = await prisma.partner.findMany({
    where: { id: { in: [...new Set(rows.map((r) => r.partnerId).filter((x): x is string => Boolean(x)))] } },
    select: { id: true, name: true, type: true },
  });
  const byId = new Map(partners.map((p) => [p.id, p]));
  return ok(
    {
      files: rows.map((r) => ({ ...r, url: fileUrl(r.id), partner: r.partnerId ? (byId.get(r.partnerId) ?? null) : null })),
      total,
      storageReady: storageReady(),
    },
    { requestId }
  );
});

export { querySchema };
