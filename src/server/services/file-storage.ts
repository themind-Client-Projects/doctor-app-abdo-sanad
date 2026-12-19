import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

/**
 * File storage — the bytes behind owner's answers #19, #29, #30, #41 and #54.
 *
 * ONE private bucket. Nothing in it is ever public: every file is opened
 * through /api/files/[id], which checks who is asking against the file's row
 * and only then hands out a link that expires in minutes.
 *
 * OFF without the key. `SUPABASE_SERVICE_ROLE_KEY` is not set yet, so
 * `storageReady()` is false and every upload answers «التخزين غير مفعّل بعد»
 * instead of crashing; everything else in the app is unaffected. Adding the key
 * (and restarting) is all it takes — the bucket is created on first use.
 *
 * The driver is swappable so the rules around it — who may upload, see, delete,
 * approve — are tested without a key or a network.
 */

export const BUCKET = "warid-files";

/** «الحجم الأقصى: 10 MB للملف الواحد» — #30, applied to every upload. */
export const MAX_BYTES = 10 * 1024 * 1024;

/** How long a link handed to the browser works. */
export const SIGNED_URL_SECONDS = 10 * 60;

export type StorageDriver = {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  signedUrl(key: string, seconds: number): Promise<string>;
  remove(key: string): Promise<void>;
};

let override: StorageDriver | null = null;

/** Tests only: replace the driver (an in-memory one), or restore with null. */
export function setStorageDriverForTests(driver: StorageDriver | null) {
  override = driver;
}

export function storageReady(): boolean {
  if (override) return true;
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

export class StorageError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 413 | 415 | 503,
    message: string
  ) {
    super(message);
    this.name = "StorageError";
  }
}

let bucketChecked = false;

function supabaseDriver(): StorageDriver {
  const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const ensureBucket = async () => {
    if (bucketChecked) return;
    const { data } = await client.storage.getBucket(BUCKET);
    if (!data) {
      const { error } = await client.storage.createBucket(BUCKET, { public: false, fileSizeLimit: MAX_BYTES });
      if (error && !/already exists/i.test(error.message)) throw new Error(`Bucket: ${error.message}`);
    }
    bucketChecked = true;
  };
  return {
    async put(key, bytes, contentType) {
      await ensureBucket();
      const { error } = await client.storage.from(BUCKET).upload(key, bytes, { contentType, upsert: false });
      if (error) throw new Error(`Upload failed: ${error.message}`);
    },
    async signedUrl(key, seconds) {
      const { data, error } = await client.storage.from(BUCKET).createSignedUrl(key, seconds);
      if (error || !data) throw new Error(`Signed URL failed: ${error?.message ?? "no url"}`);
      return data.signedUrl;
    },
    async remove(key) {
      const { error } = await client.storage.from(BUCKET).remove([key]);
      if (error) throw new Error(`Delete failed: ${error.message}`);
    },
  };
}

export function driver(): StorageDriver {
  if (override) return override;
  if (!storageReady()) throw new StorageError(503, "التخزين غير مفعّل بعد — أضف مفتاح التخزين أولاً");
  return supabaseDriver();
}

/* ------------------------------ file checks ------------------------------- */

/** What a file really is, read from its first bytes — never from the browser's word. */
export function sniff(bytes: Uint8Array): "application/pdf" | "image/jpeg" | "image/png" | null {
  if (bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d) {
    return "application/pdf"; // %PDF-
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  return null;
}

export type Accept = "pdf+image" | "image";

/**
 * Read an uploaded `File` and check it: size, and real type. «الأنواع
 * المسموحة: PDF والصور (JPG, PNG)» (#30); photos and letterheads take images.
 */
export async function readUpload(file: unknown, accept: Accept) {
  if (!(file instanceof Blob)) throw new StorageError(400, "اختر ملفاً");
  if (file.size === 0) throw new StorageError(400, "الملف فارغ");
  if (file.size > MAX_BYTES) throw new StorageError(413, "الحد الأقصى لحجم الملف 10 ميغابايت");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = sniff(bytes);
  if (!type || (accept === "image" && type === "application/pdf")) {
    throw new StorageError(415, accept === "image" ? "الصورة يجب أن تكون JPG أو PNG" : "الملف يجب أن يكون PDF أو صورة JPG/PNG");
  }
  const rawName = (file as File).name || "ملف";
  // A display name only — the storage key never contains it.
  const name = rawName.replace(/[\\/\u0000-\u001f]/g, "_").slice(0, 120);
  return { bytes, contentType: type, size: file.size, name };
}

const EXT = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" } as const;

/** A key the client never chooses: purpose / random id . real extension. */
export function newKey(purpose: string, contentType: keyof typeof EXT): string {
  return `${purpose.toLowerCase()}/${randomUUID()}.${EXT[contentType]}`;
}
