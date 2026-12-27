import type { StoredFile } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { Identity } from "@/lib/api-auth";
import { isPlatformRole } from "@/lib/roles";
import { canAccessPatientRecord } from "@/server/services/patient-access";
import { logAction } from "@/server/services/audit";
import { StorageError, driver, newKey, readUpload, type Accept } from "@/server/services/file-storage";

/**
 * Who may upload, see, delete and approve each kind of file — the owner's
 * answers, one purpose each:
 *
 *  PATIENT_FILE   #30 — «زر رفع الملفات في لوحة الطبيب (داخل ملف المريض)».
 *                 PDF/JPG/PNG, 10 MB. Seen by the doctor who uploaded it, the
 *                 patient, and the complex's sections that hold the patient;
 *                 deleted by the doctor who uploaded it only.
 *  PROFILE_PHOTO  #41/#54 — a person's photo or a section's logo. Required to
 *                 activate a provider; the admin approves it; then it shows in
 *                 the app.
 *  LOCATION_PHOTO #54 — «بحد أقصى 5 صور للموقع/العيادة», after approval.
 *  PRICE_LIST     #54 — «قائمة الأسعار», after approval.
 *  LETTERHEAD     #19/#29 — a doctor's or a complex's letterhead, uploaded and
 *                 managed by operations and the admin; printed on the sheet.
 *  BANNER         #47 — a banner's picture, uploaded by the admin from الإعلانات.
 */

export const PURPOSES = ["PATIENT_FILE", "PROFILE_PHOTO", "LOCATION_PHOTO", "PRICE_LIST", "LETTERHEAD", "BANNER"] as const;
export type Purpose = (typeof PURPOSES)[number];

/** Shown to anyone once approved — they are what the app displays. */
const PUBLIC_WHEN_APPROVED: readonly Purpose[] = ["PROFILE_PHOTO", "LOCATION_PHOTO", "PRICE_LIST", "LETTERHEAD", "BANNER"];
export const PROVIDER_MEDIA: readonly Purpose[] = ["PROFILE_PHOTO", "LOCATION_PHOTO", "PRICE_LIST"];
export const MAX_LOCATION_PHOTOS = 5;

/** How a log line names what was uploaded, approved or removed. */
export const MEDIA_LABELS: Partial<Record<Purpose, string>> = {
  PROFILE_PHOTO: "صورة البروفايل",
  LOCATION_PHOTO: "صورة الموقع",
  PRICE_LIST: "قائمة الأسعار",
  LETTERHEAD: "ترويسة",
};

const ACCEPT: Record<Purpose, Accept> = {
  PATIENT_FILE: "pdf+image",
  PROFILE_PHOTO: "image",
  LOCATION_PHOTO: "image",
  PRICE_LIST: "pdf+image",
  LETTERHEAD: "image",
  BANNER: "image",
};

/** The URL a page uses for a file. Our own route — never the bucket's. */
export const fileUrl = (id: string) => `/api/files/${id}`;

const live = { deletedAt: null } as const;

async function store(
  identity: Identity,
  file: unknown,
  purpose: Purpose,
  link: { patientId?: string; partnerId?: string; complexId?: string },
  status: "APPROVED" | "PENDING"
): Promise<StoredFile> {
  const up = await readUpload(file, ACCEPT[purpose]);
  const key = newKey(purpose, up.contentType);
  await driver().put(key, up.bytes, up.contentType);
  return prisma.storedFile.create({
    data: {
      storageKey: key,
      purpose,
      name: up.name,
      contentType: up.contentType,
      size: up.size,
      uploadedById: identity.userId,
      patientId: link.patientId ?? null,
      partnerId: link.partnerId ?? null,
      complexId: link.complexId ?? null,
      status,
    },
  });
}

/* --------------------------------- #30 ----------------------------------- */

export async function uploadPatientFile(identity: Identity, patientId: string, file: unknown) {
  // «زر رفع الملفات في لوحة الطبيب» — the doctor's; the platform may too.
  if (identity.role !== "DOCTOR" && identity.role !== "SUPER_ADMIN") {
    throw new StorageError(403, "رفع الملفات في ملف المريض من صلاحية الطبيب");
  }
  if (!(await canAccessPatientRecord(identity, patientId))) throw new StorageError(404, "المريض غير موجود");
  return store(identity, file, "PATIENT_FILE", { patientId }, "APPROVED");
}

