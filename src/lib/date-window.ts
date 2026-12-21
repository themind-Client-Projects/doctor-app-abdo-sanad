import { baghdadDayKey } from "@/lib/time";

/**
 * A run of whole Baghdad days, for an offer or an ad.
 *
 * `new Date("2026-12-31")` is midnight UTC, so an offer «until the 31st» died
 * at 03:00 that morning — and one for today only was over before it was saved.
 * The first day counts from its first minute, the last to its last second.
 *
 * The offset is written out so the admin's own timezone does not move the
 * window; Iraq has none of its own to change to (see `src/lib/time.ts`).
 */
export const windowStartIso = (dayKey: string): string =>
  new Date(`${dayKey}T00:00:00+03:00`).toISOString();

export const windowEndIso = (dayKey: string): string =>
  new Date(`${dayKey}T23:59:59+03:00`).toISOString();

/** Back to what `<input type="date">` shows. Round-trips both of the above, and
 *  the midnight-UTC rows saved before them. */
export const dayInputOf = (iso: string | null | undefined): string =>
  iso ? baghdadDayKey(new Date(iso)) : "";

/** Today in Baghdad, plus `days`. */
export const dayInputFromNow = (days = 0, now: Date = new Date()): string =>
  baghdadDayKey(new Date(now.getTime() + days * 86_400_000));
