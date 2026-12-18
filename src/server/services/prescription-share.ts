import { prisma } from "@/lib/prisma";
import { isPlatformRole } from "@/lib/roles";
import type { Identity } from "@/lib/api-auth";
import { documentShareParams, documentShareUrl, verifyDocumentShare } from "@/lib/document-verify";
import { PRESCRIPTION_KIND_TITLES, type PrescriptionKind } from "@/server/services/prescription-docs";

/**
 * #29 — «مشاركة الرابط/الملف عبر واتساب».
 *
 * The doctor who wrote a document, or the platform, mints a link that opens it
 * without signing in, and WhatsApp opens addressed to the patient. A draft is
 * nobody's document yet and a cancelled one must not travel, so neither is
 * shared — and a link already sent stops opening if the document is cancelled
 * later (the shared page re-reads the live row).
 */

export class ShareError extends Error {
  constructor(
    readonly status: 403 | 404 | 409,
    message: string
  ) {
    super(message);
    this.name = "ShareError";
  }
}

export const SHARED_PATH = (id: string) => `/shared/prescriptions/${id}`;

export async function shareLinkFor(identity: Identity, id: string, requestOrigin?: string) {
  const row = await prisma.prescription.findFirst({
    where: { id, deletedAt: null },
    select: { id: true, kind: true, status: true, createdAt: true, doctorId: true, patientId: true },
  });
  if (!row) throw new ShareError(404, "الوثيقة غير موجودة");
  const mine = identity.role === "DOCTOR" && identity.doctorProfileId === row.doctorId;
  if (!mine && !isPlatformRole(identity.role)) throw new ShareError(404, "الوثيقة غير موجودة");
  if (row.status === "draft") throw new ShareError(409, "أرسل الوثيقة أولاً — المسودة لا تُشارَك");
  if (row.status === "cancelled") throw new ShareError(409, "الوثيقة ملغاة — لا تُشارَك");

  const url = documentShareUrl(SHARED_PATH(row.id), documentShareParams(row), requestOrigin);
  const patient = await prisma.user.findUnique({ where: { id: row.patientId }, select: { name: true, phone: true } });
  const title = PRESCRIPTION_KIND_TITLES[row.kind as PrescriptionKind] ?? "وثيقة طبية";
  const text = `${title}${patient?.name ? ` — ${patient.name}` : ""}\n${url}`;
  // Addressed to the patient when their number is known; otherwise WhatsApp
  // asks whom to send it to.
  const phone = (patient?.phone ?? "").replace(/\D/g, "");
  const whatsappUrl = `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
  return { url, whatsappUrl };
}

/** The shared page's gate: the right document, a live link, a live document. */
export async function sharedPrescriptionId(id: string, e: string | undefined, c: string | undefined) {
  const row = await prisma.prescription.findFirst({
    where: { id, deletedAt: null },
    select: { id: true, createdAt: true, status: true },
  });
  if (!row || row.status === "draft" || row.status === "cancelled") return null;
  return verifyDocumentShare(row, e, c) ? row.id : null;
}
