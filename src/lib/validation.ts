import { z } from "zod";

/**
 * Thrown when a request body or query fails validation.
 * `withAuth` converts this into a 400 with field-level detail.
 */
export class ValidationError extends Error {
  constructor(readonly issues: { field: string; code: string; message: string }[]) {
    super("Validation failed");
    this.name = "ValidationError";
  }
}

/**
 * What a refused field says when its schema gives no message of its own.
 *
 * Zod's own are in English — «Too small: expected string to have >=1
 * characters» reached the owner's screen as it is. Its Arabic locale still
 * names JavaScript types, so the few cases that happen are worded here.
 */
z.config({
  customError: (issue) => {
    switch (issue.code) {
      case "invalid_type":
        return issue.input === undefined || issue.input === null ? "هذا الحقل مطلوب" : "قيمة غير صالحة";
      case "invalid_value":
        return issue.input === undefined || issue.input === "" ? "اختر قيمة" : "قيمة غير صالحة";
      case "too_small":
        if (issue.origin === "string") {
          return Number(issue.minimum) <= 1 ? "هذا الحقل مطلوب" : `${issue.minimum} أحرف على الأقل`;
        }
        if (issue.origin === "array") return "اختر واحداً على الأقل";
        return issue.inclusive === false
          ? `يجب أن يكون أكبر من ${issue.minimum}`
          : `يجب ألا يقل عن ${issue.minimum}`;
      case "too_big":
        if (issue.origin === "string") return `${issue.maximum} حرفاً على الأكثر`;
        if (issue.origin === "array") return `${issue.maximum} على الأكثر`;
        return `يجب ألا يزيد على ${issue.maximum}`;
      case "invalid_format":
        return "الصيغة غير صحيحة";
      case "unrecognized_keys":
        return "الطلب يحتوي حقلاً غير معروف";
      default:
        return "قيمة غير صالحة";
    }
  },
});

function toIssues(error: z.ZodError): { field: string; code: string; message: string }[] {
  return error.issues.map((issue) => ({
    field: issue.path.join(".") || "(root)",
    code: issue.code,
    message: issue.message,
  }));
}

/**
 * Parse and validate a JSON request body.
 *
 * Also turns malformed JSON into a 400 instead of a 500 — 42 of 44 `req.json()`
 * calls were previously unguarded, so a truncated body on a flaky mobile
 * connection was reported as a server crash.
 *
 * @throws {ValidationError}
 */
export async function parseBody<S extends z.ZodType>(
  req: Request,
  schema: S
): Promise<z.infer<S>> {
  const raw = await req.json().catch(() => MALFORMED);
  if (raw === MALFORMED) {
    throw new ValidationError([
      { field: "(root)", code: "malformed_json", message: "صيغة الطلب غير صالحة" },
    ]);
  }

  const result = schema.safeParse(raw);
  if (!result.success) throw new ValidationError(toIssues(result.error));
  return result.data;
}

/** Parse and validate query-string params. @throws {ValidationError} */
export function parseQuery<S extends z.ZodType>(
  searchParams: URLSearchParams,
  schema: S
): z.infer<S> {
  // `?q=` is a cleared search box, not a search for nothing.
  const result = schema.safeParse(Object.fromEntries([...searchParams].filter(([, value]) => value !== "")));
  if (!result.success) throw new ValidationError(toIssues(result.error));
  return result.data;
}

const MALFORMED = Symbol("malformed-json");

/**
 * Turn a zod error into the `details` array the response contract promises.
 *
 * `parseBody` does this automatically, but the auth routes parse by hand — they
 * are public and shape their own failures — and were answering
 * `VALIDATION_FAILED` with no `details` at all. A client showing "بيانات غير
 * صالحة" has no way to know whether the email or the password was the problem.
 */
export function issuesOf(error: z.ZodError): { field: string; code: string; message: string }[] {
  return toIssues(error);
}

/* ------------------------------- primitives ------------------------------- */

/** Cursor-free page/pageSize, clamped so ?pageSize=1000000 can't dump a table. */
export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).catch(1),
  pageSize: z.coerce.number().int().min(1).max(100).catch(20),
});

