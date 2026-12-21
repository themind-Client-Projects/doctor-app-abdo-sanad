import { describe, expect, it } from "vitest";
import {
  ARABIC_TRANSLATE_FROM,
  ARABIC_TRANSLATE_TO,
  arabicWords,
  matchesArabic,
  normalizeArabic,
} from "@/lib/arabic-search";

describe("normalizeArabic", () => {
  it.each([
    ["أحمد إيهاب آية ٱلله", "احمد ايهاب ايه الله"],
    ["الزبيدى", "الزبيدي"],
    ["علی", "علي"],
    ["صيدلية", "صيدليه"],
    ["مؤيد فائز", "مويد فايز"],
    ["مُحَمَّــد", "محمد"],
    ["د.علي", "د علي"],
    ["  بغداد - شارع/المغرب،  ", "بغداد شارع المغرب"],
    ["شارع ١٤ ۵", "شارع 14 5"],
    ["Dr. ALI", "dr ali"],
  ])("%s → %s", (input, expected) => expect(normalizeArabic(input)).toBe(expected));

  it("reads nothing as nothing", () => {
    expect(normalizeArabic(null)).toBe("");
    expect(arabicWords(" . ، ")).toEqual([]);
  });
});

describe("matchesArabic", () => {
  const row = ["د. علي الزبيدي", "نفسية وعصبية", "بغداد", null];
  it.each(["علي", "الزبيدى", "د علي", "د.علي", "بغداد على", "نفسيه", ""])("finds «%s»", (q) =>
    expect(matchesArabic(row, q)).toBe(true)
  );
  it("needs every word, not any", () => expect(matchesArabic(row, "علي البصرة")).toBe(false));
  it("takes one string too", () => expect(matchesArabic("أطفال", "اطفال")).toBe(true));
});

describe("the SQL table", () => {
  // `translate` pairs by position, so a stray surrogate pair or a repeated
  // character would shift or shadow every mapping after it.
  it("is one code unit per character, none repeated", () => {
    expect(Array.from(ARABIC_TRANSLATE_FROM).length).toBe(ARABIC_TRANSLATE_FROM.length);
    expect(new Set(ARABIC_TRANSLATE_FROM).size).toBe(ARABIC_TRANSLATE_FROM.length);
    expect(ARABIC_TRANSLATE_TO.length).toBeLessThan(ARABIC_TRANSLATE_FROM.length);
  });
  // LIKE wildcards never survive folding, and `strpos` ignores them anyway.
  it("folds away % and _", () => expect(arabicWords("50%_x")).toEqual(["50", "x"]));
});
