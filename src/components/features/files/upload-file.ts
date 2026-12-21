import { ApiError } from "@/hooks/use-mutation";

const MAX_BYTES = 10 * 1024 * 1024;

/**
 * Send one file with its fields. `apiFetch` speaks JSON only; this answers in
 * the same `ApiError`, so `useMutation` shows a refused upload — and one that
 * never left the phone — like any other failure.
 */
export async function uploadFile(url: string, file: File, fields: Record<string, string>): Promise<void> {
  if (file.size > MAX_BYTES) throw new ApiError(413, "الحد الأقصى لحجم الملف 10 ميغابايت");
  const form = new FormData();
  form.append("file", file);
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", body: form });
  } catch {
    throw new ApiError(0, "تعذّر الاتصال — لم يُرفع الملف");
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(res.status, body?.error ?? "تعذّر رفع الملف");
  }
}
