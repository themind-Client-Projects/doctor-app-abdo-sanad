import { z } from "zod";
import { prisma, TX_OPTIONS } from "@/lib/prisma";
import { storageReady } from "@/server/services/file-storage";
import { hasApprovedPhoto } from "@/server/services/stored-files";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { nonEmpty, parseBody } from "@/lib/validation";
import { labelOf, PARTNER_STATUS_LABELS } from "@/lib/labels";
import { changesOf, logAction } from "@/server/services/audit";
import { liveComplex, membershipFailure, setComplexMembership } from "@/server/services/complex-membership";
import {
  PHOTO_REQUIRED,
  accountClash,
  activatePartner,
  archiveBlockers,
  contactPhone,
} from "@/server/services/partner-admin";
import { endSessions } from "@/server/services/user-admin";

type Ctx = { params: Promise<{ id: string }> };

const partnerStatus = z.enum(["ACTIVE", "SUSPENDED", "PENDING", "PAUSED"], {
  message: "حالة غير صالحة",
});

// `rating`, `totalTasks` and `userId` are derived/immutable here and are
// deliberately absent — `.strict()` makes an attempt to set them a 400.
//
// `null` empties a field. Without it the form could only ever add: clearing an
// address or a complex answered «تم تحديث» and changed nothing.
const updatePartnerSchema = z
  .object({
    name: z.string().trim().min(2, { message: "الاسم مطلوب" }).max(120).optional(),
    phone: z.string().trim().min(6, { message: "رقم الهاتف مطلوب" }).max(32).optional(),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .email({ message: "بريد إلكتروني غير صالح" })
      .nullable()
      .optional(),
    governorateId: nonEmpty.nullable().optional(),
    address: z.string().trim().min(1).max(240).nullable().optional(),
    status: partnerStatus.optional(),
    /** Replaces the whole membership set — the admin dropdown sends all of it. */
    channels: z.array(z.enum(["DIRECT", "SANAD", "COMPLEX"])).min(1).optional(),
    complexId: nonEmpty.nullable().optional(),
    // A DOCTOR's own facts — the same fields, with the same limits, that
    // onboarding takes. They could be set once and never corrected.
    specialtyId: nonEmpty.nullable().optional(),
    experience: z.number().int().min(0).max(70).nullable().optional(),
    gender: z.enum(["MALE", "FEMALE"], { message: "الجنس غير صالح" }).nullable().optional(),
  })
  .strict();

// GET /api/partners/[id] — dispatch (OPERATIONS) reads partner detail.
//
// Never the money: the contract, its percentages and the wallet are refused to
// OPERATIONS on their own endpoints, and this one handed all three over.
export const GET = withAuth<Ctx>({ roles: ROLES.OPERATIONS }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const isOwner = identity.role === "SUPER_ADMIN";
  const partner = await prisma.partner.findUnique({
    where: { id },
    include: {
      user: { select: { id: true, name: true, email: true, phone: true, image: true, isActive: true } },
      governorate: { select: { id: true, name: true } },
      complex: { select: { id: true, name: true } },
      ownedComplex: { select: { id: true, name: true, deletedAt: true } },
      channels: { select: { channel: true, status: true } },
      serviceConfigs: true,
      ...(isOwner
        ? { contract: { include: { commissionRules: { where: { effectiveTo: null } } } }, wallet: true, debts: true, invoices: true }
        : {}),
    },
  });
  if (!partner) return fail(ErrorCode.NOT_FOUND, 404, "الشريك غير موجود", { requestId });
  return ok({ ...partner, ownedComplex: liveComplex(partner.ownedComplex) }, { requestId });
});

