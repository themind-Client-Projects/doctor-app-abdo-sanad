/**
 * «رمز المتبرع» — the public handle of a donor on the blood-bank list (owner's
 * answer #53): never the phone, never the full name.
 */
export function donorCode(id: string): string {
  return `D-${id.slice(-5).toUpperCase()}`;
}

/** The first word of a name — «رمز/اسم المتبرع» without the family name. */
export function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] ?? "";
}

/** Where a blood request has got to, in the patient's words. */
export const BLOOD_REQUEST_STATUS: Record<string, string> = {
  new: "بانتظار مركز الاتصال",
  // The call centre phones the donors; the app sends them nothing.
  broadcast: "يجري التواصل مع المتبرعين",
  matched: "وُجد متبرع",
  fulfilled: "تم التسليم",
  cancelled: "ملغي",
};

/** A request still being worked on — a second one for the same donor is not new. */
export const OPEN_BLOOD_STATUSES = ["new", "broadcast", "matched"] as const;
