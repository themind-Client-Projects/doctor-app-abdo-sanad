/** A JSON Schema, as OpenAPI 3.1 carries it. */
export type JsonSchema = Record<string, unknown>;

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

/**
 * Where a reply the server really sent differs from the documented one.
 *
 * Both ways: a value the document forbids, and a field it does not mention. The
 * first breaks the app's generated client, the second hides something from its
 * developer.
 */
export function mismatches(schema: JsonSchema, value: unknown, at = ""): string[] {
  if (schema.anyOf) {
    const each = (schema.anyOf as JsonSchema[]).map((s) => mismatches(s, value, at));
    return each.some((m) => m.length === 0) ? [] : each[0];
  }
  const types = [schema.type].flat().filter(Boolean) as string[];
  if (types.length === 0) return [];
  if (value === null) return types.includes("null") ? [] : [`${at} is null`];

  const kind = Array.isArray(value) ? "array" : typeof value;
  if (!types.includes(kind) && !(kind === "number" && types.includes("integer"))) return [`${at} is ${kind}, not ${types.join(" or ")}`];
  if (schema.enum && !(schema.enum as unknown[]).includes(value)) return [`${at} is ${JSON.stringify(value)}, not in its list`];
  if (kind === "array") return (value as unknown[]).flatMap((v) => mismatches(schema.items as JsonSchema, v, `${at}[]`));
  if (kind !== "object") return [];

  const properties = (schema.properties ?? {}) as Record<string, JsonSchema | undefined>;
  const others = schema.additionalProperties as JsonSchema | boolean | undefined;
  const absent = ((schema.required ?? []) as string[]).filter((k) => !(k in (value as object))).map((k) => `${at}.${k} is absent`);
  return absent.concat(
    Object.entries(value as object).flatMap(([k, v]) => {
      const its = properties[k] ?? others;
      if (its === true) return [];
      return its ? mismatches(its, v, `${at}.${k}`) : [`${at}.${k} is not documented`];
    })
  );
}
