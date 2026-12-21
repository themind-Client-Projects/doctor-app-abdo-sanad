import type { PillTone } from "@/components/data/crud-kit";

/**
 * Where a contract stands. The list looked at `isActive` alone, so a contract
 * past its end date read «فعّال» while settlement was already refusing it.
 */
export type ContractState = "none" | "inactive" | "expired" | "soon" | "active";

export const CONTRACT_STATE_LABELS: Record<ContractState, string> = {
  active: "فعّال",
  soon: "ينتهي خلال ٣٠ يوماً",
  expired: "منتهٍ",
  inactive: "موقوف",
  none: "بلا عقد",
};

export const CONTRACT_STATE_TONES: Record<ContractState, PillTone> = {
  active: "positive",
  soon: "warning",
  expired: "danger",
  inactive: "warning",
  none: "danger",
};

const SOON_MS = 30 * 24 * 60 * 60 * 1000;

export function contractState(
  contract: { isActive: boolean; endDate: string } | null | undefined,
  now = Date.now()
): ContractState {
  if (!contract) return "none";
  const left = new Date(contract.endDate).getTime() - now;
  if (left <= 0) return "expired";
  if (!contract.isActive) return "inactive";
  return left <= SOON_MS ? "soon" : "active";
}
