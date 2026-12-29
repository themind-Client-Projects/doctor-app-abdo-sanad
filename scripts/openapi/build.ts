/**
 * The three API documents, built from the routes themselves.
 *
 * `scripts/generate-openapi.ts` writes them and `tests/openapi.test.ts` checks
 * that the ones in the repository are still what this builds.
 */
import { readFileSync } from "node:fs";
import type { Access } from "@/lib/api-auth";
import { DETAILS_SCHEMA } from "@/server/services/prescription-docs";
import {
  doctorClinicalSchema,
  labClinicalSchema,
  medicationSchema,
  pharmacyClinicalSchema,
  radiologyClinicalSchema,
} from "@/server/services/referral-forms";
import { mismatches, type JsonSchema } from "./infer";
import { nameJsonFields } from "./known-fields";
import { OPERATIONS, type AppName, type Operation } from "./operations";
import { screensMarkdown } from "./screens";
import type { Sample } from "./recorder";
import { loadRoutes, type Route } from "./routes";
import { bodySchema, queryParameters } from "./schema";

const PRODUCTION = "https://warid-sanad.com";
const PROVIDER_ROLES: readonly string[] = ["DOCTOR", "LAB", "PHARMACY", "RADIOLOGY", "NURSE", "DRIVER"];

const samples = JSON.parse(readFileSync("docs/api/mobile-samples.json", "utf8")) as Record<string, Sample>;

/* ------------------------------- components ------------------------------- */

const ERROR_CODES = [
  "MALFORMED_JSON", "VALIDATION_FAILED", "INVALID_QUERY_PARAM",
  "UNAUTHENTICATED", "FORBIDDEN", "NOT_FOUND",
  "DUPLICATE_RESOURCE", "INVALID_REFERENCE", "INVALID_STATE_TRANSITION",
  "BUSINESS_RULE_VIOLATION", "RATE_LIMITED",
  "INTERNAL_ERROR", "UPSTREAM_UNAVAILABLE",
];

const securitySchemes = {
  bearerAuth: {
    type: "http",
    scheme: "bearer",
    bearerFormat: "JWT",
    description: "The access token from POST /api/auth/token. It lasts 15 minutes; renew it with POST /api/auth/token/refresh.",
  },
};

const commonSchemas: Record<string, JsonSchema> = {
  Error: {
    type: "object",
    required: ["error", "code"],
    properties: {
      error: { type: "string", description: "Arabic, for the user to read. It may change: never branch on it." },
      code: { type: "string", enum: ERROR_CODES, description: "Branch on this." },
      details: {
        type: "array",
        description: "On VALIDATION_FAILED. `field` is the dot path of the field in the body you sent.",
        items: {
          type: "object",
          required: ["field", "code", "message"],
          properties: { field: { type: "string" }, code: { type: "string" }, message: { type: "string" } },
        },
      },
      requestId: { type: "string", description: "Quote it when reporting a problem." },
    },
  },
};

/** `clinical` and `details` change shape with `kind`: model each as a sealed type. */
const providerSchemas: Record<string, JsonSchema> = {
  RadiologyClinical: bodySchema(radiologyClinicalSchema),
  PharmacyClinical: bodySchema(pharmacyClinicalSchema),
  LabClinical: bodySchema(labClinicalSchema),
  DoctorClinical: bodySchema(doctorClinicalSchema),
  Medication: bodySchema(medicationSchema),
  PrescriptionLab: bodySchema(DETAILS_SCHEMA.LAB),
  PrescriptionRadiology: bodySchema(DETAILS_SCHEMA.RADIOLOGY),
  PrescriptionDoctor: bodySchema(DETAILS_SCHEMA.DOCTOR),
  PrescriptionOther: bodySchema(DETAILS_SCHEMA.OTHER),
};

/* ------------------------------- operations ------------------------------- */

const json = (schema: JsonSchema, example?: unknown) => ({
  "application/json": { schema, ...(example === undefined ? {} : { example }) },
});
const refused = (description: string) => ({ description, content: json({ $ref: "#/components/schemas/Error" }) });

const needsToken = (access: Access) => access === "SIGNED_IN" || Array.isArray(access);

function whoMayCall(access: Access): string {
  if (access === "PUBLIC") return "Anyone, no token.";
  if (access === "OPTIONAL") return "Anyone; send the token when there is one.";
  if (access === "WEBHOOK") return "Another server, with a signature.";
  if (access === "SIGNED_IN") return "Any signed-in user.";
  return `Roles: ${access.join(", ")}.`;
}

