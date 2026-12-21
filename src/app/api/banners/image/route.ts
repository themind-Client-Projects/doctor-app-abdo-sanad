import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { fileUrl, uploadBannerImage } from "@/server/services/stored-files";
import { formFile, storageResponse } from "../../_lib/storage-response";

// POST /api/banners/image — upload a banner's picture (#47). Answers its link,
// which the form puts in «الصورة»; nothing is shown until the banner is saved.
export const POST = withAuth({ roles: ROLES.ADMIN }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  return storageResponse(requestId, async () => {
    const { file } = await formFile(req);
    const row = await uploadBannerImage(identity, file);
    return ok({ url: fileUrl(row.id) }, { status: 201, requestId });
  });
});
