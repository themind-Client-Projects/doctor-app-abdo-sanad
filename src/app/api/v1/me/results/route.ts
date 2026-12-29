import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { RADIOLOGY_SENT, imageLinks } from "@/lib/clinical-stages";
import { resultsOfPatient } from "@/server/services/clinical-results";

/**
 * GET /api/v1/me/results — نتائجي.
 *
 * A lab could walk a sample all the way to «أُرسلت للمريض» and the patient had
 * no screen that could show it: the profile counted their reports and led
 * nowhere.
 *
 * What is shown follows the lab's own stages. The figures open only once the
 * lab says «أُرسلت للمريض»; before that the patient sees that the result is
 * ready and who has it. An imaging study is the same (the user's ruling,
 * 2026-12-21): report and images open at its last stage and not before.
 */

const LAB_STAGE: Record<string, string> = {
  received: "استُلمت العينة",
  in_lab: "وصلت المختبر",
  testing: "قيد الفحص",
  ready: "النتيجة جاهزة لدى المختبر",
  sent_to_doctor: "أُرسلت النتيجة إلى طبيبك",
  sent_to_patient: "وصلتك النتيجة",
};

const RADIOLOGY_STAGE: Record<string, string> = {
  scheduled: "بانتظار التصوير",
  imaged: "تم التصوير",
  report_ready: "التقرير جاهز لدى المركز",
  images_attached: "أُرفقت الصور بالتقرير",
  sent_to_doctor: "وصلك التقرير",
};

const LIMIT = 50;

export const GET = withAuth({}, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  // Booked by the patient, or asked for by their doctor.
  const mine = resultsOfPatient(identity.userId);
  const from = {
    order: { select: { orderNumber: true, status: true } },
    prescription: { select: { doctor: { select: { user: { select: { name: true } } } } } },
  } as const;

  const [samples, studies] = await Promise.all([
    prisma.labSample.findMany({
      where: mine,
      orderBy: { updatedAt: "desc" },
      take: LIMIT,
      select: {
        id: true, sampleType: true, status: true, results: true, updatedAt: true, labId: true, ...from,
      },
    }),
    prisma.radiologyRequest.findMany({
      where: mine,
      orderBy: { updatedAt: "desc" },
      take: LIMIT,
      select: {
        id: true, requestType: true, status: true, report: true, images: true, appointmentDate: true, updatedAt: true, centerId: true, ...from,
      },
    }),
  ]);

  // The section that did the work, from the row itself. Printed from the order,
  // it put the assigned lab's name on whatever anyone had attached to it.
  const partners = await prisma.partner.findMany({
    where: { id: { in: [...new Set([...samples.map((s) => s.labId), ...studies.map((r) => r.centerId)])] } },
    select: { id: true, name: true },
  });
  const nameOf = new Map(partners.map((p) => [p.id, p.name]));

  const data = [
    ...samples.map((s) => ({
      id: s.id,
      kind: "lab" as const,
      title: s.sampleType,
      provider: nameOf.get(s.labId) ?? null,
      orderNumber: s.order?.orderNumber.slice(-8) ?? null,
      requestedBy: s.prescription?.doctor.user.name ?? null,
      stage: LAB_STAGE[s.status] ?? s.status,
      ready: ["ready", "sent_to_doctor", "sent_to_patient"].includes(s.status),
      results: s.status === "sent_to_patient" ? s.results : null,
      report: null,
      images: [],
      appointmentDate: null,
      updatedAt: s.updatedAt,
    })),
    ...studies.map((r) => ({
      id: r.id,
      kind: "radiology" as const,
      title: r.requestType,
      provider: nameOf.get(r.centerId) ?? null,
      orderNumber: r.order?.orderNumber.slice(-8) ?? null,
      requestedBy: r.prescription?.doctor.user.name ?? null,
      stage: RADIOLOGY_STAGE[r.status] ?? r.status,
      ready: ["report_ready", "images_attached", "sent_to_doctor"].includes(r.status),
      results: null,
      report: RADIOLOGY_SENT.includes(r.status) ? r.report : null,
      images: RADIOLOGY_SENT.includes(r.status) ? imageLinks(r.images) : [],
      // When to come in: nothing once the scan is taken, or its order cancelled.
      appointmentDate: r.status === "scheduled" && r.order?.status !== "CANCELLED" ? r.appointmentDate : null,
      updatedAt: r.updatedAt,
    })),
  ].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());

  return ok(data, { requestId });
});
