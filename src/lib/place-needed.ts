import type { ValidationIssue } from "@/lib/api-response";

/** The least that is an address, as the booking drawer asks it. */
const MIN_ADDRESS = 3;

/**
 * What is still missing from where a job is to be done — the same answers the
 * web forms insist on, so an app's request cannot send a nurse or a driver
 * nowhere. Named by field, for the form to point at.
 */
export function missingPlace(
  place: { governorateId?: string | null; area?: string | null; address?: string | null },
  needs: readonly ("governorateId" | "area" | "address")[]
): ValidationIssue[] {
  const ask = (field: string, message: string) => ({ field, code: "required", message });
  return needs.flatMap((field) => {
    const given = place[field]?.trim() ?? "";
    if (field === "address") return given.length >= MIN_ADDRESS ? [] : [ask(field, "اكتب العنوان بالتفصيل")];
    if (given) return [];
    return [ask(field, field === "area" ? "اكتب المنطقة" : "اختر المحافظة")];
  });
}
