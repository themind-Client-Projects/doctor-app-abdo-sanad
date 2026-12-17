import type { OrderSource, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { PricingError, quoteService } from "@/server/services/pricing";

/** Which priced service an appointment of each type is. */
export const SERVICE_FOR_APPOINTMENT_TYPE = {
  IN_PERSON: "IN_PERSON_CONSULT",
  ONLINE: "ONLINE_CONSULT",
  HOME_VISIT: "HOME_VISIT",
  SURGERY: "SURGERY",
} as const;
export type AppointmentType = keyof typeof SERVICE_FOR_APPOINTMENT_TYPE;

/**
 * The fee for an appointment — what the booking drawer shows for the patient
 * to accept (#43), and what the booking records. One function for both, so
 * the two cannot differ.
 *
 * They did: the drawer showed the listing's price (no standing discount, no
 * offer, no membership) while the booking quoted with those and, missing the
 * storefront, always at the DIRECT price — a سند booking was priced as if made
 * outside سند, its سند-only offer never applied.
 *
 * `null` when the service has no price configured: there is no fee to accept.
 */
export async function appointmentFee(params: {
  doctorId: string;
  type: AppointmentType;
  patientId: string | null;
  source?: OrderSource;
}): Promise<{ price: Prisma.Decimal | null; partnerId: string | null } | null> {
  const doctor = await prisma.doctorProfile.findUnique({
    where: { id: params.doctorId },
    select: { user: { select: { partner: { select: { id: true } } } } },
  });
  if (!doctor) return null;
  const partnerId = doctor.user.partner?.id ?? null;
  try {
    const quote = await quoteService({
      serviceType: SERVICE_FOR_APPOINTMENT_TYPE[params.type],
      source: params.source ?? "DIRECT",
      partnerId,
      userId: params.patientId,
    });
    return { price: quote.totalAmount, partnerId };
  } catch (error) {
    if (error instanceof PricingError && error.code === "NO_PRICE") return { price: null, partnerId };
    throw error;
  }
}
