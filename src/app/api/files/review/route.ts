import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { storageReady } from "@/server/services/file-storage";
import { fileUrl } from "@/server/services/stored-files";

// GET /api/files/review — what providers uploaded and the admin has yet to
// approve (#41, #54).
export const GET = withAuth({ roles: ROLES.ADMIN }, async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const rows = await prisma.storedFile.findMany({
    where: { status: "PENDING", deletedAt: null },
    orderBy: { createdAt: "asc" },
    take: 200,
    select: { id: true, purpose: true, name: true, contentType: true, partnerId: true, createdAt: true },
  });
  const partners = await prisma.partner.findMany({
    where: { id: { in: [...new Set(rows.map((r) => r.partnerId).filter((x): x is string => Boolean(x)))] } },
    select: { id: true, name: true, type: true },
  });
  const byId = new Map(partners.map((p) => [p.id, p]));
  return ok(
    {
      files: rows.map((r) => ({ ...r, url: fileUrl(r.id), partner: r.partnerId ? (byId.get(r.partnerId) ?? null) : null })),
      storageReady: storageReady(),
    },
    { requestId }
  );
});
