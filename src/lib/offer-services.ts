import type { ServiceType } from "@prisma/client";

/**
 * Which services a provider may put on offer from «عروضي» (#52) — the services
 * their kind of provider sells. The admin approves every offer anyway; this
 * only keeps a lab from submitting a discount on a surgery.
 */
export const OFFER_SERVICES_BY_ROLE: Record<string, ServiceType[]> = {
  DOCTOR: ["IN_PERSON_CONSULT", "ONLINE_CONSULT"],
  LAB: ["LAB_TEST", "HOME_LAB_TEST", "HOME_BLOOD_DRAW"],
  PHARMACY: ["PHARMACY_DISPENSE", "MEDICINE_DELIVERY"],
  RADIOLOGY: ["RADIOLOGY"],
};

export const OFFER_ROLES = Object.keys(OFFER_SERVICES_BY_ROLE) as ("DOCTOR" | "LAB" | "PHARMACY" | "RADIOLOGY")[];
