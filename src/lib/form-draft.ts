/**
 * A form a guest had finished when the app asked them to sign in.
 *
 * Sign-in is another page, so everything typed was lost and had to be typed
 * again. Kept for this browser tab only (`sessionStorage`), since it can be
 * about somebody's health, and removed the moment the form is sent.
 */
export function saveDraft(key: string, values: unknown): void {
  try {
    sessionStorage.setItem(key, JSON.stringify(values));
  } catch {
    // Storage full or blocked: the form still works, it is just not kept.
  }
}

export function readDraft<T>(key: string): T | null {
  try {
    return JSON.parse(sessionStorage.getItem(key) ?? "null") as T | null;
  } catch {
    return null;
  }
}

export function clearDraft(key: string): void {
  try {
    sessionStorage.removeItem(key);
  } catch {
    // Nothing was kept.
  }
}
