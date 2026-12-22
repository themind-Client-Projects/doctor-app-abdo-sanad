import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { startOfBaghdadDay } from "@/lib/time";
import { shapeTaskRows } from "@/lib/dashboard-task-rows";
import { withPatients, withStudyPatient } from "@/server/services/patient-contacts";
import { listFieldWork } from "@/server/services/field-work";

// GET /api/dashboard/tasks — Current tasks per role (req L48-58 ⭐)
//
// `role` used to come from the query string, so any signed-in caller could ask
// for another role's work queue. It is now the caller's own session role; the
// `?role=` parameter the web client still sends is ignored.
export const GET = withAuth({ roles: ROLES.STAFF }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const today = startOfBaghdadDay();

  // Fail closed. Taking the role from the session stopped role spoofing, but
  // left the DATA unscoped — every lab saw every other lab's samples. A
  // partner-scoped user with no Partner row must match nothing, not everything.
  const scopeId = identity.partnerId ?? "";
  // Appointment.doctorId FKs DoctorProfile.id, not Partner.id.
  const doctorScopeId = identity.doctorProfileId ?? "";

  // The rows as the models hold them. They are SHAPED at the end — the table
  // reads `patientName` / `serviceType` / `sampleId` / `prescriptionId`, and
  // no model has those names.
  let rows: Record<string, unknown>[];

  switch (identity.role) {
    case "DOCTOR":
      // `patientId` is a bare String with no relation, so the name has to be
      // looked up — the same hydration the appointments list already does.
      rows = await withPatients(
        await prisma.appointment.findMany({
          where: {
            date: { gte: today },
            doctorId: doctorScopeId,
            deletedAt: null,
            // A cancelled or finished visit is not outstanding work. Every
            // other role filters its own done pile — «A cancelled prescription
            // (#25) is no longer a task» below — and this branch did not, so a
            // doctor's «المرضى الحاليون» listed visits that were over or called
            // off. Seen: three of seven rows cancelled or completed.
            status: { notIn: ["cancelled", "completed", "no_show"] },
          },
          // By DAY first. `time` alone sorts across dates by the clock, so a
          // 10:00 appointment three days out rose above an 11:00 one today and
          // the list read as today's when it was not.
          orderBy: [{ date: "asc" }, { time: "asc" }],
          take: 20,
        })
      );
      break;
    case "LAB":
      rows = await prisma.labSample.findMany({
        where: { status: { not: "sent_to_patient" }, labId: scopeId, deletedAt: null },
        orderBy: { createdAt: "desc" },
        take: 20,
      });
      break;
    case "PHARMACY":
      rows = await withPatients(
        await prisma.prescription.findMany({
          // A cancelled prescription (#25) is no longer a task.
          where: { status: { notIn: ["delivered", "cancelled", "returned"] }, pharmacyId: scopeId, deletedAt: null },
          // The order carries the contact details as given at booking; a
          // prescription written in clinic has no order, hence `withPatients`.
          include: { order: { select: { orderNumber: true, patientName: true } } },
          orderBy: { createdAt: "desc" },
          take: 20,
        })
      );
      break;
    case "RADIOLOGY":
      rows = await withStudyPatient(
        await prisma.radiologyRequest.findMany({
          where: { status: { not: "sent_to_doctor" }, centerId: scopeId, deletedAt: null },
          include: { order: { select: { patientName: true } }, prescription: { select: { patientId: true } } },
          orderBy: { createdAt: "desc" },
          take: 20,
        })
      );
      break;
    case "NURSE":
    case "DRIVER": {
      // The two open tabs of زياراتي / رحلاتي, by the same rule. Read straight
      // from the orders, this listed cancelled jobs and ones the call centre had
      // not sent yet, and printed an address before «موافق».
      const [waiting, current] = await Promise.all([
        listFieldWork(identity, "incoming"),
        listFieldWork(identity, "current"),
      ]);
      rows = [
        ...waiting.map((r) => ({ ...r, status: "AWAITING_YES", address: null })),
        ...current,
      ].slice(0, 20);
      break;
    }
    default:
      // OPERATIONS and SUPER_ADMIN legitimately see the whole queue.
      rows = await prisma.order.findMany({
        where: { status: { notIn: ["COMPLETED", "CANCELLED"] }, deletedAt: null, createdAt: { gte: today } },
        orderBy: { createdAt: "desc" },
        take: 20,
      });
  }

  return ok(shapeTaskRows(identity.role, rows), { requestId });
});
