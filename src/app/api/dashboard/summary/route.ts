import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { startOfBaghdadDay } from "@/lib/time";
import { ONLINE_CALL, dayWhere } from "@/server/services/online-calls";
import { countFieldWork } from "@/server/services/field-work";
import { earnedSince } from "../earned";

// ─────────────────────────────────────────────────────────────
// GET /api/dashboard/summary — Role-specific KPIs
// Returns exactly 4 KPIs per role (req L16-46)
//
// `role` and `partnerId` used to be read from the query string, so any caller
// could render (and read the numbers behind) any other role's dashboard, for
// any partner. Both now come from the verified session only; the query
// parameters the web client still sends are ignored.
// ─────────────────────────────────────────────────────────────


type Kpi = {
  key: string;
  label: string;
  value: number;
  /** Always present — never `undefined`, which `JSON.stringify` would drop. */
  change: number | null;
  color: string;
  icon: string;
  href: string;
  isCurrency?: boolean;
};

export const GET = withAuth({ roles: ROLES.STAFF }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const role = identity.role;
  const partnerId = identity.partnerId;

  // Fail closed: a partner-scoped user with no partner row must see nothing
  // rather than everything. No cuid is the empty string, so this matches no rows.
  const scopeId = partnerId ?? "";
  // Appointment.doctorId FKs DoctorProfile.id, NOT Partner.id — using partnerId
  // here silently matched zero rows, so doctor KPIs were always ٠.
  const doctorScopeId = identity.doctorProfileId ?? "";

  const today = startOfBaghdadDay();
  const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
  const tomorrow = new Date(today.getTime() + 24 * 60 * 60 * 1000);

  let kpis: Kpi[];

  switch (role) {
    // ─── DOCTOR (req L21-25) ───────────────────────────────
    case "DOCTOR": {
      const own = { doctorId: doctorScopeId, deletedAt: null };
      const [todayPatients, currentPatients, upcomingAppointments, todayEarnings, yesterdayPatients] = await Promise.all([
        // مرضى اليوم — today's and no further. With no upper bound it counted
        // every appointment ever booked ahead, and the cancelled ones with them.
        prisma.appointment.count({
          where: { ...own, date: { gte: today, lt: tomorrow }, status: { not: "cancelled" } },
        }),
        // المرضى الحاليون — the same rows «المرضى الحاليون» lists below it. It
        // asked for a status no appointment ever has, and read 0 for ever.
        prisma.appointment.count({
          where: { ...own, date: { gte: today }, status: { notIn: ["cancelled", "completed", "no_show"] } },
        }),
        // المواعيد القادمة
        prisma.appointment.count({ where: { ...own, date: { gt: new Date() }, status: "scheduled" } }),
        // الأرباح اليومية
        earnedSince(partnerId, today),
        prisma.appointment.count({
          where: { ...own, date: { gte: yesterday, lt: today }, status: { not: "cancelled" } },
        }),
      ]);

      kpis = [
        {
          key: "todayPatients",
          label: "مرضى اليوم",
          value: todayPatients,
          change: calcChange(todayPatients, yesterdayPatients),
          color: "blue",
          icon: "users",
          href: "/dashboard/appointments",
        },
        {
          key: "currentPatients",
          label: "المرضى الحاليون",
          value: currentPatients,
          change: null,
          color: "green",
          icon: "user-check",
          href: "/dashboard/appointments",
        },
        {
          key: "upcomingAppointments",
          label: "المواعيد القادمة",
          value: upcomingAppointments,
          change: null,
          color: "yellow",
          icon: "calendar",
          href: "/dashboard/appointments",
        },
        {
          key: "todayEarnings",
          label: "الأرباح اليومية",
          value: todayEarnings,
          change: null,
          color: "purple",
          icon: "wallet",
          href: "/dashboard/finance",
          isCurrency: true,
        },
      ];
      break;
    }

    // ─── LAB (req L28-32) ─────────────────────────────────
    // Every count is scoped to the caller's own lab — these queries used to run
    // unfiltered, so each lab saw the whole platform's sample counts.
    case "LAB": {
      const [todaySamples, inTesting, readyResults, labEarnings,
             yesterdaySamples] = await Promise.all([
        // عينات اليوم
        prisma.labSample.count({
          where: { labId: scopeId, deletedAt: null, createdAt: { gte: today } },
        }),
        // قيد الفحص
        prisma.labSample.count({
          where: { labId: scopeId, deletedAt: null, status: "testing" },
        }),
        // النتائج الجاهزة
        prisma.labSample.count({
          where: {
            labId: scopeId,
            deletedAt: null,
            // Waiting to be sent. Every result ever sent was counted with them.
            status: "ready",
          },
        }),
        // الأرباح
        earnedSince(partnerId, today),
        prisma.labSample.count({
          where: { labId: scopeId, deletedAt: null, createdAt: { gte: yesterday, lt: today } },
        }),
      ]);

      kpis = [
        { key: "todaySamples", label: "عينات اليوم", value: todaySamples, change: calcChange(todaySamples, yesterdaySamples), color: "blue", icon: "flask", href: "/dashboard/samples" },
        { key: "inTesting", label: "قيد الفحص", value: inTesting, change: null, color: "yellow", icon: "loader", href: "/dashboard/samples?status=testing" },
        { key: "readyResults", label: "النتائج الجاهزة", value: readyResults, change: null, color: "green", icon: "check-circle", href: "/dashboard/samples?status=ready" },
        { key: "labEarnings", label: "الأرباح", value: labEarnings, change: null, color: "purple", icon: "wallet", href: "/dashboard/finance", isCurrency: true },
      ];
      break;
    }

    // ─── PHARMACY (req L35-39) ────────────────────────────
    case "PHARMACY": {
      const own = { pharmacyId: scopeId, deletedAt: null };
      const [newPrescriptions, inPreparation, completed, pharmEarnings] = await Promise.all([
        // الوصفات الجديدة — not date-scoped: one nobody has started since
        // yesterday is still new, and midnight used to hide it.
        prisma.prescription.count({ where: { ...own, status: "new" } }),
        // قيد التجهيز
        prisma.prescription.count({ where: { ...own, status: "preparing" } }),
        // المكتملة — by the day it was handed over, not the day it was written.
        prisma.prescription.count({ where: { ...own, status: "delivered", dispensedAt: { gte: today } } }),
        // الأرباح
        earnedSince(partnerId, today),
      ]);

      // إحالات واردة — work a COMPLEX pharmacy really holds.
      //
      // Inside a complex a pharmacy is sent «وصفة طبية» as a ComplexReferral,
      // which is deliberately its own document — own number, own 30-day
      // validity, own clinical content — and never becomes a Prescription row.
      // All three KPIs above count `Prescription` by `pharmacyId`, so such a
      // pharmacy read zero on its home screen while its referrals list was
      // full. Counted as ITSELF rather than folded into «الوصفات الجديدة»:
      // they are two different documents and summing them would make both
      // numbers unanswerable.
      //
      // The card appears only when there is something to show, so a pharmacy
      // outside any complex is not given a permanent zero.
      const incomingReferrals = partnerId
        ? await prisma.complexReferral.count({
            where: {
              toPartnerId: partnerId,
              status: { in: ["sent", "received", "in_progress"] },
            },
          })
        : 0;

      kpis = [
        { key: "newPrescriptions", label: "الوصفات الجديدة", value: newPrescriptions, change: null, color: "blue", icon: "file-text", href: "/dashboard/prescriptions" },
        { key: "inPreparation", label: "قيد التجهيز", value: inPreparation, change: null, color: "yellow", icon: "loader", href: "/dashboard/prescriptions?status=preparing" },
        { key: "completed", label: "المكتملة", value: completed, change: null, color: "green", icon: "check-circle", href: "/dashboard/prescriptions?status=delivered" },
        { key: "pharmEarnings", label: "الأرباح", value: pharmEarnings, change: null, color: "purple", icon: "wallet", href: "/dashboard/finance", isCurrency: true },
        ...(incomingReferrals > 0
          ? [
              {
                key: "incomingReferrals",
                label: "إحالات واردة",
                value: incomingReferrals,
                change: null,
                color: "blue" as const,
                icon: "share-2",
                href: "/dashboard/referrals",
              },
            ]
          : []),
      ];
      break;
    }

    // ─── NURSE (req - implied from same pattern) ──────────
    case "NURSE": {
      const [work, nurseEarnings] = await Promise.all([countFieldWork(identity, today), earnedSince(partnerId, today)]);

      kpis = [
        { key: "todayTasks", label: "مهام اليوم", value: work.today, change: null, color: "blue", icon: "clipboard", href: "/dashboard/visits" },
        { key: "currentTasks", label: "الحالية", value: work.current, change: null, color: "yellow", icon: "loader", href: "/dashboard/visits?status=current" },
        { key: "completedTasks", label: "المكتملة", value: work.done, change: null, color: "green", icon: "check-circle", href: "/dashboard/visits?status=completed" },
        { key: "nurseEarnings", label: "الأرباح", value: nurseEarnings, change: null, color: "purple", icon: "wallet", href: "/dashboard/finance", isCurrency: true },
      ];
      break;
    }

    // ─── DRIVER (req L42-46) ──────────────────────────────
    case "DRIVER": {
      const [work, driverEarnings] = await Promise.all([countFieldWork(identity, today), earnedSince(partnerId, today)]);

      kpis = [
        { key: "todayTrips", label: "الرحلات", value: work.today, change: null, color: "blue", icon: "truck", href: "/dashboard/trips" },
        { key: "currentTrips", label: "قيد التنفيذ", value: work.current, change: null, color: "yellow", icon: "loader", href: "/dashboard/trips?status=current" },
        { key: "completedTrips", label: "المكتملة", value: work.done, change: null, color: "green", icon: "check-circle", href: "/dashboard/trips?status=completed" },
        { key: "driverEarnings", label: "الأرباح", value: driverEarnings, change: null, color: "purple", icon: "wallet", href: "/dashboard/finance", isCurrency: true },
      ];
      break;
    }

    // ─── RADIOLOGY ────────────────────────────────────────
    // Scoped to the caller's own centre, for the same reason as LAB above.
    case "RADIOLOGY": {
      const [todayRequests, inImaging, readyReports, radEarnings] = await Promise.all([
        prisma.radiologyRequest.count({ where: { centerId: scopeId, deletedAt: null, createdAt: { gte: today } } }),
        prisma.radiologyRequest.count({ where: { centerId: scopeId, deletedAt: null, status: "imaged" } }),
        prisma.radiologyRequest.count({ where: { centerId: scopeId, deletedAt: null, status: { in: ["report_ready", "images_attached"] } } }),
        earnedSince(partnerId, today),
      ]);

      kpis = [
        { key: "todayRequests", label: "طلبات اليوم", value: todayRequests, change: null, color: "blue", icon: "scan", href: "/dashboard/imaging" },
        { key: "inImaging", label: "بانتظار التقرير", value: inImaging, change: null, color: "yellow", icon: "loader", href: "/dashboard/imaging" },
        { key: "readyReports", label: "التقارير الجاهزة", value: readyReports, change: null, color: "green", icon: "check-circle", href: "/dashboard/imaging" },
        { key: "radEarnings", label: "الأرباح", value: radEarnings, change: null, color: "purple", icon: "wallet", href: "/dashboard/finance", isCurrency: true },
      ];
      break;
    }

    // ─── OPERATIONS (req L286-298) — مؤشرات اليوم، ١٠ مؤشرات ──
    //
    // There was no OPERATIONS case at all, so the switch fell to `default` and
    // returned `kpis: []`. The operations landing page reads ten named fields
    // off that response, none of which were ever sent, so every counter on the
    // employee's home screen showed ٠ permanently.
    //
    // Unlike the partner roles above, operations is not scoped to a partner —
    // it sees the whole platform, which is the job.
    case "SUPER_ADMIN":
    case "OPERATIONS": {
      // "قيد المعالجة" — accepted through to in-progress.
      const IN_FLIGHT = ["ACCEPTED", "ASSIGNED", "IN_TRANSIT", "ARRIVED", "IN_PROGRESS"] as const;
      const OPEN = [...IN_FLIGHT, "NEW", "DELAYED"] as const;

      const [
        newOrders,
        processing,
        completedToday,
        cancelledToday,
        critical,
        fieldTasks,
        onlineConsults,
        bloodDraws,
        labInProgress,
        radiologyPending,
      ] = await Promise.all([
        // Not date-scoped: an unaccepted order from yesterday is still sitting
        // in today's queue, and hiding it at midnight would lose it.
        prisma.order.count({ where: { status: "NEW", deletedAt: null } }),
        prisma.order.count({ where: { status: { in: [...IN_FLIGHT] }, deletedAt: null } }),
        // By the completion itself: `updatedAt` counted an old order as «today»
        // whenever anything on it was touched.
        prisma.order.count({
          where: {
            status: "COMPLETED",
            deletedAt: null,
            timeline: { some: { step: 11, completedAt: { gte: today } } },
          },
        }),
        prisma.order.count({ where: { status: "CANCELLED", updatedAt: { gte: today }, deletedAt: null } }),
        prisma.order.count({
          where: { priority: "CRITICAL", status: { in: [...OPEN] }, deletedAt: null },
        }),
        // Someone is physically out on these — a nurse or a driver is assigned.
        prisma.order.count({
          where: {
            deletedAt: null,
            // Sent out, not merely accepted.
            status: { in: ["ASSIGNED", "IN_TRANSIT", "ARRIVED", "IN_PROGRESS"] },
            OR: [{ assignedNurseId: { not: null } }, { assignedDriverId: { not: null } }],
          },
        }),
        // Today's, and not over: what «سند» opens on.
        prisma.appointment.count({
          where: { ...ONLINE_CALL, ...dayWhere("today"), status: "scheduled" },
        }),
        prisma.order.count({
          where: { serviceType: "HOME_BLOOD_DRAW", status: { in: [...OPEN] }, deletedAt: null },
        }),
        prisma.labSample.count({
          where: { status: { in: ["received", "in_lab", "testing"] }, deletedAt: null },
        }),
        prisma.radiologyRequest.count({
          // «بانتظار التقرير» is an image taken and not read; one still to be
          // taken waits for its appointment.
          where: { status: "imaged", deletedAt: null },
        }),
      ]);

      kpis = [
        { key: "newOrders", label: "الطلبات الجديدة", value: newOrders, change: null, color: "blue", icon: "clipboard", href: "/operations/orders?status=NEW" },
        { key: "processing", label: "قيد المعالجة", value: processing, change: null, color: "yellow", icon: "loader", href: "/operations/tracking" },
        { key: "completed", label: "المنجزة اليوم", value: completedToday, change: null, color: "green", icon: "check-circle", href: "/operations/orders?status=COMPLETED" },
        { key: "cancelled", label: "الملغاة اليوم", value: cancelledToday, change: null, color: "red", icon: "x-circle", href: "/operations/orders?status=CANCELLED" },
        { key: "critical", label: "الحرجة", value: critical, change: null, color: "red", icon: "alert-triangle", href: "/operations/orders?priority=CRITICAL" },
        { key: "fieldTasks", label: "المهام الميدانية", value: fieldTasks, change: null, color: "purple", icon: "map-pin", href: "/operations/dispatch" },
        { key: "onlineConsults", label: "الاستشارات الأونلاين", value: onlineConsults, change: null, color: "purple", icon: "video", href: "/operations/sanad" },
        { key: "bloodDraws", label: "سحب الدم المنزلي", value: bloodDraws, change: null, color: "red", icon: "droplets", href: "/operations/orders?serviceType=HOME_BLOOD_DRAW" },
        { key: "labInProgress", label: "التحاليل قيد الإنجاز", value: labInProgress, change: null, color: "blue", icon: "flask", href: "/operations/lab" },
        { key: "radiologyPending", label: "الأشعة بانتظار التقرير", value: radiologyPending, change: null, color: "yellow", icon: "scan", href: "/operations/radiology" },
      ];
      break;
    }

    default:
      kpis = [];
  }

  return ok({ role, kpis }, { requestId });
});

/** Percentage change vs yesterday — `null` when it cannot be expressed. */
function calcChange(today: number, yesterday: number): number | null {
  // Three against none is not «+100%»; there is nothing to compare with.
  if (yesterday === 0) return null;
  return Math.round(((today - yesterday) / yesterday) * 100);
}
