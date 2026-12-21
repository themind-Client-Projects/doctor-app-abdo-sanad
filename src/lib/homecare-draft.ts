/**
 * A home-care form a guest had finished when the app asked them to sign in.
 *
 * Sign-in is another page, so the whole assessment was lost and had to be typed
 * again. Kept for this browser tab only (`sessionStorage`), since it is about
 * somebody's health, and removed the moment the request is sent.
 */
const KEY = "homecare-draft";

export type HomecareDraft = { type: "nursing" | "doctor"; values: Record<string, unknown> };

export function saveHomecareDraft(draft: HomecareDraft): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(draft));
  } catch {
    // Storage full or blocked: the form still works, it is just not kept.
  }
}

export function readHomecareDraft(): HomecareDraft | null {
  try {
    const draft = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as HomecareDraft | null;
    return draft && (draft.type === "nursing" || draft.type === "doctor") && draft.values ? draft : null;
  } catch {
    return null;
  }
}

export function clearHomecareDraft(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing was kept.
  }
}
