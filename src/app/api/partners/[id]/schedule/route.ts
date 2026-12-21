import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { weeklyHoursSchema } from "@/lib/doctor-hours";
import { parseBody } from "@/lib/validation";
import { readDoctorHours, replaceDoctorHours } from "@/server/services/doctor-hours";

type Ctx = { params: Promise<{ id: string }> };

/**
 * A doctor's working hours, set by the administrator.
 *
 * `id` is a `Partner.id`, as everywhere under /api/partners; the hours hang off
 * `DoctorProfile`, reached through the account the two share.
 */
async function doctorOf(partnerId: string): Promise<string | null> {
  const partner = await prisma.partner.findFirst({
    where: { id: partnerId, deletedAt: null, type: "DOCTOR" },
    select: { user: { select: { doctorProfile: { select: { id: true } } } } },
  });
  return partner?.user.doctorProfile?.id ?? null;
}

export const GET = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const doctorId = await doctorOf((await params).id);
  if (!doctorId) return fail(ErrorCode.NOT_FOUND, 404, "ليس طبيباً", { requestId });
  return ok(await readDoctorHours(doctorId), { requestId });
});

// PUT — replace the week. An empty list is allowed: it means no hours.
export const PUT = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { schedules } = await parseBody(req, weeklyHoursSchema);
  const doctorId = await doctorOf((await params).id);
  if (!doctorId) return fail(ErrorCode.NOT_FOUND, 404, "ليس طبيباً", { requestId });
  return ok(await replaceDoctorHours(doctorId, schedules), { requestId });
});
