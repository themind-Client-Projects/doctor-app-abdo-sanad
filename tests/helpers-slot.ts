import { prisma } from "@/lib/prisma";
import { SERVICE_FOR_APPOINTMENT_TYPE } from "@/server/services/appointment-quote";
import { sellsIn } from "@/server/services/channel-pool";
import { freeSlots } from "@/lib/doctor-slots";
import { baghdadDayKey } from "@/lib/time";

/**
 * A live doctor with real hours, and free times in the week starting eight days
 * out — what a patient could really book. Null when the seed has none.
 */
export async function bookableDoctor(type: "IN_PERSON" | "ONLINE", source: "DIRECT" | "SANAD" = "DIRECT") {
  const doctor = await prisma.doctorProfile.findFirst({
    where: {
      schedules: { some: { isActive: true } },
      user: {
        isActive: true,
        deletedAt: null,
        partner: {
          status: "ACTIVE",
          deletedAt: null,
          serviceConfigs: {
            some: { serviceType: SERVICE_FOR_APPOINTMENT_TYPE[type], status: { in: ["ACTIVE", "REACTIVATED"] } },
          },
          AND: [sellsIn(source)],
        },
      },
    },
    select: {
      id: true,
      userId: true,
      schedules: { where: { isActive: true }, select: { dayOfWeek: true, startTime: true, endTime: true } },
      appointments: { where: { status: "scheduled", deletedAt: null }, select: { date: true, time: true } },
      user: { select: { partner: { select: { id: true } } } },
    },
  });
  if (!doctor?.user.partner) return null;
  const booked = doctor.appointments.map((a) => ({ day: baghdadDayKey(a.date), time: a.time }));
  for (let i = 8; i < 22; i++) {
    const day = baghdadDayKey(new Date(Date.now() + i * 86_400_000));
    const times = freeSlots(doctor.schedules, booked, day);
    if (times.length >= 4) {
      return { doctorId: doctor.id, userId: doctor.userId, partnerId: doctor.user.partner.id, day, date: `${day}T12:00:00+03:00`, times };
    }
  }
  return null;
}
