import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { weeklyHoursSchema } from "@/lib/doctor-hours";
import { parseBody } from "@/lib/validation";
import { readDoctorHours, replaceDoctorHours } from "@/server/services/doctor-hours";

/**
 * The doctor's own working hours. Whose hours comes from the session, never
 * from the request, so no doctor can write another's week.
 */
const mine = (userId: string) =>
  prisma.doctorProfile.findUnique({ where: { userId }, select: { id: true } });

export const GET = withAuth({ roles: ["DOCTOR"] }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const profile = await mine(identity.userId);
  if (!profile) return fail(ErrorCode.NOT_FOUND, 404, "لا يوجد ملف طبيب مرتبط بحسابك", { requestId });
  return ok(await readDoctorHours(profile.id), { requestId });
});

// PUT — replace the week. An empty list is allowed: it means no hours.
export const PUT = withAuth({ roles: ["DOCTOR"] }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { schedules } = await parseBody(req, weeklyHoursSchema);
  const profile = await mine(identity.userId);
  if (!profile) return fail(ErrorCode.NOT_FOUND, 404, "لا يوجد ملف طبيب مرتبط بحسابك", { requestId });
  return ok(await replaceDoctorHours(profile.id, schedules), { requestId });
});
