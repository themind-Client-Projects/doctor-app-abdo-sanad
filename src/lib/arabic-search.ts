/**
 * Arabic search, spelled the way people actually type.
 *
 * «أحمد» found nobody while «احمد» found the doctor, «صيدليه» missed every
 * صيدلية, and «د علي» missed «د. علي» — a raw `contains` compares code points,
 * and Iraqi keyboards do not agree on the hamza, the final ya or the ta
 * marbuta. Both sides are folded to one spelling before they are compared.
 *
 * ONE character table, used here and by the SQL twin in
 * `src/server/services/search-ids.ts` — two tables would let the server find a
 * row the client then filters away.
 *
 * This file stays free of prisma: client components import it.
 */

/** Pairs folded one-for-one. */
const FOLD_FROM = "أإآٱىیةؤئک٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹";
const FOLD_TO = "ااااييهويك01234567890123456789";

/** Punctuation and unusual spaces that separate words. */
const SEPARATORS =
  ".,،٬٫؛;:؟?!-–—_/\\|()[]{}<>«»\"'`’‘“”…*+=~@#$%^&\t\n\r\u00a0\u200f\u200e\u200b";

/** Tashkeel, the superscript alef and tatweel: written or not, same word. */
const DROPPED = "\u0640\u064b\u064c\u064d\u064e\u064f\u0650\u0651\u0652\u0653\u0654\u0655\u0670";

/**
 * The table in the shape Postgres `translate(text, from, to)` takes: a `from`
 * character beyond the end of `to` is deleted, so the dropped ones come last.
 */
export const ARABIC_TRANSLATE_FROM = FOLD_FROM + SEPARATORS + DROPPED;
export const ARABIC_TRANSLATE_TO = FOLD_TO + " ".repeat(SEPARATORS.length);

const TABLE = new Map<string, string>(
  Array.from(ARABIC_TRANSLATE_FROM, (ch, i) => [ch, ARABIC_TRANSLATE_TO[i] ?? ""])
);

/** One spelling for every way of writing the same Arabic text. */
export function normalizeArabic(text: string | null | undefined): string {
  if (!text) return "";
  let out = "";
  for (const ch of text.toLowerCase()) out += TABLE.get(ch) ?? ch;
  return out.replace(/ +/g, " ").trim();
}

/** The words of a query, folded. Empty for a query of only punctuation. */
export function arabicWords(query: string | null | undefined): string[] {
  const folded = normalizeArabic(query);
  return folded === "" ? [] : [...new Set(folded.split(" "))];
}

/**
 * Does this row match? EVERY word must appear somewhere in its fields, in any
 * order — «علي بغداد» finds علي whose governorate is بغداد. An empty query
 * matches everything, as an empty search box should.
 */
export function matchesArabic(
  haystack: string | null | undefined | readonly (string | null | undefined)[],
  query: string | null | undefined
): boolean {
  const words = arabicWords(query);
  if (words.length === 0) return true;
  const text = normalizeArabic(
    typeof haystack === "string" || haystack == null ? haystack : haystack.filter(Boolean).join(" ")
  );
  return words.every((w) => text.includes(w));
}
