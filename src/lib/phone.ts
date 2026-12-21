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
  const digits = input.replace(/\D/g, "");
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
