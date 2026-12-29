import { intakeSchema } from "@/lib/intake";
import { DETAILS_SCHEMA } from "@/server/services/prescription-docs";
import type { JsonSchema } from "./infer";
import { bodySchema } from "./schema";

/**
 * What a JSON column holds. The database keeps it whole, so the compiler cannot
 * say; the form that writes it, or the code that reads it back, does.
 */
const text: JsonSchema = { type: "string" };
const listOf = (items: JsonSchema): JsonSchema => ({ type: "array", items });

/** Every key any of the forms may hold, none of them promised. */
function anyOfThese(...forms: JsonSchema[]): JsonSchema {
  const properties = Object.assign({}, ...forms.map((f) => f.properties)) as Record<string, JsonSchema>;
  // An older row may hold a key no form writes today.
  return { type: "object", properties, additionalProperties: true };
}

/** By the field's name, wherever it is sent. */
const JSON_FIELDS: Record<string, JsonSchema> = {
  areas: listOf(text),
  images: { ...listOf(text), description: "Addresses to open with the token" },
  chronicDiseases: listOf(text),
  allergies: listOf(text),
  currentMedications: listOf(text),
  targetServices: { ...listOf(text), description: "`serviceType` codes; empty means every service" },
  results: {
    type: "object",
    description: "One entry per test, named as the lab typed it. The value is text, or `{ value, reference }` when the lab gave a normal range.",
    additionalProperties: {
      anyOf: [text, { type: "object", properties: { value: text, reference: text }, required: ["value"] }],
    },
  },
  medications: listOf({
    type: "object",
    properties: { name: text, form: text, dose: text, route: text, duration: text, notes: text },
    required: ["name"],
    additionalProperties: true,
  }),
  details: {
    ...anyOfThese(...Object.values(DETAILS_SCHEMA).map((s) => bodySchema(s))),
    description: "By `kind`: LAB has `tests`; RADIOLOGY `exams`; DOCTOR `specialty`, `targetName`, `reason`; OTHER `title`, `instructions`. Empty for PHARMACY.",
  },
  intake: { ...anyOfThese(bodySchema(intakeSchema)), description: "What the patient wrote on the form. Show the keys that are there." },
  attachments: listOf({ type: "object", properties: { name: text, url: text } }),
};

/** Said beside a field, wherever it appears: its type alone does not explain it. */
const NOTES: Record<string, string> = {
  nextCursor: "Send it back as `cursor` for the next page; null on the last one",
  photos: "`/api/files/{id}`",
  whatsapp: "International form, ready for `https://wa.me/`",
};

/** Fill in the JSON columns; what is still untyped is returned, to be named here. */
export function nameJsonFields(key: string, schema: JsonSchema): string[] {
  const missing: string[] = [];
  const visit = (at: JsonSchema, name: string) => {
    if (at.unknown) {
      const known = JSON_FIELDS[name];
      if (!known) return void missing.push(`${key} · ${name}`);
      const { nullable } = at;
      delete at.unknown;
      delete at.nullable;
      Object.assign(at, structuredClone(known));
      if (nullable) at.type = [known.type, "null"];
      return;
    }
    if (NOTES[name] && !at.description) at.description = NOTES[name];
    for (const [child, its] of Object.entries((at.properties ?? {}) as Record<string, JsonSchema>)) visit(its, child);
    if (at.items) visit(at.items as JsonSchema, name);
    if (at.additionalProperties && typeof at.additionalProperties === "object") visit(at.additionalProperties as JsonSchema, name);
  };
  visit(schema, "");
  return missing;
}