/** The complex a staff member works in — through their partner row. */
async function complexOfUser(userId: string): Promise<string | null> {
  const p = await prisma.partner.findUnique({
    where: { userId },
    select: { complexId: true, ownedComplex: { select: { id: true, deletedAt: true } } },
  });
  return p?.complexId ?? (p?.ownedComplex && !p.ownedComplex.deletedAt ? p.ownedComplex.id : null);
}

/* ------------------------------- #41 / #54 ------------------------------- */

/**
 * A provider's photo, location photos or price list. Uploaded by the provider
 * it waits for the admin; uploaded by the admin for a provider it is approved.
 */
export async function uploadProviderMedia(identity: Identity, purpose: Purpose, file: unknown, forPartnerId?: string) {
  if (!PROVIDER_MEDIA.includes(purpose)) throw new StorageError(400, "نوع الملف غير صالح");
  const platform = isPlatformRole(identity.role);
  const partnerId = platform ? forPartnerId : identity.partnerId;
  if (!partnerId) throw new StorageError(403, "حسابك غير مرتبط بمزوّد خدمة");
  if (platform && !(await prisma.partner.findFirst({ where: { id: partnerId, deletedAt: null }, select: { id: true } }))) {
    throw new StorageError(404, "المزوّد غير موجود");
  }
  if (purpose === "LOCATION_PHOTO") {
    const count = await prisma.storedFile.count({
      where: { partnerId, purpose, ...live, status: { not: "REJECTED" } },
    });
    if (count >= MAX_LOCATION_PHOTOS) {
      throw new StorageError(409, `الحد الأقصى ${MAX_LOCATION_PHOTOS} صور للموقع — احذف صورة أولاً`);
    }
  }
  const status = platform ? "APPROVED" : "PENDING";
  const row = await store(identity, file, purpose, { partnerId }, status);
  if (status === "APPROVED") await afterApproval(row);
  return row;
}

/**
 * The admin's decision (#41, #54). Approving a photo or price list retires the
 * one it replaces; a profile photo becomes the provider's picture everywhere
 * the app shows one.
 */
export async function reviewFile(identity: Identity, id: string, approve: boolean, note?: string) {
  if (identity.role !== "SUPER_ADMIN") throw new StorageError(403, "الاعتماد من صلاحية الإدارة");
  const n = await prisma.storedFile.updateMany({
    where: { id, status: "PENDING", ...live },
    data: {
      status: approve ? "APPROVED" : "REJECTED",
      reviewNote: approve ? null : (note?.trim() || null),
      reviewedById: identity.userId,
      reviewedAt: new Date(),
    },
  });
  if (n.count === 0) throw new StorageError(409, "الملف ليس بانتظار الاعتماد");
  const row = await prisma.storedFile.findUniqueOrThrow({ where: { id } });
  if (approve) await afterApproval(row);
  const partner = row.partnerId
    ? await prisma.partner.findUnique({ where: { id: row.partnerId }, select: { name: true } })
    : null;
  await logAction({
    userId: identity.userId,
    action: `${approve ? "اعتماد" : "رفض"} ${MEDIA_LABELS[row.purpose as Purpose] ?? "ملف"}`,
    entityType: "file",
    entityId: id,
    subject: partner?.name,
    details: row.reviewNote ? { reason: row.reviewNote } : undefined,
  });
  return row;
}

async function afterApproval(row: StoredFile) {
  if (!row.partnerId || (row.purpose !== "PROFILE_PHOTO" && row.purpose !== "PRICE_LIST")) return;
  // One live photo and one live price list: the approved one replaces the last.
  await prisma.storedFile.updateMany({
    where: { partnerId: row.partnerId, purpose: row.purpose, status: "APPROVED", id: { not: row.id }, ...live },
    data: { deletedAt: new Date() },
  });
  if (row.purpose === "PROFILE_PHOTO") {
    const partner = await prisma.partner.findUnique({ where: { id: row.partnerId }, select: { userId: true } });
    if (partner) await prisma.user.update({ where: { id: partner.userId }, data: { image: fileUrl(row.id) } });
  }
}

