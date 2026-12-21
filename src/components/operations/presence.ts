/** An employee's status, as colleagues and the header show it. */
export const PRESENCE = {
  AVAILABLE: { label: "متاح", dot: "bg-emerald-500" },
  BUSY: { label: "مشغول", dot: "bg-red-500" },
  ON_BREAK: { label: "استراحة", dot: "bg-amber-500" },
  /** Never chosen: no screen of theirs has been open for a while. */
  ABSENT: { label: "غير متواجد", dot: "bg-slate-400" },
} as const;
export type PresenceKey = keyof typeof PRESENCE;

/** The three an employee sets. */
export const CHOICES = ["AVAILABLE", "BUSY", "ON_BREAK"] as const satisfies readonly PresenceKey[];
