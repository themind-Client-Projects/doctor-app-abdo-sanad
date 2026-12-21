import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { storageReady } from "@/server/services/file-storage";
import { hasApprovedPhoto } from "@/server/services/stored-files";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { nonEmpty, parseBody } from "@/lib/validation";

type Ctx = { params: Promise<{ id: string }> };

const partnerStatus = z.enum(["ACTIVE", "SUSPENDED", "PENDING", "PAUSED"], {
  message: "حالة غير صالحة",
});

// `rating`, `totalTasks` and `userId` are derived/immutable here and are
// deliberately absent — `.strict()` makes an attempt to set them a 400.
const updatePartnerSchema = z
  .object({
    name: nonEmpty.optional(),
    phone: nonEmpty.optional(),
    email: nonEmpty.optional(),
    governorateId: nonEmpty.optional(),
    address: nonEmpty.optional(),
    status: partnerStatus.optional(),
    /** Replaces the whole membership set — the admin dropdown sends all of it. */
    channels: z.array(z.enum(["DIRECT", "SANAD", "COMPLEX"])).min(1).optional(),
    complexId: nonEmpty.optional(),
    // A DOCTOR's own facts — the same fields, with the same limits, that
    // onboarding takes. They could be set once and never corrected.
    specialtyId: nonEmpty.optional(),
    experience: z.number().int().min(0).max(70).optional(),
    gender: z.enum(["MALE", "FEMALE"], { message: "الجنس غير صالح" }).optional(),
  })
  .strict();

// GET /api/partners/[id] — dispatch (OPERATIONS) reads partner detail.
export const GET = withAuth<Ctx>({ roles: ROLES.OPERATIONS }, async (req, { params }) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const partner = await prisma.partner.findUnique({
    where: { id },
    include: {
      user: { select: { name: true, email: true, phone: true, image: true } },
      governorate: true,
      complex: true,
      contract: { include: { commissionRules: true } },
      serviceConfigs: true,
      wallet: true,
      debts: true,
      invoices: true,
    },
  });
  if (!partner) return fail(ErrorCode.NOT_FOUND, 404, "الشريك غير موجود", { requestId });
  return ok(partner, { requestId });
});

