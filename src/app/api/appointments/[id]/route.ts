import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { APPOINTMENT_ROLES, AuthError, ROLES, isPlatformRole, withAuth } from "@/lib/api-auth";
import type { Identity } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { nonEmpty, parseBody } from "@/lib/validation";
import { slotInstant } from "@/lib/doctor-slots";
import { SLOT_TAKEN, SlotError, assertBookable, lockDoctor, slotNote, slotTaken } from "@/server/services/appointments";
import { appointmentChanged } from "@/server/services/patient-notices";
import { cancelLinkedOrder } from "@/server/services/linked-orders";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Is this caller a party to this appointment?
 *
 * The parties are its patient, its doctor, and the platform roles who dispatch.
 * Only the patient half was checked, so any doctor could read, edit and delete
 * any other doctor's appointment by id — including rescheduling it.
 */
function isPartyTo(
  appointment: { patientId: string; doctorId: string },
  identity: Identity
): boolean {
  if (isPlatformRole(identity.role)) return true;
  if (identity.role === "PATIENT") return appointment.patientId === identity.userId;
  return Boolean(identity.doctorProfileId) && appointment.doctorId === identity.doctorProfileId;
}

const appointmentStatus = z.enum(["scheduled", "completed", "cancelled", "no_show"], {
  message: "حالة غير صالحة",
});
const appointmentType = z.enum(["IN_PERSON", "ONLINE", "HOME_VISIT", "SURGERY"], {
  message: "نوع الموعد غير صالح",
});

// The body was spread into update, so the client could set `price` (and
// doctorId / patientId). All three are deliberately absent: `price` is
// server-controlled, and a booking cannot be moved to another doctor or patient.
// `.strict()` makes an unknown key (including `price`) a 400.
const updateAppointmentSchema = z
  .object({
    type: appointmentType.optional(),
    date: z
      .union([z.string(), z.number()], { message: "التاريخ غير صالح" })
      .pipe(z.coerce.date({ message: "التاريخ غير صالح" }))
      .optional(),
    time: nonEmpty.optional(),
    status: appointmentStatus.optional(),
    notes: z.string().optional(),
    complexId: nonEmpty.optional(),
  })
  .strict();

// GET /api/appointments/[id]
export const GET = withAuth<Ctx>({ roles: APPOINTMENT_ROLES }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;

  const appointment = await prisma.appointment.findUnique({
    where: { id },
    include: { doctor: true },
  });
  if (!appointment) {
    return fail(ErrorCode.NOT_FOUND, 404, "الموعد غير موجود", { requestId });
  }

  // Authentication alone would let any signed-up patient read every booking —
  // and, before `appointmentScope`, let any doctor read another doctor's.
  if (!isPartyTo(appointment, identity)) {
    throw new AuthError(403, "ليس لديك صلاحية");
  }

  return ok(appointment, { requestId });
});

