/**
 * An object with its keys in one order. Postgres returns a Json column's keys in
 * an order of its own, so comparing it with what the form sent called two equal
 * schedules a change — and wrote it in the owner's log.
 */
export function sortedJson<T>(value: T): T {
  if (value === null || typeof value !== "object" || Array.isArray(value) || value instanceof Date) return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) as T;
}