// PATCH /api/partners/[id]
// The body used to be spread into prisma.partner.update — `rating`, `totalTasks`
// and `userId` were all client-writable. Allow-list only the editable profile
// fields; rating/totalTasks are derived and must not be set over the wire.
export const PATCH = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, updatePartnerSchema);

  // #41 — «صورة مقدم الخدمة عند التسجيل: حقل إجباري لإتمام التسجيل … تُعتمد من
  // قِبل الأدمن عند تفعيل الحساب». Activating a provider needs an approved
  // photo. Only once storage is on: without it no photo can exist, and the
  // rule would freeze every activation.
  if (input.status === "ACTIVE" && storageReady()) {
    const current = await prisma.partner.findUnique({ where: { id }, select: { status: true } });
    if (current && current.status !== "ACTIVE" && !(await hasApprovedPhoto(id))) {
      return fail(
        ErrorCode.BUSINESS_RULE_VIOLATION,
        422,
        "لا يُفعَّل الحساب قبل اعتماد صورة مقدم الخدمة — اعتمدها من «اعتماد الصور» أو ارفعها له",
        { requestId }
      );
    }
  }

  const doctorFields =
    input.specialtyId !== undefined || input.experience !== undefined || input.gender !== undefined;
  if (doctorFields) {
    const target = await prisma.partner.findUnique({ where: { id }, select: { type: true } });
    if (target && target.type !== "DOCTOR") {
      return fail(
        ErrorCode.BUSINESS_RULE_VIOLATION,
        422,
        "الاختصاص والخبرة والجنس للأطباء فقط",
        { requestId }
      );
    }
    if (input.specialtyId) {
      const specialty = await prisma.specialty.findUnique({
        where: { id: input.specialtyId },
        select: { id: true },
      });
      if (!specialty) {
        return fail(ErrorCode.INVALID_REFERENCE, 422, "الاختصاص غير موجود", { requestId });
      }
    }
  }

  const partner = await prisma.$transaction(async (tx) => {
    const updated = await tx.partner.update({
      where: { id },
      data: {
        name: input.name,
        phone: input.phone,
        email: input.email,
        governorateId: input.governorateId,
        address: input.address,
        status: input.status,
        complexId: input.complexId,
      },
      select: { userId: true, type: true },
    });

    // The name and governorate are stored on the account too, and several
    // screens read them from there — so an edit here left the patient app
    // showing the old ones. The PHONE is deliberately not copied: on `User` it
    // is the login, and changing a contact number must not lock anyone out.
    if (input.name !== undefined || input.governorateId !== undefined) {
      await tx.user.update({
        where: { id: updated.userId },
        data: { name: input.name, governorateId: input.governorateId },
      });
    }

    if (doctorFields) {
      await tx.doctorProfile.updateMany({
        where: { userId: updated.userId },
        data: {
          specialtyId: input.specialtyId,
          experience: input.experience,
          gender: input.gender,
        },
      });
    }

    // A doctor's complex is stored TWICE — on `Partner` and on `DoctorProfile`
    // — and only the first was written here. Onboarding sets both, so the two
    // agreed until the first edit, at which point the doctor's profile kept
    // pointing at the old complex while the partner row moved. Anything reading
    // the profile (schedules, the doctor's own dashboard) would then disagree
    // with dispatch about which complex the doctor belongs to.
    if (input.complexId !== undefined && updated.type === "DOCTOR") {
      await tx.doctorProfile.updateMany({
        where: { userId: updated.userId },
        data: { complexId: input.complexId },
      });
    }

    if (input.channels) {
      // Replace the set rather than diffing it: `deleteMany` + `createMany`
      // inside the transaction is atomic, and dropping a channel must also drop
      // its per-channel status rather than leave an orphan row behind.
      // COMPLEX is never dropped here. The partner form asks only «داخل سند /
      // خارجه / الاثنان», so it cannot say anything about COMPLEX — and every
      // save was silently taking complex members off their complex's page.
      await tx.partnerChannel.deleteMany({
        where: { partnerId: id, channel: { notIn: [...input.channels, "COMPLEX"] } },
      });
      await tx.partnerChannel.createMany({
        data: input.channels.map((channel) => ({ partnerId: id, channel })),
        skipDuplicates: true,
      });
    }

    return tx.partner.findUniqueOrThrow({
      where: { id },
      include: { channels: { select: { channel: true, status: true } } },
    });
  });

  return ok(partner, { requestId });
});

/**
 * DELETE /api/partners/[id] — retire a partner.
 *
 * A soft delete, because a hard one destroys history. `Order.assignedNurseId`
 * and its five siblings are optional FKs, so Prisma's default action on delete
 * is SET NULL: removing a nurse would silently blank out who performed every
 * visit they ever made, and the settlement rows would point at a party that no
 * longer exists. `Partner.deletedAt` is in the schema for exactly this, and the
 * list endpoint filters on it, so a retired partner disappears from every
 * picker while every order still names who served it.
 */
export const DELETE = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;

  const partner = await prisma.partner.findUnique({
    where: { id },
    select: {
      id: true,
      name: true,
      userId: true,
      deletedAt: true,
      wallet: { select: { balance: true, pendingAmount: true } },
    },
  });
  if (!partner || partner.deletedAt) {
    return fail(ErrorCode.NOT_FOUND, 404, "الشريك غير موجود", { requestId });
  }

  // Retiring a partner who is still owed money would strand the balance: there
  // is no screen that lists retired partners to pay them from.
  const owed = Number(partner.wallet?.balance ?? 0) + Number(partner.wallet?.pendingAmount ?? 0);
  if (owed > 0) {
    return fail(
      ErrorCode.BUSINESS_RULE_VIOLATION,
      422,
      "لا يمكن إيقاف شريك له رصيد أو مستحقات — سوِّ الحساب أولاً",
      { requestId }
    );
  }

  await prisma.$transaction([
    prisma.partner.update({
      where: { id },
      data: { deletedAt: new Date(), status: "SUSPENDED" },
    }),
    // Retiring the partner without disabling the login leaves a working
    // account for a provider the platform no longer works with.
    prisma.user.update({ where: { id: partner.userId }, data: { isActive: false } }),
    prisma.activityLog.create({
      data: {
        userId: identity.userId,
        action: `إيقاف الشريك: ${partner.name}`,
        entityType: "partner",
        entityId: id,
      },
    }),
  ]);

  return ok({ message: "تم إيقاف الشريك" }, { requestId });
});
