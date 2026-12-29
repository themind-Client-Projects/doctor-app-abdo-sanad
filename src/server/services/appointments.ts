import type { OrderSource, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { SLOT_MINUTES, freeSlots, minutesOf } from "@/lib/doctor-slots";
import { baghdadDayKey, startOfBaghdadDay } from "@/lib/time";
import { SERVICE_FOR_APPOINTMENT_TYPE, type AppointmentType } from "@/server/services/appointment-quote";
import { sellsIn } from "@/server/services/channel-pool";

/**
 * Holding a doctor's time.
 *
 * `POST /api/appointments` checked only that the doctor existed: it took a
 * suspended doctor, a service they had switched off, an hour outside their
 * working day and a date already gone. And an online consultation paid from the
 * wallet held no time at all — its slot was a sentence in the order's notes.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export class SlotError extends Error {
  constructor(
    readonly status: 404 | 409 | 422,
    message: string
  ) {
    super(message);
    this.name = "SlotError";
  }
}

/**
 * May a PATIENT book this doctor, for this, then? The same rule the directory
 * lists by, plus the doctor's own hours. Staff are not held to it: the desk may
 * squeeze someone in.
 *
 * `source: null` skips the storefront — a reschedule stays with a doctor the
 * patient already has.
 */
export async function assertBookable(params: {
  doctorId: string;
  type: AppointmentType;
  source: OrderSource | null;
  date: Date;
  time: string;
  now?: Date;
}) {
  const now = params.now ?? new Date();
  const doctor = await prisma.doctorProfile.findUnique({
    where: { id: params.doctorId },
    select: {
      schedules: {
        where: { isActive: true },
        select: { dayOfWeek: true, startTime: true, endTime: true },
      },
      user: { select: { isActive: true, deletedAt: true, partner: { select: { id: true } } } },
    },
  });
  if (!doctor) throw new SlotError(404, "الطبيب غير موجود");

  const live =
    doctor.user.isActive && !doctor.user.deletedAt && doctor.user.partner
      ? await prisma.partner.findFirst({
          where: {
            id: doctor.user.partner.id,
            status: "ACTIVE",
            deletedAt: null,
            serviceConfigs: {
              some: {
                serviceType: SERVICE_FOR_APPOINTMENT_TYPE[params.type],
                status: { in: ["ACTIVE", "REACTIVATED"] },
              },
            },
            ...(params.source ? { AND: [sellsIn(params.source)] } : {}),
          },
          select: { id: true },
        })
      : null;
  if (!live) throw new SlotError(422, "الطبيب غير متاح لهذا الحجز حالياً");

  // Taken slots are the lock's business (`slotTaken`), so none are passed here.
  if (!freeSlots(doctor.schedules, [], baghdadDayKey(params.date), now).includes(params.time)) {
    throw new SlotError(422, "هذا الوقت خارج أوقات دوام الطبيب أو انقضى — اختر وقتاً آخر");
  }
}

/** Serialise bookings on one doctor, so a check and its insert are one step. */
export async function lockDoctor(tx: Prisma.TransactionClient, doctorId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"appointment:" + doctorId}))`;
}

/** Does someone else hold this time? Call under `lockDoctor`. */
export async function slotTaken(
  tx: Prisma.TransactionClient,
  params: { doctorId: string; date: Date; time: string; exceptId?: string }
): Promise<boolean> {
  const dayStart = startOfBaghdadDay(params.date);
  const held = await tx.appointment.findMany({
    where: {
      ...(params.exceptId ? { id: { not: params.exceptId } } : {}),
      doctorId: params.doctorId,
      date: { gte: dayStart, lt: new Date(dayStart.getTime() + DAY_MS) },
      status: "scheduled",
      deletedAt: null,
    },
    select: { time: true },
  });
  const wanted = minutesOf(params.time);
  return held.some((h) => {
    const m = minutesOf(h.time);
    if (m === null || wanted === null) return h.time === params.time;
    return Math.abs(m - wanted) < SLOT_MINUTES;
  });
}

export const SLOT_TAKEN = "هذا الموعد محجوز — اختر وقتاً آخر";

/** The line on an order that tells dispatch when the patient is expected. */
export function slotNote(date: Date, time: string): string {
  return `موعد مطلوب: ${baghdadDayKey(date)} ${time}`;
}

/**
 * The notes of an order whose visit has moved: the new time in place of the old
 * one, and what the patient or the call centre wrote after it kept — «ضعيفة
 * السمع، اتصل بابنها» was erased by moving the visit an hour.
 */
export function moveSlotNote(
  notes: string | null,
  from: { date: Date; time: string },
  to: { date: Date; time: string }
): string {
  const before = slotNote(from.date, from.time);
  const written = notes?.startsWith(before) ? notes.slice(before.length).replace(/^ — /, "") : notes;
  return [slotNote(to.date, to.time), written].filter(Boolean).join(" — ");
}
