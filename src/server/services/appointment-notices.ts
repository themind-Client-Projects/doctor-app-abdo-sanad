import { prisma } from "@/lib/prisma";
import { baghdadDayKey } from "@/lib/time";
import { notifyPatient } from "./patient-notices";

/**
 * What the doctor is told about their own book, and the two outcomes the
 * patient was never told about.
 *
 * `appointmentChanged` writes to the patient alone: a patient booked, moved or
 * cancelled and nothing reached the doctor whose hour it was. In-app rows only,
 * and never failing the change they report.
 */

const DOCTOR_TITLES = {
  BOOKED: "حجز موعد جديد لديك",
  MOVED: "تغيّر وقت موعد لديك",
  CANCELLED: "أُلغي موعد لديك",
} as const;

const TYPE_LABELS: Record<string, string> = {
  IN_PERSON: "حضوري",
  ONLINE: "أونلاين",
  HOME_VISIT: "زيارة منزلية",
  SURGERY: "عملية",
};

async function load(id: string) {
  return prisma.appointment.findUnique({
    where: { id },
    select: {
      patientId: true,
      date: true,
      time: true,
      type: true,
      doctor: { select: { userId: true, user: { select: { name: true } } } },
    },
  });
}

const quietly = async (run: () => Promise<void>) => {
  try {
    await run();
  } catch (error) {
    console.error("[appointments] notice", error instanceof Error ? error.message : error);
  }
};

/** Someone other than the doctor booked, moved or cancelled a visit of theirs. */
export async function tellDoctor(appointmentId: string, event: keyof typeof DOCTOR_TITLES) {
  await quietly(async () => {
    const a = await load(appointmentId);
    if (!a) return;
    const patient = await prisma.user.findUnique({ where: { id: a.patientId }, select: { name: true } });
    await notifyPatient(a.doctor.userId, {
      title: DOCTOR_TITLES[event],
      body: [patient?.name, TYPE_LABELS[a.type], `${baghdadDayKey(a.date)} ${a.time}`].filter(Boolean).join(" — "),
      type: "appointment",
    });
  });
}

const PATIENT_TITLES = {
  NO_SHOW: "سُجّل عدم حضورك لموعدك",
  REOPENED: "صُحّحت حالة موعدك — الموعد قائم",
} as const;

/** Recorded as missed, or an outcome pressed by mistake taken back. */
export async function tellPatient(appointmentId: string, event: keyof typeof PATIENT_TITLES) {
  await quietly(async () => {
    const a = await load(appointmentId);
    if (!a) return;
    await notifyPatient(a.patientId, {
      title: PATIENT_TITLES[event],
      body: [a.doctor.user.name, `${baghdadDayKey(a.date)} ${a.time}`].filter(Boolean).join(" — "),
      type: "appointment",
    });
  });
}
