import { clearDraft, readDraft, saveDraft } from "@/lib/form-draft";

const KEY = "homecare-draft";

export type HomecareDraft = { type: "nursing" | "doctor"; values: Record<string, unknown> };

export const saveHomecareDraft = (draft: HomecareDraft) => saveDraft(KEY, draft);

export function readHomecareDraft(): HomecareDraft | null {
  const draft = readDraft<HomecareDraft>(KEY);
  return draft && (draft.type === "nursing" || draft.type === "doctor") && draft.values ? draft : null;
}

export const clearHomecareDraft = () => clearDraft(KEY);
