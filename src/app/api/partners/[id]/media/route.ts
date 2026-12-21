import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { logAction } from "@/server/services/audit";
import { StorageError, storageReady } from "@/server/services/file-storage";
import {
  MAX_LOCATION_PHOTOS,
  MEDIA_LABELS,
  PROVIDER_MEDIA,
  fileUrl,
  uploadProviderMedia,
  type Purpose,
} from "@/server/services/stored-files";
import { formFile, storageResponse } from "../../../_lib/storage-response";

type Ctx = { params: Promise<{ id: string }> };

/**
 * A provider's photo, location photos and price list, handled by the owner for
 * them (#41, #54).
 *
 * Activation requires an approved photo, and a provider awaiting activation has
 * no login to upload one with — so the owner must be able to. What the owner
 * uploads is approved as it arrives; `DELETE /api/files/[id]` removes it.
 */
export const GET = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const rows = await prisma.storedFile.findMany({
    where: { partnerId: id, purpose: { in: [...PROVIDER_MEDIA] }, deletedAt: null },
    orderBy: { createdAt: "desc" },
    select: { id: true, purpose: true, name: true, contentType: true, status: true, reviewNote: true, createdAt: true },
  });
  return ok(
    {
      files: rows.map((r) => ({ ...r, url: fileUrl(r.id) })),
      maxLocationPhotos: MAX_LOCATION_PHOTOS,
      storageReady: storageReady(),
    },
    { requestId }
  );
});

export const POST = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  return storageResponse(requestId, async () => {
    const { file, form } = await formFile(req);
    const purpose = String(form.get("purpose") ?? "") as Purpose;
    if (!PROVIDER_MEDIA.includes(purpose)) throw new StorageError(400, "نوع الملف غير صالح");
    const row = await uploadProviderMedia(identity, purpose, file, id);
    const partner = await prisma.partner.findUnique({ where: { id }, select: { name: true } });
    await logAction({
      userId: identity.userId,
      action: `رفع ${MEDIA_LABELS[purpose] ?? "ملف"} لشريك`,
      entityType: "file",
      entityId: row.id,
      subject: partner?.name,
    });
    return ok({ id: row.id, status: row.status }, { status: 201, requestId });
  });
});