/** #41 — «حقل إجباري لإتمام التسجيل»: does this provider have an approved photo? */
export async function hasApprovedPhoto(partnerId: string) {
  return (
    (await prisma.storedFile.count({
      where: { partnerId, purpose: "PROFILE_PHOTO", status: "APPROVED", ...live },
    })) > 0
  );
}

/* ------------------------------- #19 / #29 ------------------------------- */

/** A doctor's or a complex's letterhead — operations and the admin manage it. */
export async function uploadLetterhead(identity: Identity, target: { partnerId?: string; complexId?: string }, file: unknown) {
  if (!isPlatformRole(identity.role)) throw new StorageError(403, "الترويسات تُدار من العمليات والإدارة");
  if (Boolean(target.partnerId) === Boolean(target.complexId)) throw new StorageError(400, "اختر طبيباً أو مجمعاً");
  const exists = target.partnerId
    ? await prisma.partner.findFirst({ where: { id: target.partnerId, deletedAt: null }, select: { name: true } })
    : await prisma.medicalComplex.findFirst({ where: { id: target.complexId, deletedAt: null }, select: { name: true } });
  if (!exists) throw new StorageError(404, "الجهة غير موجودة");
  const row = await store(identity, file, "LETTERHEAD", target, "APPROVED");
  // One letterhead per doctor or complex: the new one replaces the old.
  await prisma.storedFile.updateMany({
    where: {
      purpose: "LETTERHEAD",
      id: { not: row.id },
      ...live,
      ...(target.partnerId ? { partnerId: target.partnerId } : { complexId: target.complexId }),
    },
    data: { deletedAt: new Date() },
  });
  await logAction({
    userId: identity.userId,
    action: "رفع ترويسة",
    entityType: "letterhead",
    entityId: row.id,
    subject: exists.name,
  });
  return row;
}

/** The letterhead a doctor's sheet prints: their own, else their complex's. */
export async function letterheadFor(doctorPartnerId: string | null | undefined, complexId: string | null | undefined) {
  const own = doctorPartnerId
    ? await prisma.storedFile.findFirst({
        where: { purpose: "LETTERHEAD", partnerId: doctorPartnerId, ...live },
        orderBy: { createdAt: "desc" },
        select: { id: true },
      })
    : null;
  if (own) return fileUrl(own.id);
  const shared = complexId
    ? await prisma.storedFile.findFirst({
        where: { purpose: "LETTERHEAD", complexId, ...live },
        orderBy: { createdAt: "desc" },
        select: { id: true },
      })
    : null;
  return shared ? fileUrl(shared.id) : null;
}

/* ---------------------------------- #47 ---------------------------------- */

/** A banner's picture. It belongs to no one but the platform. */
export async function uploadBannerImage(identity: Identity, file: unknown) {
  if (identity.role !== "SUPER_ADMIN") throw new StorageError(403, "الإعلانات من صلاحية الإدارة");
  return store(identity, file, "BANNER", {}, "APPROVED");
}

/* --------------------------------- reads ---------------------------------- */

/**
 * May this caller open this file? `null` is a visitor. Anything refused reads
 * as not found, so file ids cannot be probed.
 */
export async function canView(identity: Identity | null, file: StoredFile): Promise<boolean> {
  if (file.deletedAt) return false;
  if (PUBLIC_WHEN_APPROVED.includes(file.purpose as Purpose)) {
    if (file.status === "APPROVED") return true;
    if (!identity) return false;
    return isPlatformRole(identity.role) || (Boolean(identity.partnerId) && identity.partnerId === file.partnerId);
  }
  // PATIENT_FILE
  if (!identity || !file.patientId) return false;
  if (isPlatformRole(identity.role)) return true;
  if (identity.userId === file.uploadedById) return true;
  if (identity.role === "PATIENT") return identity.userId === file.patientId;
  // A driver carries the patient and never sees their file, in a complex or not.
  if (identity.role === "DRIVER") return false;
  // «أقسام المجمع المرتبطة بالطلب»: a member of the uploader's complex who
  // holds this patient.
  const [mine, theirs] = await Promise.all([complexOfUser(identity.userId), complexOfUser(file.uploadedById)]);
  if (!mine || mine !== theirs) return false;
  return canAccessPatientRecord(identity, file.patientId);
}