/** A non-empty trimmed string. */
export const nonEmpty = z.string().trim().min(1);

/** An optional cuid-ish id. */
export const optionalId = z.string().trim().min(1).optional();

/** Money: a finite, non-negative number. */
export const amount = z.number().finite().nonnegative();

/** A percentage share, 0–100. */
export const percentage = z.number().finite().min(0).max(100);

/** An ISO date string or timestamp, coerced to Date. */
export const dateish = z.coerce.date();

/** Arbitrary JSON payload for Prisma `Json` columns. */
export const jsonValue: z.ZodType<unknown> = z.unknown();

/**
 * A link or asset URL that is safe to render.
 *
 * `Banner.href` was `z.string().max(500)` and lands directly in a `<Link href>`
 * on the patient home page. `javascript:` and `data:` URLs are honoured there,
 * so anyone able to write a banner could run script in a patient's session —
 * the same session that holds the wallet. Admin access should not imply the
 * ability to execute code in someone else's browser.
 *
 * Accepts an internal path (`/services/offers`) or an absolute `https://` URL.
 * Everything else is refused, including:
 *   - `javascript:` / `data:` / `vbscript:` / `file:` — script and payload schemes
 *   - `//evil.example` — protocol-relative, i.e. off-site while looking internal
 *   - `http://` — plaintext, and a mixed-content block in the browser anyway
 *
 * Backslashes are rejected too: some parsers normalise `\` to `/`, so
 * `/\evil.example` can be read as protocol-relative.
 */
export const safeUrl = z
  .string()
  .trim()
  .max(500)
  .refine(
    (value) => {
      if (value.includes("\\")) return false;
      // Control characters can hide a scheme from a naive check while the
      // browser still parses it — `java\0script:` and friends.
      // eslint-disable-next-line no-control-regex
      if (/[\u0000-\u001f\u007f]/.test(value)) return false;
      if (value.startsWith("//")) return false;
      if (value.startsWith("/")) return true;
      return /^https:\/\/[^\s]+$/i.test(value);
    },
    { message: "الرابط يجب أن يبدأ بـ / أو https://" }
  );

/**
 * The single service vocabulary, mirroring the `ServiceType` enum in
 * prisma/schema.prisma.
 *
 * Order, CommissionRule, ServiceConfig and PriceConfig previously each used
 * their own incompatible strings, so pricing and commission lookups matched
 * zero rows. Import this everywhere rather than re-declaring the list.
 */
export const serviceTypeSchema = z.enum([
  "IN_PERSON_CONSULT",
  "ONLINE_CONSULT",
  "HOME_VISIT",
  "HOME_BLOOD_DRAW",
  "HOME_LAB_TEST",
  "LAB_TEST",
  "RADIOLOGY",
  "PHARMACY_DISPENSE",
  "MEDICINE_DELIVERY",
  "NURSING",
  "PHYSIOTHERAPY",
  "SURGERY",
  "BLOOD_BANK",
  "TAXI",
]);

/** Serialise a Prisma Decimal (or number/null) to a JSON number. */
export function decimalToNumber(value: unknown): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === "number") return value;
  return Number(value.toString());
}

/**
 * The PATCH version of a create schema: every field optional, and one that was
 * not sent stays not sent.
 *
 * `.partial()` alone does not do that. Zod applies a field's `.default()` even
 * inside an optional, so a PATCH carrying one key wrote the defaults of all the
 * others — hiding a specialty and showing it again moved it to the top of the
 * owner's list, and a one-field edit of a package deleted every line of it.
 */
export function patchOf<S extends z.ZodRawShape>(schema: z.ZodObject<S>) {
  const shape = Object.fromEntries(
    Object.entries(schema.shape).map(([key, field]) => {
      let inner = field as z.ZodType;
      while (inner instanceof z.ZodDefault || inner instanceof z.ZodOptional) {
        inner = inner.unwrap() as z.ZodType;
      }
      return [key, inner.optional()];
    })
  );
  return z.object(shape).strict() as unknown as z.ZodType<Partial<z.output<z.ZodObject<S>>>>;
}
