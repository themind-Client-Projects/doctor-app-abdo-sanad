import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";

type Ctx = { params: Promise<{ id: string }> };

// GET — Partner performance evaluation (req L148, L176 "تقييم الأداء")
export const GET = withAuth<Ctx>({ roles: ROLES.OPERATIONS }, async (req, { params }) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;

  const partner = await prisma.partner.findUnique({
    where: { id },
    select: { rating: true, totalTasks: true },
  });
  if (!partner) return fail(ErrorCode.NOT_FOUND, 404, "الشريك غير موجود", { requestId });

  // Every order this partner was assigned to, in any role.
  const assignedToPartner = {
    OR: [
      // Was missing, so every doctor read «0 مكتملة» whatever they had done.
      { assignedDoctorId: id },
      { assignedNurseId: id },
      { assignedDriverId: id },
      { assignedLabId: id },
      { assignedPharmacyId: id },
      { assignedRadiologyId: id },
    ],
  };

  const [completedOrders, feedbacks, declines, recentDeclines] = await Promise.all([
    prisma.order.count({ where: { ...assignedToPartner, status: "COMPLETED", deletedAt: null } }),
    // Was `where: { orderId: { not: null } }` — no partner filter at all, so
    // every partner's performance page showed the same global feed of patient
    // comments, including comments about other partners. Now joined through the
    // order's assignee fields so a partner only sees feedback on its own orders.
    // Fixed-size widget: the 10 most recent comments, deliberately not paginated.
    prisma.patientFeedback.findMany({
      where: { order: { is: assignedToPartner } },
      take: 10,
      orderBy: { createdAt: "desc" },
      select: { id: true, rating: true, comment: true, createdAt: true },
    }),
    // #35 — «تُسجَّل مرات الرفض في سجل المزوّد لدى الأدمن لمراقبة الأداء فقط».
    // Every «غير موافق» (and a section's «رفض») is a closed `IncomingWork` row
    // with its reason; counted here, never used to rank or block anyone.
    prisma.incomingWork.count({ where: { partnerId: id, rejectedAt: { not: null } } }),
    prisma.incomingWork.findMany({
      where: { partnerId: id, rejectedAt: { not: null } },
      orderBy: { rejectedAt: "desc" },
      take: 10,
      select: { id: true, sourceType: true, rejectedAt: true, rejectReason: true },
    }),
  ]);

  return ok(
    { ...partner, completedOrders, recentFeedbacks: feedbacks, declines, recentDeclines },
    { requestId }
  );
});