/** The comment above a route, without its own address and its requirement number. */
const purposeOf = (route: Route) =>
  route.comment
    ?.replace(/^(GET|POST|PUT|PATCH|DELETE)(\s+\/api\S*)?\s*[—–-]?\s*/, "")
    .replace(/\s*\((req|#)[^)]*\)/g, "")
    .trim() || null;

const REFUSALS: Record<number, string> = {
  400: "Something sent is wrong: show `details` when there are any, `error` when there are none",
  401: "The token expired or is wrong: refresh once, then sign in",
  403: "Not allowed for this user",
  404: "Not found, or not yours",
  409: "Changed meanwhile: read it again",
  413: "The file is over 10 MB",
  415: "Not a kind of file this takes",
  422: "A rule refuses it: show `error`",
  429: "Too many attempts: wait",
  500: "Server fault: retry later and quote `requestId`",
  502: "A service we depend on did not answer: retry later",
  503: "Switched off for now: hide the button",
};

/** What the wrapper answers on its own, and what the handler and its services do. */
function refusalsOf(route: Route): number[] {
  const signedIn = needsToken(route.access);
  return [
    ...new Set([
      400, 429, 500,
      ...(signedIn ? [401, 403] : route.access === "OPTIONAL" ? [401] : []),
      ...(route.pathParams.length > 0 ? [404] : []),
      ...(route.method === "get" ? [] : [409, 422]),
      ...(route.upload ? [413, 415, 503] : []),
      ...route.reply.refusals,
    ]),
  ].sort();
}

/** The reply, or a file's bytes. */
function answersOf(route: Route) {
  const sample = samples[route.key];
  const { schema, statuses } = route.reply;
  if (!schema) {
    const bytes = { schema: { type: "string", format: "binary" } };
    return { "200": { description: "The file itself", content: { "application/pdf": bytes, "image/jpeg": bytes, "image/png": bytes } } };
  }
  return Object.fromEntries(
    statuses.map((status) => [status, { description: "Done", content: json(schema, sample?.status === status ? sample.example : undefined) }])
  );
}

function describe(route: Route, app: AppName | null) {
  const known: Operation | undefined = OPERATIONS[route.key];
  const signedIn = needsToken(route.access);

  const parameters = [
    ...route.pathParams.map((name) => ({ name, in: "path", required: true, schema: { type: "string" } })),
    ...(route.query ? queryParameters(route.query) : []),
    ...route.looseQuery.map((name) => ({ name, in: "query", required: false, schema: { type: "string" } })),
  ];
  const hidden = app === "patient" ? known?.staffOnly : undefined;

  return {
    tags: [known?.group ?? groupOf(route.path)],
    summary: known?.summary ?? purposeOf(route) ?? `${route.method.toUpperCase()} ${route.path}`,
    description: [known?.note, whoMayCall(route.access)].filter(Boolean).join("\n\n"),
    operationId: `${route.method}${route.path.replace(/^\/api/, "").replace(/[^a-zA-Z0-9]+/g, "_").replace(/_$/, "")}`,
    security: signedIn ? [{ bearerAuth: [] }] : route.access === "OPTIONAL" ? [{}, { bearerAuth: [] }] : [],
    ...(parameters.length > 0 ? { parameters } : {}),
    ...(route.upload ? { requestBody: { required: true, content: uploadForm(known) } } : {}),
    ...(route.body ? { requestBody: { required: true, content: json(bodySchema(route.body, hidden)) } } : {}),
    responses: {
      ...answersOf(route),
      ...Object.fromEntries(refusalsOf(route).map((status) => [status, refused(REFUSALS[status])])),
    },
  };
}

const uploadForm = (known?: Operation) => ({
  "multipart/form-data": {
    schema: {
      type: "object",
      required: ["file", ...Object.keys(known?.form ?? {})],
      properties: {
        file: { type: "string", format: "binary" },
        ...Object.fromEntries(Object.entries(known?.form ?? {}).map(([name, field]) => [name, { type: "string", ...field }])),
      },
    },
  },
});

/** `/api/partners/{id}/media` → «Partners», for what no app calls. */
function groupOf(path: string): string {
  const name = path.split("/")[2].replace(/-/g, " ");
  return name[0].toUpperCase() + name.slice(1);
}

/* -------------------------------- documents ------------------------------- */

function document(title: string, about: string, routes: Route[], app: AppName | null) {
  const paths: Record<string, Record<string, unknown>> = {};
  const groups = new Set<string>();
  for (const route of routes) {
    const operation = describe(route, app);
    groups.add(operation.tags[0]);
    (paths[route.path] ??= {})[route.method] = operation;
  }
  return {
    openapi: "3.1.0",
    info: { title, version: "1.1.0", description: `${about}\n\nRead \`docs/api/README.md\` first: tokens, money, dates and errors are explained there.` },
    servers: [
      { url: PRODUCTION, description: "Live" },
      { url: "http://localhost:3000", description: "Local development" },
    ],
    tags: [...groups].map((name) => ({ name })),
    components: { securitySchemes, schemas: { ...commonSchemas, ...(app === "patient" ? {} : providerSchemas) } },
    paths,
  };
}

/** Whether the server would let this app's users in at all. */
const reachable = (route: Route, app: AppName) =>
  !Array.isArray(route.access) || route.access.some((role: string) => (app === "patient" ? role === "PATIENT" : PROVIDER_ROLES.includes(role)));

/** Everything that would leave an app developer guessing. */
function gaps(routes: Route[]): string[] {
  const keys = new Set(routes.map((r) => r.key));
  const found = Object.keys(OPERATIONS).filter((key) => !keys.has(key)).map((key) => `${key}: described, but no route serves it`);
  for (const route of routes) {
    const known = OPERATIONS[route.key];
    const forStaffOnly = Array.isArray(route.access) && !reachable(route, "patient") && !reachable(route, "provider");
    if (!known) {
      if (!forStaffOnly && route.access !== "WEBHOOK") found.push(`${route.key}: an app can call it, and operations.ts does not say what it is for`);
      continue;
    }
    for (const app of known.apps) if (!reachable(route, app)) found.push(`${route.key}: given to the ${app} app, whose users it refuses`);
    if (known.apps.length > 0 && !samples[route.key] && !known.noSample) found.push(`${route.key}: no sample of its reply — run scripts/capture-mobile-samples.ts`);
  }
  return found;
}

/** Dates without a time are text to the compiler; the example shows which they are. */
function markDates(schema: JsonSchema, example: unknown) {
  if (typeof example === "string" && /^\d{4}-\d{2}-\d{2}$/.test(example)) schema.format = "date";
  if (Array.isArray(example)) for (const item of example) markDates((schema.items ?? {}) as JsonSchema, item);
  else if (example && typeof example === "object") {
    const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;
    for (const [name, value] of Object.entries(example)) if (properties[name]) markDates(properties[name], value);
  }
}

/** Complete every reply's schema; what it could not name is returned. */
function completeReplies(routes: Route[]): string[] {
  return routes.flatMap((route) => {
    const { schema } = route.reply;
    if (!schema) return [];
    markDates(schema, samples[route.key]?.example);
    const unnamed = nameJsonFields(route.key, schema);
    const wrong = samples[route.key] ? mismatches(schema, samples[route.key].example) : [];
    return [
      ...(OPERATIONS[route.key]?.apps.length ? unnamed.map((field) => `${field}: a JSON column — say what it holds in known-fields.ts`) : []),
      ...wrong.map((text) => `${route.key}: the recorded reply differs from its type:${text}`),
    ];
  });
}

/** For `scripts/capture-mobile-samples.ts`, which checks real replies against them. */
export async function replySchemas(): Promise<Map<string, JsonSchema>> {
  const routes = await loadRoutes();
  for (const route of routes) if (route.reply.schema) nameJsonFields(route.key, route.reply.schema);
  return new Map(routes.flatMap((r) => (r.reply.schema ? [[r.key, r.reply.schema] as const] : [])));
}

export async function buildDocuments() {
  const routes = await loadRoutes();
  const missing = [...gaps(routes), ...completeReplies(routes)];

  const of = (app: AppName) => routes.filter((r) => OPERATIONS[r.key]?.apps.includes(app));
  const files = {
    "openapi.patient.json": document("Warid — patient app", "Everything the patient app calls.", of("patient"), "patient"),
    "openapi.provider.json": document("Warid — provider app", "Everything the app of a doctor, lab, pharmacy, radiology centre, nurse or driver calls. Each operation names its roles.", of("provider"), "provider"),
    "openapi.json": document("Warid — every endpoint", "The whole API, with the employee's and the owner's dashboards.", routes, null),
  };
  const named = (app: AppName) => new Map(of(app).map((r) => [r.key, OPERATIONS[r.key].summary]));
  return { files, missing, screens: screensMarkdown({ patient: named("patient"), provider: named("provider") }) };
}
