import type { OrderSource, Prisma } from "@prisma/client";
import { LIVE_SERVICE_STATUSES } from "@/lib/labels";

/**
 * Which partners a storefront sells — the one definition every list uses.
 *
 * DIRECT and SANAD are opt-in: a non-suspended `PartnerChannel` row. COMPLEX is
 * a consequence of BELONGING to a complex: a member with `complexId` and no
 * COMPLEX row was missing from their own complex's page, because the row is
 * written at onboarding only and the partner form never knew about it. A
 * member whose COMPLEX row IS there and suspended stays out — that is an
 * administrator's decision, not a missing row.
 */
export function sellsIn(channel: OrderSource): Prisma.PartnerWhereInput {
  const listed: Prisma.PartnerWhereInput = {
    channels: { some: { channel, status: { not: "SUSPENDED" } } },
  };
  if (channel !== "COMPLEX") return listed;
  return {
    OR: [listed, { complexId: { not: null }, channels: { none: { channel: "COMPLEX" } } }],
  };
}

/**
 * A doctor a patient can actually book in this storefront, for this kind of
 * consultation: live account, live partner, sold here, and the service on.
 *
 * Shared by the doctor list and the storefront's per-specialty counts, so a
 * suggestion to search a specialty cannot lead to an empty list.
 */
export function bookableDoctor(
  channel: OrderSource,
  service: "IN_PERSON_CONSULT" | "ONLINE_CONSULT" = "IN_PERSON_CONSULT"
): Prisma.DoctorProfileWhereInput {
  return {
    user: {
      isActive: true,
      deletedAt: null,
      partner: {
        status: "ACTIVE",
        deletedAt: null,
        AND: [sellsIn(channel)],
        serviceConfigs: {
          some: { serviceType: service, status: { in: [...LIVE_SERVICE_STATUSES] } },
        },
      },
    },
  };
}
