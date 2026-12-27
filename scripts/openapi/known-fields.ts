import { Prisma } from "@prisma/client";
import type { JsonSchema } from "./infer";

/**
 * The type of a field that was null, or a list that was empty, in every sample.
 *
 * An app developer cannot model «null in every sample», and a guess would be
 * worse. So the type is looked up, in order: a sample of another operation
 * where the same field had a value; the database column of that name, when every
 * table that has one agrees; and the few below that are neither.
 */

const text: JsonSchema = { type: "string" };
const file: JsonSchema = {
  type: "object",
  properties: {
    id: text,
    purpose: { type: "string", enum: ["PATIENT_FILE", "PROFILE_PHOTO", "LOCATION_PHOTO", "PRICE_LIST"] },
    name: text,
    contentType: { type: "string", enum: ["application/pdf", "image/jpeg", "image/png"] },
    url: { type: "string", description: "`/api/files/{id}` — open it with the token" },
    createdAt: { type: "string", format: "date-time" },
  },
};

/** Computed by a route, so no column and no sample names their type. */
const COMPUTED: Record<string, JsonSchema> = {
  nextCursor: { type: "string", description: "Send it back as `cursor` for the next page" },
  pricingError: text,
  paymentError: text,
  settlementError: text,
  doctorName: text,
  treatingDoctorName: text,
  requestedBy: text,
  partnerName: text,
  nextDraw: { type: "string", format: "date-time" },
  change: { type: "number" },
  discountAmount: { type: "number" },
  photos: { type: "string", description: "`/api/files/{id}`" },
  priceList: { type: "string", description: "`/api/files/{id}`" },
  files: file,
  inPerson: { type: "number" },
  online: { type: "number" },
  whatsapp: { type: "string", description: "International form, ready for `https://wa.me/`" },
  providerIssue: text,
  appointment: { type: "object", properties: { status: { type: "string", enum: ["scheduled", "completed", "cancelled", "no_show"] } } },
  /** The doctor's paper a sample or a scan answers. */
  request: { type: "object", properties: { id: text, summary: text } },
};

const COLUMN: Record<string, JsonSchema> = {
  String: text,
  Boolean: { type: "boolean" },
  Int: { type: "integer" },
  Float: { type: "number" },
  // Every reply carries money as a number.
  Decimal: { type: "number" },
  DateTime: { type: "string", format: "date-time" },
};

function columnTypes(): Map<string, JsonSchema> {
  const enums = new Map(Prisma.dmmf.datamodel.enums.map((e) => [e.name, e.values.map((v) => v.name)]));
  const found = new Map<string, JsonSchema | null>();
  for (const field of Prisma.dmmf.datamodel.models.flatMap((m) => m.fields)) {
    const values = field.kind === "enum" ? enums.get(field.type) : undefined;
    const type = values ? { type: "string", enum: values } : COLUMN[field.type];
    if (!type) continue;
    const before = found.get(field.name);
    const agrees = before === undefined || JSON.stringify(before) === JSON.stringify(type);
    found.set(field.name, agrees ? type : null);
  }
  return new Map([...found].filter((entry): entry is [string, JsonSchema] => entry[1] !== null));
}

const isUnknown = (schema: JsonSchema) => schema.unknown === true;

/** Visit every named field, items of a list under the list's own name. */
function visit(schema: JsonSchema, name: string, at: (schema: JsonSchema, name: string) => void) {
  at(schema, name);
  for (const [key, child] of Object.entries((schema.properties ?? {}) as Record<string, JsonSchema>)) visit(child, key, at);
  if (schema.items) visit(schema.items as JsonSchema, name, at);
}

/** Give each unknown field its type; what still has none is returned to be named. */
export function fillUnknown(replies: Record<string, JsonSchema>): string[] {
  const columns = columnTypes();
  const seen = new Map<string, JsonSchema>();
  for (const schema of Object.values(replies)) {
    visit(schema, "", (field, name) => {
      if (name && !isUnknown(field) && field.type && !seen.has(name)) seen.set(name, field);
    });
  }

  const missing: string[] = [];
  for (const [key, schema] of Object.entries(replies)) {
    visit(schema, "", (field, name) => {
      if (!isUnknown(field)) return;
      const wasNull = field.nullable === true;
      delete field.unknown;
      delete field.nullable;
      const known = COMPUTED[name] ?? columns.get(name) ?? itemOf(seen.get(name), wasNull);
      if (!known) return void missing.push(`${key} · ${name}`);
      Object.assign(field, structuredClone(known));
      if (wasNull) field.type = [known.type, "null"].flat().filter((t, i, all) => all.indexOf(t) === i);
    });
  }
  return missing;
}

/** An empty list borrows the items of a full one; a null borrows the value. */
function itemOf(sample: JsonSchema | undefined, wasNull: boolean): JsonSchema | undefined {
  if (!sample || wasNull) return sample;
  return (sample.items as JsonSchema | undefined) ?? sample;
}
