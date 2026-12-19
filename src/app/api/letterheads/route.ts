import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { storageReady } from "@/server/services/file-storage";
import { fileUrl, uploadLetterhead } from "@/server/services/stored-files";
import { formFile, storageResponse } from "../_lib/storage-response";

// GET /api/letterheads — every doctor's and complex's letterhead (#19, #29).
export const GET = withAuth({ roles: ROLES.OPERATIONS }, async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const rows = await prisma.storedFile.findMany({
    where: { purpose: "LETTERHEAD", deletedAt: null },
    orderBy: { createdAt: "desc" },
    select: { id: true, partnerId: true, complexId: true, name: true, createdAt: true },
  });
  return ok({ letterheads: rows.map((r) => ({ ...r, url: fileUrl(r.id) })), storageReady: storageReady() }, { requestId });
});

// POST — upload one for a doctor (`partnerId`) or a complex (`complexId`); it
// replaces theirs and prints on their sheets from then on.
export const POST = withAuth({ roles: ROLES.OPERATIONS }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  return storageResponse(requestId, async () => {
    const { file, form } = await formFile(req);
    const partnerId = String(form.get("partnerId") ?? "") || undefined;
    const complexId = String(form.get("complexId") ?? "") || undefined;
    const row = await uploadLetterhead(identity, { partnerId, complexId }, file);
    return ok({ id: row.id }, { status: 201, requestId });
  });
});
