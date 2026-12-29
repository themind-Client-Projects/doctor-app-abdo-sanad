import { z } from "zod";
import { paginationSchema } from "@/lib/validation";
import type { JsonSchema } from "./infer";

/**
 * A Zod schema as the document shows it.
 *
 * Dates are the one thing JSON cannot carry as themselves: every route coerces
 * them from an ISO string, so that is what a client is told to send.
 */
function convert(schema: z.ZodType, io: "input" | "output"): JsonSchema {
  const out = z.toJSONSchema(schema, {
    io,
    unrepresentable: "any",
    override: ({ zodSchema, jsonSchema }) => {
      if (zodSchema._zod.def.type === "date") Object.assign(jsonSchema, { type: "string", format: "date-time" });
    },
  }) as JsonSchema;
  // OpenAPI 3.1 carries its own dialect; a nested `$schema` confuses Postman.
  delete out.$schema;
  return out;
}

export const bodySchema = (schema: z.ZodType, without: readonly string[] = []): JsonSchema => {
  const out = convert(schema, "input");
  const properties = out.properties as Record<string, unknown> | undefined;
  if (!properties || without.length === 0) return out;
  return {
    ...out,
    properties: Object.fromEntries(Object.entries(properties).filter(([name]) => !without.includes(name))),
  };
};

/**
 * Query parameters, one per property.
 *
 * Read from the OUTPUT side, where a `preprocess` or a `coerce` has a type to
 * show; whether one is required is the input side's to say, except that a value
 * with a default may always be left out. `page` and `pageSize` are the web's
 * older paging: an app is given `cursor` and `limit` only.
 */
export function queryParameters(schema: z.ZodType) {
  const { properties = {} } = convert(schema, "output") as { properties?: Record<string, JsonSchema> };
  const { required = [] } = convert(schema, "input") as { required?: string[] };
  const published = Object.entries(properties).filter(([name]) => !(name in paginationSchema.shape));
  return published.map(([name, property]) => ({
    name,
    in: "query",
    required: required.includes(name) && !("default" in property),
    // A value read by hand has no type of its own; in an address it is text.
    schema: Object.keys(property).length > 0 ? property : { type: "string" },
  }));
}