// PATCH /api/partners/[id]
// The body used to be spread into prisma.partner.update — `rating`, `totalTasks`
// and `userId` were all client-writable. Allow-list only the editable profile
// fields; rating/totalTasks are derived and must not be set over the wire.
export const PATCH = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, updatePartnerSchema);

  const current = await prisma.partner.findFirst({
    where: { id, deletedAt: null },
    select: {
      id: true,
      userId: true,
      type: true,
      status: true,
      name: true,
      phone: true,
      email: true,
      address: true,
      governorateId: true,
      governorate: { select: { name: true } },
      channels: { select: { channel: true } },
      user: {
        select: {
          email: true,
          doctorProfile: {
            select: { specialtyId: true, experience: true, gender: true, specialty: { select: { name: true } } },
          },
        },
      },
    },
  });
  if (!current) return fail(ErrorCode.NOT_FOUND, 404, "الشريك غير موجود", { requestId });

  // #41 — «صورة مقدم الخدمة عند التسجيل: حقل إجباري لإتمام التسجيل … تُعتمد من
  // قِبل الأدمن عند تفعيل الحساب». Activating a provider needs an approved
  // photo. Only once storage is on: without it no photo can exist, and the
  // rule would freeze every activation.
  const activating = input.status === "ACTIVE" && current.status !== "ACTIVE";
  if (activating && storageReady() && !(await hasApprovedPhoto(id))) {
    return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, PHOTO_REQUIRED, { requestId });
  }

  const doctorFields =
    input.specialtyId !== undefined || input.experience !== undefined || input.gender !== undefined;
  if (doctorFields && current.type !== "DOCTOR") {
    return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "الاختصاص والخبرة والجنس للأطباء فقط", { requestId });
  }
  const specialty = input.specialtyId
    ? await prisma.specialty.findUnique({ where: { id: input.specialtyId }, select: { name: true } })
    : null;
  if (input.specialtyId && !specialty) {
    return fail(ErrorCode.INVALID_REFERENCE, 422, "الاختصاص غير موجود", { requestId });
  }
  const governorate = input.governorateId
    ? await prisma.governorate.findUnique({ where: { id: input.governorateId }, select: { name: true } })
    : null;
  if (input.governorateId && !governorate) {
    return fail(ErrorCode.INVALID_REFERENCE, 422, "المحافظة غير موجودة", { requestId });
  }

  // Staff sign in by email. A provider onboarded without one had no way in, and
  // adding it here only reached the contact card. An account that already has
  // one keeps it: changing a contact address must not change someone's login.
  const loginEmail = input.email && !current.user.email ? input.email : null;
  if (loginEmail) {
    const clash = await accountClash({ email: loginEmail, exceptUserId: current.userId });
    if (clash) return fail(ErrorCode.DUPLICATE_RESOURCE, 409, clash, { requestId });
  }

  const phone = input.phone === undefined ? undefined : contactPhone(input.phone);

  try {
    const partner = await prisma.$transaction(async (tx) => {
      // Refuses before anything else is written.
      const moved = input.complexId === undefined ? null : await setComplexMembership(tx, id, input.complexId);

      await tx.partner.update({
        where: { id },
        data: {
          name: input.name,
          phone,
          email: input.email,
          governorateId: input.governorateId,
          address: input.address,
          status: input.status,
        },
      });

      // The name and governorate are stored on the account too, and several
      // screens read them from there — so an edit here left the patient app
      // showing the old ones. The PHONE is deliberately not copied: on `User` it
      // is the login, and changing a contact number must not lock anyone out.
      if (input.name !== undefined || input.governorateId !== undefined || loginEmail) {
        await tx.user.update({
          where: { id: current.userId },
          data: {
            name: input.name,
            governorateId: input.governorateId,
            ...(loginEmail ? { email: loginEmail } : {}),
          },
        });
      }

      if (activating) await activatePartner(tx, current);

      if (doctorFields) {
        await tx.doctorProfile.updateMany({
          where: { userId: current.userId },
          data: { specialtyId: input.specialtyId, experience: input.experience, gender: input.gender },
        });
      }

      if (input.channels) {
        // COMPLEX follows the complex, never this list: the partner form asks
        // only «داخل سند / خارجه / الاثنان», so it cannot speak about it.
        const wanted = input.channels.filter((c) => c !== "COMPLEX");
        await tx.partnerChannel.deleteMany({
          where: { partnerId: id, channel: { notIn: [...wanted, "COMPLEX"] } },
        });
        await tx.partnerChannel.createMany({
          data: wanted.map((channel) => ({ partnerId: id, channel })),
          skipDuplicates: true,
        });
      }

      const profile = current.user.doctorProfile;
      const statusLabel = (s: string) => labelOf(PARTNER_STATUS_LABELS, s);
      const changes = {
        ...changesOf(
          {
            name: current.name,
            phone: current.phone,
            email: current.email,
            address: current.address,
            governorate: current.governorate?.name ?? null,
            status: statusLabel(current.status),
            specialty: profile?.specialty?.name ?? null,
            experience: profile?.experience ?? null,
            gender: profile?.gender ?? null,
          },
          {
            name: input.name,
            phone,
            email: input.email,
            address: input.address,
            governorate: input.governorateId === undefined ? undefined : (governorate?.name ?? null),
            status: input.status && statusLabel(input.status),
            specialty: input.specialtyId === undefined ? undefined : (specialty?.name ?? null),
            experience: input.experience,
            gender: input.gender,
          }
        ),
        ...(moved && moved.from !== moved.to ? { complex: moved } : {}),
        ...(input.channels
          ? changesOf(
              { channels: current.channels.map((c) => c.channel).filter((c) => c !== "COMPLEX").sort() },
              { channels: input.channels.filter((c) => c !== "COMPLEX").sort() }
            )
          : {}),
      };
      if (Object.keys(changes).length > 0) {
        await logAction(
          {
            userId: identity.userId,
            action:
              input.status && input.status !== current.status
                ? `تغيير حالة شريك إلى «${statusLabel(input.status)}»`
                : "تعديل بيانات شريك",
            entityType: "partner",
            entityId: id,
            subject: input.name ?? current.name,
            changes,
          },
          tx
        );
      }

      return tx.partner.findUniqueOrThrow({
        where: { id },
        include: { channels: { select: { channel: true, status: true } } },
      });
    }, TX_OPTIONS);

    return ok(partner, { requestId });
  } catch (error) {
    const refused = membershipFailure(error, requestId);
    if (refused) return refused;
    throw error;
  }
});

