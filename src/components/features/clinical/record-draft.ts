import type { MedicalRecord } from "./medical-record-drawer";

/** The five fields the brief file's form edits. */
export type RecordDraft = {
  medicalHistory: string;
  chronicDiseases: string[];
  allergies: string[];
  currentMedications: string[];
  treatingDoctorId: string;
};

/** The Json columns hold arrays of strings; anything else is shown as text. */
function asLines(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((v): v is string => typeof v === "string" && v.trim() !== "");
  }
  if (typeof value === "string" && value.trim()) return [value];
  return [];
}

export const draftOf = (r: MedicalRecord): RecordDraft => ({
  medicalHistory: r.medicalHistory ?? "",
  chronicDiseases: asLines(r.chronicDiseases),
  allergies: asLines(r.allergies),
  currentMedications: asLines(r.currentMedications),
  treatingDoctorId: r.treatingDoctorId ?? "",
});

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Only what its author changed. All five were always sent, so saving a chronic
 * disease wrote back the allergies as they stood when the form was opened, and
 * erased the penicillin another doctor had added since.
 */
export function changedFields(mine: RecordDraft, was: RecordDraft) {
  const keys = (Object.keys(mine) as (keyof RecordDraft)[]).filter((k) => !same(mine[k], was[k]));
  return Object.fromEntries(keys.map((k) => [k, k === "treatingDoctorId" ? mine[k] || null : mine[k]]));
}

const mergeLines = (mine: string[], was: string[], now: string[]) => [
  ...now.filter((l) => mine.includes(l) || !was.includes(l)),
  ...mine.filter((l) => !was.includes(l) && !now.includes(l)),
];

/** The newer copy with my own edits put back on it. Nobody's line is dropped. */
export function rebaseDraft(mine: RecordDraft, was: RecordDraft, now: RecordDraft): RecordDraft {
  const history =
    mine.medicalHistory === was.medicalHistory
      ? now.medicalHistory
      : now.medicalHistory === was.medicalHistory
        ? mine.medicalHistory
        : [now.medicalHistory, mine.medicalHistory].filter(Boolean).join("\n");
  return {
    medicalHistory: history,
    chronicDiseases: mergeLines(mine.chronicDiseases, was.chronicDiseases, now.chronicDiseases),
    allergies: mergeLines(mine.allergies, was.allergies, now.allergies),
    currentMedications: mergeLines(mine.currentMedications, was.currentMedications, now.currentMedications),
    treatingDoctorId: mine.treatingDoctorId === was.treatingDoctorId ? now.treatingDoctorId : mine.treatingDoctorId,
  };
}
