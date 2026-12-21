import { prisma } from "@/lib/prisma";
import type { DayHours } from "@/lib/doctor-hours";

/**
 * Reading and replacing a doctor's week. `doctorId` is a `DoctorProfile.id` —
 * the admin route used to pass the `Partner.id` from its URL here, which
 * matches no schedule row at all, so no doctor's hours could be seen or set.
 */

export function readDoctorHours(doctorId: string): Promise<DayHours[]> {
  return prisma.doctorSchedule.findMany({
    where: { doctorId, isActive: true },
    orderBy: { dayOfWeek: "asc" },
    select: { dayOfWeek: true, startTime: true, endTime: true },
  });
}

/** Replace the whole week. One transaction: a failed insert keeps the old hours. */
export async function replaceDoctorHours(doctorId: string, rows: DayHours[]): Promise<DayHours[]> {
  await prisma.$transaction([
    prisma.doctorSchedule.deleteMany({ where: { doctorId } }),
    prisma.doctorSchedule.createMany({ data: rows.map((r) => ({ ...r, doctorId })) }),
  ]);
  return readDoctorHours(doctorId);
}