// PATCH /api/appointments/[id] — Update an appointment.
export const PATCH = withAuth<Ctx>({ roles: APPOINTMENT_ROLES }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;

  const input = await parseBody(req, updateAppointmentSchema);

  const existing = await prisma.appointment.findUnique({
    where: { id },
    select: {
      id: true, patientId: true, doctorId: true, date: true, time: true, status: true, type: true, orderId: true,
    },
  });
  if (!existing) {
    return fail(ErrorCode.NOT_FOUND, 404, "الموعد غير موجود", { requestId });
  }
  if (!isPartyTo(existing, identity)) {
    throw new AuthError(403, "ليس لديك صلاحية");
  }

  // A patient may move their visit, and nothing else. `status` was open to
  // them, so a patient could mark a visit completed that never happened.
  // Cancelling has its own route, which also gives the money back.
  const byPatient = identity.role === "PATIENT";
  if (byPatient) {
    const allowed = new Set(["date", "time"]);
    if (Object.entries(input).some(([k, v]) => v !== undefined && !allowed.has(k))) {
      throw new AuthError(403, "يمكنك تغيير وقت الموعد فقط");
    }
    const at = slotInstant(existing.date, existing.time) ?? existing.date;
    if (existing.status !== "scheduled" || at.getTime() <= Date.now()) {
      return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "لا يمكن تغيير موعد انتهى أو أُلغي", { requestId });
    }
    try {
      await assertBookable({
        doctorId: existing.doctorId,
        type: existing.type,
        source: null,
        date: input.date ?? existing.date,
        time: input.time ?? existing.time,
      });
    } catch (error) {
      if (!(error instanceof SlotError)) throw error;
      return fail(ErrorCode.BUSINESS_RULE_VIOLATION, error.status, error.message, { requestId });
    }
  }

  // Its order was cancelled and refunded with it; reviving the visit alone would
  // hold the doctor's time for a call nobody has paid for.
  if (existing.orderId && existing.status === "cancelled" && input.status === "scheduled") {
    return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "أُلغي هذا الموعد واسترجع المريض المبلغ — يُحجز من جديد", {
      requestId,
    });
  }

  // #45 — a reschedule must not land on a slot someone else holds. Same
  // per-doctor lock as booking, so the check and the move cannot be split by
  // another patient's booking.
  const date = input.date ?? existing.date;
  const time = input.time ?? existing.time;
  const status = input.status ?? existing.status;
  const moving = input.date !== undefined || input.time !== undefined || (input.status === "scheduled" && existing.status !== "scheduled");

  const appointment = await prisma.$transaction(async (tx) => {
    if (moving && status === "scheduled") {
      await lockDoctor(tx, existing.doctorId);
      if (await slotTaken(tx, { doctorId: existing.doctorId, date, time, exceptId: id })) return null;
      // The order that paid for it tells dispatch when the patient is expected.
      if (existing.orderId) {
        await tx.order.update({ where: { id: existing.orderId }, data: { notes: slotNote(date, time) } });
      }
    }
    // Explicit allow-list — `undefined` leaves a column untouched in Prisma.
    return tx.appointment.update({
      where: { id },
      data: {
        type: input.type,
        // The visit's own instant, so every list can sort and compare by it.
        date: input.date !== undefined || input.time !== undefined ? (slotInstant(date, time) ?? date) : undefined,
        time: input.time,
        status: input.status,
        notes: input.notes,
        complexId: input.complexId,
      },
    });
  });
  if (!appointment) {
    return fail(ErrorCode.DUPLICATE_RESOURCE, 409, SLOT_TAKEN, { requestId });
  }

  // What happened is told to the patient — whoever did it.
  if (input.status === "cancelled" && existing.status !== "cancelled") {
    // A call paid from the wallet: the order goes too, and the money comes back.
    // The order's own notice covers it, refund and all.
    const viaOrder = await cancelLinkedOrder(existing.orderId, identity.userId, "ألغى الطبيب الموعد");
    if (!viaOrder) await appointmentChanged(id, "CANCELLED");
  } else if (input.status === "completed" && existing.status !== "completed") {
    await appointmentChanged(id, "COMPLETED");
  } else if (moving && status === "scheduled") {
    await appointmentChanged(id, "MOVED");
  }

  return ok(appointment, { requestId });
});

// DELETE /api/appointments/[id] — remove an appointment entered by mistake.
//
// Platform staff only, and the row is kept. It was open to the patient and the
// doctor and really deleted: a visit, its accepted fee and its voucher gone
// with no trace. Cancelling is what they want, and has its own route.
export const DELETE = withAuth<Ctx>(
  { roles: ROLES.OPERATIONS },
  async (req, { params }, identity) => {
    const requestId = req.headers.get("x-request-id") ?? undefined;
    const { id } = await params;

    const existing = await prisma.appointment.findUnique({
      where: { id },
      select: { id: true, patientId: true, doctorId: true },
    });
    if (!existing) {
      return fail(ErrorCode.NOT_FOUND, 404, "الموعد غير موجود", { requestId });
    }
    // This route once deleted any appointment by id with no authentication at
    // all. Both parties are checked now, not just the patient.
    if (!isPartyTo(existing, identity)) {
      throw new AuthError(403, "ليس لديك صلاحية");
    }

    await prisma.appointment.update({ where: { id }, data: { deletedAt: new Date() } });

    return ok({ message: "تم حذف الموعد" }, { requestId });
  }
);
