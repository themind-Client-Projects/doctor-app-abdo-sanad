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
