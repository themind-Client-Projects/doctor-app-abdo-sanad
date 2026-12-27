/**
 * The shape of a reply, read from replies the server really sent.
 *
 * A field missing from one sample is optional, and one that was null in some is
 * nullable. A field that was null in all of them is marked `unknown` instead of
 * guessed at; `known-fields.ts` finds its type elsewhere.
 */
export type JsonSchema = Record<string, unknown>;

const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function inferSchema(values: unknown[]): JsonSchema {
  const present = values.filter((v) => v !== null && v !== undefined);
  if (present.length === 0) return { unknown: true, nullable: true };

  const kinds = new Set(present.map((v) => (Array.isArray(v) ? "array" : typeof v)));
  if (kinds.size > 1) return { description: `One of: ${[...kinds].join(", ")}` };

  const [kind] = kinds;
  const nullable = values.some((v) => v === null);
  const type = nullable ? [kind, "null"] : kind;

  if (kind === "array") return { type, items: itemSchema((present as unknown[][]).flat()) };
  if (kind === "object") return { type, ...objectSchema(present as Record<string, unknown>[]) };
  if (kind === "string") return { type, ...stringFormat(present as string[]) };
  return { type };
}

const itemSchema = (items: unknown[]): JsonSchema =>
  items.length > 0 ? inferSchema(items) : { unknown: true };

function objectSchema(objects: Record<string, unknown>[]): JsonSchema {
  const keys = [...new Set(objects.flatMap(Object.keys))];
  const required = keys.filter((k) => objects.every((o) => k in o));
  return {
    properties: Object.fromEntries(keys.map((k) => [k, inferSchema(objects.filter((o) => k in o).map((o) => o[k]))])),
    ...(required.length > 0 ? { required } : {}),
  };
}

function stringFormat(values: string[]): JsonSchema {
  if (values.every((v) => DATE_TIME.test(v))) return { format: "date-time" };
  if (values.every((v) => DATE.test(v))) return { format: "date" };
  return {};
}

/** Never written to a file: a sample shows the field, not a usable value. */
const SECRET_FIELDS = new Set(["accessToken", "refreshToken"]);

/** A reply short enough to read: two of each list, no long text, no secret. */
export function toExample(value: unknown): unknown {
  if (Array.isArray(value)) return value.slice(0, 2).map(toExample);
  if (typeof value === "string") return value.length > 160 ? `${value.slice(0, 160)}…` : value;
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, SECRET_FIELDS.has(k) ? "…" : toExample(v)])
  );
}