/**
 * DELETE /api/partners/[id] — archive a partner.
 *
 * A soft delete, because a hard one destroys history. `Order.assignedNurseId`
 * and its five siblings are optional FKs, so Prisma's default action on delete
 * is SET NULL: removing a nurse would silently blank out who performed every
 * visit they ever made, and the settlement rows would point at a party that no
 * longer exists. The list endpoint filters on `deletedAt`, so an archived
 * partner disappears from every picker while every order still names who served
 * it. `POST /api/partners/[id]/restore` brings them back.
 */
export const DELETE = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;

  const partner = await prisma.partner.findFirst({
    where: { id, deletedAt: null },
    select: { id: true, name: true, userId: true },
  });
  if (!partner) return fail(ErrorCode.NOT_FOUND, 404, "الشريك غير موجود", { requestId });

  const blockers = await archiveBlockers(id);
  if (blockers.length > 0) {
    return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, `لا يمكن أرشفة الشريك قبل تصفية: ${blockers.join("، ")}`, {
      requestId,
    });
  }

  await prisma.$transaction(async (tx) => {
    await tx.partner.update({ where: { id }, data: { deletedAt: new Date(), status: "SUSPENDED" } });
    // Retiring the partner without disabling the login leaves a working
    // account for a provider the platform no longer works with.
    await tx.user.update({ where: { id: partner.userId }, data: { isActive: false } });
    await logAction(
      { userId: identity.userId, action: "أرشفة شريك", entityType: "partner", entityId: id, subject: partner.name },
      tx
    );
  });
  await endSessions(partner.userId);

  return ok({ message: "أُرشف الشريك" }, { requestId });
});

export { updatePartnerSchema };
