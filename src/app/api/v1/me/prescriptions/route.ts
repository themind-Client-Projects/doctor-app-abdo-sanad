import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { publicPhone } from "@/lib/phone";
import {
  PRESCRIPTION_KIND_TITLES,
  ROUTE_LABELS,
  readBody,
  type PrescriptionKind,
  type PrescriptionRoute,
} from "@/server/services/prescription-docs";
import { progressOf } from "@/server/services/prescription-flow";

// GET /api/v1/me/prescriptions — «وصفاتي»: every document a doctor sent to me.
//
// #23: «للمريض: تظهر نسخة الوصفة في حساب المريض داخل التطبيق». All five kinds,
// because a lab request or a referral letter is the patient's paper as much as
// a prescription is. Never a draft — the doctor has not sent it.
//
// `awaitingPharmacy` marks the ones #24 hands to the patient: no pharmacy
// named, so the patient picks one or asks the app to deliver.
export const GET = withAuth({}, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;

  const rows = await prisma.prescription.findMany({
    where: { patientId: identity.userId, deletedAt: null, status: { not: "draft" } },
    orderBy: [{ sentAt: "desc" }, { createdAt: "desc" }],
    take: 100,
    select: {
      id: true,
      kind: true,
      status: true,
      medications: true,
      details: true,
      notes: true,
      routeVia: true,
      pharmacyId: true,
      recipientId: true,
      routedAt: true,
      orderId: true,
      wantsDelivery: true,
      order: { select: { orderNumber: true, status: true } },
      sentAt: true,
      createdAt: true,
      expiresAt: true,
      doctor: { select: { user: { select: { name: true, phone: true } } } },
    },
  });

  const holderIds = [...new Set(rows.flatMap((r) => [r.pharmacyId, r.recipientId]).filter(Boolean))] as string[];
  const [partners, progress] = await Promise.all([
    prisma.partner.findMany({ where: { id: { in: holderIds } }, select: { id: true, name: true } }),
    progressOf(rows),
  ]);
  const names = new Map(partners.map((p) => [p.id, p.name]));
  const now = Date.now();

  return ok(
    rows.map((r) => {
      const holder = r.pharmacyId ?? r.recipientId;
      const expired = r.expiresAt !== null && r.expiresAt.getTime() < now;
      return {
        id: r.id,
        kind: r.kind,
        title: PRESCRIPTION_KIND_TITLES[r.kind as PrescriptionKind] ?? "وصفة طبية",
        body: readBody(r.kind, r.medications, r.details),
        notes: r.notes,
        status: r.status,
        state: progress.get(r.id)?.state ?? null,
        doctor: { name: r.doctor.user.name, phone: publicPhone(r.doctor.user.phone) || null },
        recipient: holder ? names.get(holder) ?? null : null,
        route: r.routeVia ? ROUTE_LABELS[r.routeVia as PrescriptionRoute] ?? null : null,
        sentAt: r.sentAt ?? r.createdAt,
        expiresAt: r.expiresAt,
        expired,
        wantsDelivery: r.wantsDelivery,
        // The order this paper became, so the two are not read as two things.
        orderNumber: r.order && r.order.status !== "CANCELLED" ? r.order.orderNumber.slice(-8) : null,
        awaitingPharmacy:
          r.kind === "PHARMACY" && r.routeVia === "PATIENT" && !r.pharmacyId && r.status === "new" && !expired,
      };
    }),
    { requestId }
  );
});
