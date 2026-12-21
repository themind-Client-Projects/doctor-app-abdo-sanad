import type { ServiceTypeKey } from "@/lib/labels";

/**
 * What a patient can book from a provider's card on each browse screen, and
 * whether somebody comes to them for it.
 *
 * A lab's list is «تحاليل مختبرية», but the same lab may also draw blood at
 * home; the card offers whichever of these the provider has switched on.
 */
const BOOKABLE: Partial<Record<ServiceTypeKey, readonly ServiceTypeKey[]>> = {
  LAB_TEST: ["LAB_TEST", "HOME_LAB_TEST", "HOME_BLOOD_DRAW"],
  RADIOLOGY: ["RADIOLOGY"],
  NURSING: ["NURSING"],
  PHYSIOTHERAPY: ["PHYSIOTHERAPY"],
};

/** Served at the patient's own address, so the address is required. */
const AT_HOME: readonly ServiceTypeKey[] = ["HOME_LAB_TEST", "HOME_BLOOD_DRAW", "NURSING"];

export function bookableServices(listed: string, offered: readonly string[]): ServiceTypeKey[] {
  return (BOOKABLE[listed as ServiceTypeKey] ?? []).filter((s) => offered.includes(s));
}

export const isAtHome = (service: string): boolean => (AT_HOME as readonly string[]).includes(service);
