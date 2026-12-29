import type { Partner, Prisma, UserRole } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { normalizePhone } from "@/lib/phone";
import { PROVIDER_SLOTS_IN_PRECEDENCE } from "@/lib/order-slots";
import { formatCurrency } from "@/lib/format";
import { LIVE_SERVICE_STATUSES } from "@/lib/labels";
import { unsettledOrderWhere } from "@/server/services/commission";

/** What the owner does to a partner's standing: activate, archive, restore. */

/** The refusal names the place, since «ارفعها له» named one that did not exist. */
export const PHOTO_REQUIRED =
  "لا يُفعَّل الحساب قبل اعتماد صورة مقدم الخدمة — ارفعها له من صفحته في «إدارة الشركاء» ← التفاصيل ← «الصور»، أو اعتمد ما رفعه من «اعتماد الصور»";

/**
 * Turn a partner on, all the way.
 *
 * Only `Partner.status` used to change. Onboarding leaves a pending provider
 * with their login off and their services paused, so an «activated» pharmacy
 * could not sign in and was listed nowhere.
 *
 * A provider coming back from a suspension may have services the owner paused on
 * purpose, so theirs stay as they are — unless none is on at all: added as
 * «متوقف», or archived before they ever started, they were activated and still
 * listed nowhere.
 */
export async function activatePartner(
  tx: Prisma.TransactionClient,
  partner: Pick<Partner, "id" | "userId" | "status">
) {
  await tx.user.update({ where: { id: partner.userId }, data: { isActive: true } });
  const live = await tx.serviceConfig.count({
    where: { partnerId: partner.id, status: { in: [...LIVE_SERVICE_STATUSES] } },
  });
  if (partner.status === "PENDING" || live === 0) {
    await tx.serviceConfig.updateMany({
      where: { partnerId: partner.id, status: "PAUSED" },
      data: { status: "ACTIVE" },
    });
  }
}

/** Every order column the partner may stand in — a nurse is owed a share too. */
const inAnySlot = (partnerId: string): Prisma.OrderWhereInput => ({
  OR: PROVIDER_SLOTS_IN_PRECEDENCE.map((slot) => ({ [slot]: partnerId })),
});

/**
 * What still ties this partner to the platform, in the owner's words. Empty
 * means they may be archived.
 *
 * It read `Wallet.pendingAmount`, which nothing maintains: nine partners could
 * never be archived over a figure from the seed, while one with live orders and
 * an unpaid debt could.
 *
 * Only what is still going on is counted: a paper that expired where it stood
 * would hold the partner for ever. Work a section started on one in time has its
 * own open order.
 */
export async function archiveBlockers(partnerId: string, now = new Date()): Promise<string[]> {
  const valid = { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] };
  const [wallet, unsettled, open, debts, complex, visits, papers, referrals] = await Promise.all([
    prisma.wallet.findUnique({ where: { partnerId }, select: { balance: true } }),
    prisma.order.count({ where: unsettledOrderWhere(inAnySlot(partnerId)) }),
    prisma.order.count({
      where: { AND: [inAnySlot(partnerId)], deletedAt: null, status: { notIn: ["COMPLETED", "CANCELLED"] } },
    }),
    prisma.debt.aggregate({
      where: { partnerId, status: { notIn: ["paid", "cancelled"] } },
      _sum: { amount: true },
      _count: true,
    }),
    prisma.medicalComplex.findFirst({ where: { partnerId, deletedAt: null }, select: { name: true } }),
    // A visit booked without an order; the others are counted under theirs.
    prisma.appointment.count({
      where: {
        doctor: { user: { partner: { is: { id: partnerId } } } },
        orderId: null,
        deletedAt: null,
        status: "scheduled",
        date: { gte: now },
      },
    }),
    prisma.prescription.count({
      where: {
        AND: [{ OR: [{ pharmacyId: partnerId }, { recipientId: partnerId }] }, valid],
        deletedAt: null,
        status: { in: ["new", "preparing", "ready"] },
      },
    }),
    prisma.complexReferral.count({
      where: { toPartnerId: partnerId, OR: [{ status: "sent", ...valid }, { status: { in: ["received", "in_progress"] } }] },
    }),
  ]);
  const blockers: string[] = [];
  if (wallet && !wallet.balance.isZero()) blockers.push(`رصيد ${formatCurrency(wallet.balance.toString())}`);
  if (unsettled > 0) blockers.push(`طلبات منجزة لم تُسوَّ: ${unsettled}`);
  if (open > 0) blockers.push(`طلبات جارية: ${open}`);
  if (visits > 0) blockers.push(`مواعيد قادمة: ${visits}`);
  if (papers > 0) blockers.push(`وصفات وطلبات مفتوحة: ${papers}`);
  if (referrals > 0) blockers.push(`إحالات مفتوحة: ${referrals}`);
  if (debts._count > 0) {
    blockers.push(`ديون غير مسددة: ${formatCurrency((debts._sum.amount ?? 0).toString())}`);
  }
  if (complex) blockers.push(`يملك مجمع «${complex.name}»`);
  return blockers;
}

/** `07…`, as partners' numbers are kept and searched; a landline as written. */
export function contactPhone(input: string): string {
  const mobile = normalizePhone(input);
  return mobile ? `0${mobile.slice(3)}` : input.trim();
}

/**
 * Who already holds this phone or email.
 *
 * Accounts exist with the phone in either spelling, so both are looked for:
 * checking only what was typed let one subscriber have two accounts.
 */
export async function accountClash(input: { phone?: string; email?: string; exceptUserId?: string }) {
  const mobile = input.phone ? normalizePhone(input.phone) : null;
  const phones = mobile ? [mobile, `0${mobile.slice(3)}`, `+${mobile}`] : [];
  if (phones.length === 0 && !input.email) return null;
  const user = await prisma.user.findFirst({
    where: {
      ...(input.exceptUserId ? { id: { not: input.exceptUserId } } : {}),
      OR: [
        ...(phones.length > 0 ? [{ phone: { in: phones } }] : []),
        ...(input.email ? [{ email: input.email }] : []),
      ],
    },
    select: { phone: true, role: true, partner: { select: { name: true, deletedAt: true } } },
  });
  if (!user) return null;
  const what = user.phone && phones.includes(user.phone) ? "رقم الهاتف" : "البريد الإلكتروني";
  return user.partner?.deletedAt
    ? `${what} مسجّل للشريك المؤرشف «${user.partner.name}» — استعده من قائمة «المؤرشفون»`
    : `${what} مسجّل مسبقاً ${whose(user.role)}`;
}

const whose = (role: UserRole) => (role === "PATIENT" ? "لحساب مريض" : "لمستخدم آخر");
