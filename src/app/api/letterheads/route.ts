import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { storageReady } from "@/server/services/file-storage";
import { fileUrl, uploadLetterhead } from "@/server/services/stored-files";
import { formFile, storageResponse } from "../_lib/storage-response";

// GET /api/letterheads — every doctor's and complex's letterhead (#19, #29),
// with whose it is: the screen looked the name up in a list of the first
// hundred partners and showed «طبيب: —» for the rest.
export const GET = withAuth({ roles: ROLES.OPERATIONS }, async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const rows = await prisma.storedFile.findMany({
    where: { purpose: "LETTERHEAD", deletedAt: null },
    orderBy: { createdAt: "desc" },
    select: { id: true, partnerId: true, complexId: true, name: true, createdAt: true },
  });
  const ids = (key: "partnerId" | "complexId") => rows.map((r) => r[key]).filter((x): x is string => Boolean(x));
  const [partners, complexes] = await Promise.all([
    prisma.partner.findMany({ where: { id: { in: ids("partnerId") } }, select: { id: true, name: true } }),
    prisma.medicalComplex.findMany({ where: { id: { in: ids("complexId") } }, select: { id: true, name: true } }),
  ]);
  const nameOf = new Map([...partners, ...complexes].map((x) => [x.id, x.name]));
  return ok(
    {
      letterheads: rows.map((r) => ({
        ...r,
        url: fileUrl(r.id),
        ownerName: nameOf.get(r.partnerId ?? r.complexId ?? "") ?? null,
      })),
      storageReady: storageReady(),
    },
    { requestId }
  );
});

// POST — upload one for a doctor (`partnerId`) or a complex (`complexId`); it
// replaces theirs and prints on their sheets from then on. DELETE /api/files/[id]
// removes one, and their sheets go back to the text heading.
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
