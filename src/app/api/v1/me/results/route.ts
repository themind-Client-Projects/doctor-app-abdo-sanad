import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";

/**
 * GET /api/v1/me/results — نتائجي.
 *
 * A lab could walk a sample all the way to «أُرسلت للمريض» and the patient had
 * no screen that could show it: the profile counted their reports and led
 * nowhere.
 *
 * What is shown follows the lab's own stages. The figures open only once the
 * lab says «أُرسلت للمريض»; before that the patient sees that the result is
 * ready and who has it. An imaging study's last stage is «إرسال للطبيب» — there
 * is no stage that gives the report to the patient — so its report stays with
 * the doctor and only its progress is listed.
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
  sent_to_doctor: "أُرسل التقرير إلى طبيبك",
};

const LIMIT = 50;

export const GET = withAuth({}, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const mine = { deletedAt: null, order: { patientId: identity.userId, deletedAt: null } };

  const [samples, studies] = await Promise.all([
    prisma.labSample.findMany({
      where: mine,
      orderBy: { updatedAt: "desc" },
      take: LIMIT,
      select: {
        id: true, sampleType: true, status: true, results: true, updatedAt: true,
        order: { select: { orderNumber: true, assignedLab: { select: { name: true } } } },
      },
    }),
    prisma.radiologyRequest.findMany({
      where: mine,
      orderBy: { updatedAt: "desc" },
      take: LIMIT,
      select: {
        id: true, requestType: true, status: true, updatedAt: true,
        order: { select: { orderNumber: true, assignedRadiology: { select: { name: true } } } },
      },
    }),
  ]);

  const data = [
    ...samples.map((s) => ({
      id: s.id,
      kind: "lab" as const,
      title: s.sampleType,
      provider: s.order?.assignedLab?.name ?? null,
      orderNumber: s.order?.orderNumber.slice(-8) ?? null,
      stage: LAB_STAGE[s.status] ?? s.status,
      ready: ["ready", "sent_to_doctor", "sent_to_patient"].includes(s.status),
      results: s.status === "sent_to_patient" ? s.results : null,
      updatedAt: s.updatedAt,
    })),
    ...studies.map((r) => ({
      id: r.id,
      kind: "radiology" as const,
      title: r.requestType,
      provider: r.order?.assignedRadiology?.name ?? null,
      orderNumber: r.order?.orderNumber.slice(-8) ?? null,
      stage: RADIOLOGY_STAGE[r.status] ?? r.status,
      ready: ["report_ready", "images_attached", "sent_to_doctor"].includes(r.status),
      results: null,
      updatedAt: r.updatedAt,
    })),
  ].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());

  return ok(data, { requestId });
});
