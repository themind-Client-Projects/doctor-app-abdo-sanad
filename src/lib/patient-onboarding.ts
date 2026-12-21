import type { UserRole } from "@prisma/client";

/**
 * Must this person be asked for their details after signing in?
 *
 * Patients only: the form asks for a governorate so a home visit can be routed.
 * A doctor, a lab or an administrator is never asked, whatever they left blank.
 */
export function needsOnboarding(user: {
  role: UserRole;
  name: string | null;
  phone: string | null;
  governorateId: string | null;
}): boolean {
  if (user.role !== "PATIENT") return false;
  return !(user.name?.trim() && user.phone && user.governorateId);
}