/** «يستطيع الطبيب حذف الملف الذي رفعه هو فقط» — and providers their own media. */
export async function deleteFile(identity: Identity, id: string) {
  const file = await prisma.storedFile.findFirst({ where: { id, ...live } });
  if (!file || !(await canView(identity, file))) throw new StorageError(404, "الملف غير موجود");
  const allowed =
    file.purpose === "PATIENT_FILE"
      ? identity.userId === file.uploadedById
      : file.purpose === "LETTERHEAD" || file.purpose === "BANNER"
        ? isPlatformRole(identity.role)
        : isPlatformRole(identity.role) || identity.partnerId === file.partnerId;
  if (!allowed) throw new StorageError(403, "لا يمكنك حذف هذا الملف");
  const n = await prisma.storedFile.updateMany({ where: { id, ...live }, data: { deletedAt: new Date() } });
  if (n.count === 0) throw new StorageError(404, "الملف غير موجود");
  // The provider's picture everywhere pointed at this file; left there, every
  // card in the app showed a broken image.
  if (file.purpose === "PROFILE_PHOTO") {
    await prisma.user.updateMany({ where: { image: fileUrl(id) }, data: { image: null } });
  }
  if (isPlatformRole(identity.role)) {
    const target = file.partnerId
      ? await prisma.partner.findUnique({ where: { id: file.partnerId }, select: { name: true } })
      : file.complexId
        ? await prisma.medicalComplex.findUnique({ where: { id: file.complexId }, select: { name: true } })
        : null;
    await logAction({
      userId: identity.userId,
      action: `حذف ${MEDIA_LABELS[file.purpose as Purpose] ?? "ملف"}`,
      entityType: file.purpose === "LETTERHEAD" ? "letterhead" : "file",
      entityId: id,
      subject: target?.name,
    });
  }
  // The bytes go too; the row stays as the record that the file existed.
  await driver().remove(file.storageKey).catch(() => undefined);
}

/** Files of a patient's record this caller may see (#30). */
export async function patientFiles(identity: Identity, patientId: string) {
  const rows = await prisma.storedFile.findMany({
    where: { patientId, purpose: "PATIENT_FILE", ...live },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  const visible = [];
  for (const r of rows) if (await canView(identity, r)) visible.push(r);
  const uploaders = await prisma.user.findMany({
    where: { id: { in: [...new Set(visible.map((r) => r.uploadedById))] } },
    select: { id: true, name: true },
  });
  const nameOf = new Map(uploaders.map((u) => [u.id, u.name]));
  return visible.map((r) => ({
    id: r.id,
    name: r.name,
    contentType: r.contentType,
    size: r.size,
    url: fileUrl(r.id),
    uploadedBy: nameOf.get(r.uploadedById) ?? null,
    createdAt: r.createdAt,
    canDelete: identity.userId === r.uploadedById,
  }));
}

/** A provider's approved media, for the patient app (#54). */
export async function providerMedia(partnerId: string) {
  const rows = await prisma.storedFile.findMany({
    where: { partnerId, purpose: { in: ["LOCATION_PHOTO", "PRICE_LIST"] }, status: "APPROVED", ...live },
    orderBy: { createdAt: "asc" },
    select: { id: true, purpose: true, contentType: true, name: true },
  });
  return {
    photos: rows.filter((r) => r.purpose === "LOCATION_PHOTO").map((r) => fileUrl(r.id)),
    priceList: rows.find((r) => r.purpose === "PRICE_LIST")
      ? (() => {
          const p = rows.find((r) => r.purpose === "PRICE_LIST")!;
          return { url: fileUrl(p.id), isPdf: p.contentType === "application/pdf" };
        })()
      : null,
  };
}
