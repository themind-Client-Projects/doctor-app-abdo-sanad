import type { Prisma } from "@prisma/client";
import { TX_OPTIONS, prisma } from "@/lib/prisma";
import type { Identity } from "@/lib/api-auth";
import { CALL_STAGES, callNext, stageVerdict } from "@/lib/clinical-stages";
import { startOfBaghdadDay, startOfBaghdadDayOffset } from "@/lib/time";
import { logAction } from "@/server/services/audit";
import { withPatients } from "@/server/services/patient-contacts";
import { appointmentChanged } from "@/server/services/patient-notices";

/**
 * إدارة سند — the online consultations patients really booked.
 *
 * The screen read `SanadSession`, which only the seed ever wrote: a patient
 * could book and pay for a call and the employee whose job is to connect it
 * never saw it. A call is an ONLINE `Appointment`; its stage lives there too.
 */

export const CALL_STAGE_KEYS = ["waiting", "calling", "in_session", "ended"] as const;
export type CallStage = (typeof CALL_STAGE_KEYS)[number];
export const CALL_DAYS = ["today", "upcoming", "past"] as const;

/** An online visit that is still a booking. */
export const ONLINE_CALL = { type: "ONLINE", deletedAt: null } as const satisfies Prisma.AppointmentWhereInput;

/** The visit's own ending wins: a doctor may finish it from their book. */
export const callStageOf = (a: { status: string; callStage: string | null }): CallStage =>
  a.status !== "scheduled" ? "ended" : ((a.callStage as CallStage | null) ?? "waiting");

export const stageWhere = (stage: CallStage): Prisma.AppointmentWhereInput =>
  stage === "ended"
    ? { status: { not: "scheduled" } }
    : stage === "waiting"
      ? { status: "scheduled", OR: [{ callStage: null }, { callStage: "waiting" }] }
      : { status: "scheduled", callStage: stage };

export function dayWhere(day: (typeof CALL_DAYS)[number], now = new Date()): Prisma.AppointmentWhereInput {
  const today = startOfBaghdadDay(now);
  const tomorrow = startOfBaghdadDayOffset(-1, now);
  if (day === "today") return { date: { gte: today, lt: tomorrow } };
  return { date: day === "upcoming" ? { gte: tomorrow } : { lt: today } };
}

export const CALL_SELECT = {
  id: true,
  patientId: true,
  doctorId: true,
  date: true,
  time: true,
  status: true,
  createdAt: true,
  callStage: true,
  callStartedAt: true,
  callEndedAt: true,
  doctor: {
    select: {
      user: { select: { name: true, phone: true, lastSeenAt: true } },
      specialty: { select: { name: true } },
    },
  },
  order: { select: { orderNumber: true, status: true, paymentStatus: true } },
} as const satisfies Prisma.AppointmentSelect;

type Row = Prisma.AppointmentGetPayload<{ select: typeof CALL_SELECT }>;

/** `lastSeenAt` is written at most once a minute per person. */
const ONLINE_MS = 5 * 60 * 1000;

export async function presentCalls(rows: Row[], now = new Date()) {
  const busy = new Set(
    (
      await prisma.appointment.findMany({
        where: { ...ONLINE_CALL, status: "scheduled", callStage: "in_session", doctorId: { in: [...new Set(rows.map((r) => r.doctorId))] } },
        select: { doctorId: true },
      })
    ).map((a) => a.doctorId)
  );
  return (await withPatients(rows)).map(({ doctor, callStage, ...r }) => {
    const seen = doctor.user.lastSeenAt;
    const stage = callStageOf({ status: r.status, callStage });
    return {
      ...r,
      stage,
      next: callNext(stage),
      doctor: { name: doctor.user.name, phone: doctor.user.phone, specialty: doctor.specialty?.name ?? null },
      /** «حالة الطبيب» — in a call now, on the dashboard now, or when last. */
      doctorState: busy.has(r.doctorId) ? "busy" : seen && now.getTime() - seen.getTime() < ONLINE_MS ? "online" : "offline",
      doctorLastSeen: seen,
    };
  });
}

export class CallError extends Error {
  constructor(
    readonly status: 404 | 409 | 422,
    message: string
  ) {
    super(message);
    this.name = "CallError";
  }
}

/**
 * One stage forward. «انتهت الجلسة» completes the visit, so the patient's
 * booking says so. The order that paid for it is not completed here: its cash
 * and its shares belong to the orders side.
 */
export async function moveCall(identity: Identity, id: string, to: CallStage, now = new Date()) {
  const row = await prisma.appointment.findFirst({
    where: { id, ...ONLINE_CALL },
    select: { status: true, callStage: true, patientId: true },
  });
  if (!row) throw new CallError(404, "الاستشارة غير موجودة");
  if (row.status === "cancelled") throw new CallError(409, "أُلغي هذا الموعد");
  const stage = callStageOf(row);
  const v = stageVerdict(to, stage, callNext(stage), CALL_STAGES);
  if (!v.ok) throw new CallError(v.status, v.reason);

  const data = await prisma.$transaction(async (tx) => {
    const n = await tx.appointment.updateMany({
      where: { id, status: "scheduled", callStage: row.callStage },
      data: {
        callStage: to,
        ...(to === "in_session" ? { callStartedAt: now } : {}),
        ...(to === "ended" ? { callEndedAt: now, status: "completed" } : {}),
      },
    });
    if (n.count === 0) throw new CallError(409, "تغيّرت هذه الاستشارة للتو — حُدّثت القائمة، أعد المحاولة");
    const patient = await tx.user.findUnique({ where: { id: row.patientId }, select: { name: true } });
    await logAction(
      {
        userId: identity.userId,
        action: `نقل استشارة أونلاين إلى «${CALL_STAGES.find((s) => s.key === to)!.label}»`,
        entityType: "online_call",
        entityId: id,
        subject: patient?.name,
      },
      tx
    );
    return tx.appointment.findUniqueOrThrow({ where: { id }, select: CALL_SELECT });
  }, TX_OPTIONS);
  if (to === "ended") await appointmentChanged(id, "COMPLETED");
  const [shown] = await presentCalls([data], now);
  return shown;
}
