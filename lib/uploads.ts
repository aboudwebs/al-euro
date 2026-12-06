import crypto from "crypto";
import { getSupabaseAdmin } from "@/lib/supabase";

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export type ImageKind = { ext: "jpg" | "png" | "webp"; type: string };

/** Detects the real image type from the file's first bytes (the client-supplied MIME type is not trusted). */
export function sniffImage(bytes: Uint8Array): ImageKind | null {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { ext: "jpg", type: "image/jpeg" };
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return { ext: "png", type: "image/png" };
  if (bytes.length > 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return { ext: "webp", type: "image/webp" };
  return null;
}

export type UploadResult = { ok: true; path: string } | { ok: false; status: number; error: string };

/**
 * Validates the actual image bytes and stores the file as `<userId>/<uuid>.<ext>`.
 * Buckets are private by default; public galleries must explicitly pass `opts.public`.
 * Returns the storage path so each caller can persist it using its own data model.
 */
export async function storeImage(bucket: string, userId: string, file: unknown, opts: { public?: boolean } = {}): Promise<UploadResult> {
  if (!file || typeof file !== "object" || !("arrayBuffer" in file)) {
    return { ok: false, status: 400, error: "ملف الصورة غير صالح" };
  }
  const blob = file as Blob;
  if (blob.size > MAX_IMAGE_BYTES) return { ok: false, status: 413, error: "حجم الصورة يجب ألا يتجاوز 5 ميغابايت" };

  const bytes = new Uint8Array(await blob.arrayBuffer());
  const kind = sniffImage(bytes);
  if (!kind) return { ok: false, status: 415, error: "صيغة الصورة غير مدعومة (JPG أو PNG أو WebP)" };

  const db = getSupabaseAdmin();
  if (opts.public === true) {
    const { data: bucketInfo, error: bucketLookupError } = await db.storage.getBucket(bucket);
    if (bucketLookupError && /bucket not found|not found/i.test(bucketLookupError.message)) {
      const created = await db.storage.createBucket(bucket, {
        public: true,
        fileSizeLimit: MAX_IMAGE_BYTES,
        allowedMimeTypes: ["image/jpeg", "image/png", "image/webp"],
      });
      if (created.error && !/already exists/i.test(created.error.message)) {
        console.error(`[uploads] createBucket(${bucket}):`, created.error);
        return { ok: false, status: 500, error: "تعذر تجهيز مساحة تخزين الصور على الخادم" };
      }
      if (created.error) {
        const { data: existing, error: existingError } = await db.storage.getBucket(bucket);
        if (existingError || !existing) {
          console.error(`[uploads] getBucket(${bucket}):`, existingError);
          return { ok: false, status: 500, error: "تعذر تجهيز مساحة تخزين الصور على الخادم" };
        }
        if (!existing.public) {
          const updated = await db.storage.updateBucket(bucket, { public: true, fileSizeLimit: MAX_IMAGE_BYTES, allowedMimeTypes: ["image/jpeg", "image/png", "image/webp"] });
          if (updated.error) {
            console.error(`[uploads] updateBucket(${bucket}):`, updated.error);
            return { ok: false, status: 500, error: "تعذر تجهيز مساحة تخزين الصور على الخادم" };
          }
        }
      }
    } else if (bucketLookupError || !bucketInfo) {
      console.error(`[uploads] getBucket(${bucket}):`, bucketLookupError);
      return { ok: false, status: 500, error: "تعذر تجهيز مساحة تخزين الصور على الخادم" };
    } else if (!bucketInfo.public) {
      const updated = await db.storage.updateBucket(bucket, { public: true, fileSizeLimit: MAX_IMAGE_BYTES, allowedMimeTypes: ["image/jpeg", "image/png", "image/webp"] });
      if (updated.error) {
        console.error(`[uploads] updateBucket(${bucket}):`, updated.error);
        return { ok: false, status: 500, error: "تعذر تجهيز مساحة تخزين الصور على الخادم" };
      }
    }
  }

  const path = `${userId}/${crypto.randomUUID()}.${kind.ext}`;
  const { error } = await db.storage.from(bucket).upload(path, bytes, { contentType: kind.type });
  if (error) {
    console.error(`[uploads] upload(${bucket}):`, error);
    return { ok: false, status: 500, error: "تعذر رفع الصورة، حاول مجدداً" };
  }
  return { ok: true, path };
}

export async function removeImage(bucket: string, path: string | null): Promise<boolean> {
  if (!path) return true;
  try {
    const { error } = await getSupabaseAdmin().storage.from(bucket).remove([path]);
    if (error) {
      console.error(`[uploads] remove(${bucket}, ${path}):`, error);
      return false;
    }
    return true;
  } catch (error) {
    console.error(`[uploads] remove(${bucket}, ${path}) threw:`, error);
    return false;
  }
}
