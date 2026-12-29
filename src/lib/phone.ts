/** Arabic and Persian digits as Latin ones: an Iraqi keyboard types `٠٧٧٠`. */
export function latinDigits(text: string): string {
  // Both sets start at a multiple of sixteen, so the low four bits ARE the digit.
  return text.replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 15));
}

/** Only the digits of a typed text, whichever keyboard typed them. */
export function digitsOf(text: string): string {
  return latinDigits(text).replace(/\D/g, "");
}

/** What every form says of a number that is not an Iraqi mobile. */
export const PHONE_INVALID = "رقم الهاتف غير صالح — مثال: 07701234567";

/**
 * Normalise an Iraqi mobile number to a single canonical form.
 *
 * `07701234567`, `+9647701234567`, `009647701234567` and `0770 123 4567` are
 * the same subscriber, but stored verbatim they produced DIFFERENT User rows,
 * different OTP records and different rate-limit buckets — so a user could
 * request a code in one format and fail to verify in another.
 *
 * Canonical form: `9647XXXXXXXXX` (country code, no `+`).
 *
 * @returns the canonical number, or null if it isn't a valid Iraqi mobile.
 */
export function normalizePhone(input: string): string | null {
  const digits = digitsOf(input);
  if (!digits) return null;

  let national: string;
  if (digits.startsWith("00964")) national = digits.slice(5);
  else if (digits.startsWith("964")) national = digits.slice(3);
  else if (digits.startsWith("0")) national = digits.slice(1);
  else national = digits;

  // Iraqi mobiles are 10 national digits beginning 7 (7xx xxx xxxx).
  if (!/^7\d{9}$/.test(national)) return null;

  return `964${national}`;
}

/**
 * The number an edit saves: canonical, or the stored one when it came back
 * untouched — an old row may hold a landline, and must stay editable. Null when
 * something new was typed that is not a mobile.
 */
export function editedPhone(typed: string, stored: string | null): string | null {
  return normalizePhone(typed) ?? (stored !== null && typed.trim() === stored.trim() ? stored : null);
}

/**
 * A provider's number as a patient's phone can use it: `+964…`, which dials
 * from anywhere and which a wa.me link accepts once its `+` is dropped.
 *
 * Stored two ways — `0770…` as an admin typed it, `964770…` as an account keeps
 * it — and the second, shown bare, does not dial. An unrecognised number (a
 * landline) is left as written.
 */
export function publicPhone(stored: string | null | undefined): string {
  if (!stored) return "";
  const mobile = normalizePhone(stored);
  return mobile ? `+${mobile}` : stored;
}

/** One's OWN number as an Iraqi writes it: `0770…`. The stored `964770…` reads
 *  as somebody else's. An unrecognised number is left as written. */
export function localPhone(stored: string | null | undefined): string {
  if (!stored) return "";
  const mobile = normalizePhone(stored);
  return mobile ? `0${mobile.slice(3)}` : stored;
}
