import { withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { patientFiles, uploadPatientFile } from "@/server/services/stored-files";
import { storageReady } from "@/server/services/file-storage";
import { formFile, storageResponse } from "../../../_lib/storage-response";

type Ctx = { params: Promise<{ id: string }> };

// GET — the files in this patient's record that the caller may see (#30).
export const GET = withAuth<Ctx>({}, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  return ok({ files: await patientFiles(identity, id), storageReady: storageReady() }, { requestId });
});

// POST — the doctor uploads a PDF or image into the patient's record (#30).
export const POST = withAuth<Ctx>({ roles: ["DOCTOR", "SUPER_ADMIN"] }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  return storageResponse(requestId, async () => {
    const { file } = await formFile(req);
    const row = await uploadPatientFile(identity, id, file);
    return ok({ id: row.id, name: row.name }, { status: 201, requestId });
  });
});
