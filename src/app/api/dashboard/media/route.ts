import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { StorageError, storageReady } from "@/server/services/file-storage";
import { MAX_LOCATION_PHOTOS, PURPOSES, fileUrl, uploadProviderMedia, type Purpose } from "@/server/services/stored-files";
import { formFile, storageResponse } from "../../_lib/storage-response";

const PROVIDER_ROLES = ["DOCTOR", "LAB", "PHARMACY", "RADIOLOGY", "NURSE", "DRIVER"] as const;

// GET — my photo, location photos and price list, with each one's review (#41, #54).
export const GET = withAuth({ roles: [...PROVIDER_ROLES] }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const rows = identity.partnerId
    ? await prisma.storedFile.findMany({
        where: {
          partnerId: identity.partnerId,
          purpose: { in: ["PROFILE_PHOTO", "LOCATION_PHOTO", "PRICE_LIST"] },
          deletedAt: null,
        },
        orderBy: { createdAt: "desc" },
        select: { id: true, purpose: true, name: true, contentType: true, status: true, reviewNote: true, createdAt: true },
      })
    : [];
  return ok(
    {
      files: rows.map((r) => ({ ...r, url: fileUrl(r.id) })),
      maxLocationPhotos: MAX_LOCATION_PHOTOS,
      storageReady: storageReady(),
    },
    { requestId }
  );
});

// POST — upload one; it waits for the admin's approval before the app shows it.
export const POST = withAuth({ roles: [...PROVIDER_ROLES] }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  return storageResponse(requestId, async () => {
    const { file, form } = await formFile(req);
    const purpose = String(form.get("purpose") ?? "") as Purpose;
    if (!PURPOSES.includes(purpose)) throw new StorageError(400, "نوع الملف غير صالح");
    const row = await uploadProviderMedia(identity, purpose, file);
    return ok({ id: row.id, status: row.status }, { status: 201, requestId });
  });
});
