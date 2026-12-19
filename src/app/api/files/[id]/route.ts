import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { withAuth, withMaybeAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { SIGNED_URL_SECONDS, driver, storageReady } from "@/server/services/file-storage";
import { canView, deleteFile } from "@/server/services/stored-files";
import { storageResponse } from "../../_lib/storage-response";

type Ctx = { params: Promise<{ id: string }> };

/**
 * GET /api/files/[id] — the bytes of one stored file, for whoever may see it
 * (rules in stored-files.ts). Streamed through this route rather than
 * redirected to the bucket, so the bucket's address and its signed links never
 * reach a page, and an <img> or next/image can use this URL directly.
 * Anything refused is «not found», so ids cannot be probed.
 */
export const GET = withMaybeAuth<Ctx>(async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const file = await prisma.storedFile.findUnique({ where: { id } });
  if (!file || !(await canView(identity, file))) {
    return fail(ErrorCode.NOT_FOUND, 404, "الملف غير موجود", { requestId });
  }
  if (!storageReady()) return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 503, "التخزين غير مفعّل بعد", { requestId });

  const link = await driver().signedUrl(file.storageKey, SIGNED_URL_SECONDS);
  const upstream = await fetch(link);
  if (!upstream.ok || !upstream.body) return fail(ErrorCode.NOT_FOUND, 404, "الملف غير موجود", { requestId });

  const isPublic = file.status === "APPROVED" && file.purpose !== "PATIENT_FILE";
  return new NextResponse(upstream.body, {
    headers: {
      "content-type": file.contentType,
      "content-length": String(file.size),
      // A patient's file is never cached by anyone in between.
      "cache-control": isPublic ? "public, max-age=3600" : "private, no-store",
      "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      "x-content-type-options": "nosniff",
    },
  });
});

// DELETE /api/files/[id] — #30: the doctor deletes only a file they uploaded.
export const DELETE = withAuth<Ctx>({}, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  return storageResponse(requestId, async () => {
    await deleteFile(identity, id);
    return ok({ id, deleted: true }, { requestId });
  });
});
