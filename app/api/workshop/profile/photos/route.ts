import { requireUser, readBody, reply, dbError, isUuid } from "@/lib/account-api";
import { getSupabaseAdmin } from "@/lib/supabase";
import { readFormDataLimited, BodyTooLargeError } from "@/lib/http";
import { removeImage, storeImage } from "@/lib/uploads";

export const dynamic = "force-dynamic";
const BUCKET = "workshop-photos";

export async function POST(req: Request) {
  let uploadedPath: string | null = null;
  try {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;
    if (auth.user.role !== "workshop") return reply({ error: "هذه الخدمة مخصصة لحسابات الورشات" }, 403);

    let form: FormData;
    try {
      form = await readFormDataLimited(req);
    } catch (error) {
      if (error instanceof BodyTooLargeError) return reply({ error: "حجم الصور كبير جداً" }, 413);
      return reply({ error: "بيانات رفع الصورة غير صالحة" }, 400);
    }

    const file = form.get("image");
    if (!file || typeof file === "string" || file.size === 0) {
      return reply({ error: "اختر صورة للورشة أولاً" }, 400);
    }

    const db = getSupabaseAdmin();
    const { count, error: countError } = await db
      .from("workshop_photos")
      .select("id", { count: "exact", head: true })
      .eq("workshop_id", auth.user.id);
    if (countError) return dbError("workshop photo count", countError);
    if ((count ?? 0) >= 8) return reply({ error: "وصلت الورشة إلى الحد الأقصى: 8 صور" }, 409);

    const stored = await storeImage(BUCKET, auth.user.id, file, { public: true });
    if (!stored.ok) return reply({ error: stored.error }, stored.status);
    uploadedPath = stored.path;

    const { data: photo, error: insertError } = await db
      .from("workshop_photos")
      .insert({
        workshop_id: auth.user.id,
        storage_path: stored.path,
        display_order: count ?? 0,
        is_primary: false,
      })
      .select("id,storage_path,display_order,is_primary,created_at")
      .single();

    if (insertError || !photo) {
      const storageCleaned = await removeImage(BUCKET, uploadedPath);
      uploadedPath = null;
      if (!storageCleaned) {
        console.error("[api/workshop/profile/photos] orphaned upload after failed DB insert:", stored.path);
        return reply({ error: "تعذر حفظ الصورة وتنظيف الملف المؤقت؛ أُبلغ الدعم الفني" }, 500);
      }
      if (insertError?.message.includes("ثماني") || insertError?.message.includes("eight")) {
        return reply({ error: "وصلت الورشة إلى الحد الأقصى: 8 صور" }, 409);
      }
      console.error("[api/workshop/profile/photos] insert:", insertError);
      return reply({ error: "تعذر حفظ صورة الورشة" }, 500);
    }

    if ((count ?? 0) === 0) {
      const { error: primaryError } = await db.rpc("set_workshop_primary_photo", {
        p_workshop_id: auth.user.id,
        p_photo_id: photo.id,
      });
      if (primaryError) {
        console.error("[api/workshop/profile/photos] set first primary:", primaryError);
        const { error: rollbackError } = await db
          .from("workshop_photos")
          .delete()
          .eq("id", photo.id)
          .eq("workshop_id", auth.user.id);
        if (rollbackError) {
          console.error("[api/workshop/profile/photos] first primary rollback:", rollbackError);
          uploadedPath = null;
          return reply({ error: "تعذر تثبيت الصورة الرئيسية؛ الصورة محفوظة وتحتاج مراجعة الدعم" }, 500);
        }
        const storageCleaned = await removeImage(BUCKET, uploadedPath);
        uploadedPath = null;
        if (!storageCleaned) {
          console.error("[api/workshop/profile/photos] orphaned upload after primary rollback:", stored.path);
          return reply({ error: "تعذر تعيين الصورة الرئيسية وتنظيف الملف المؤقت؛ أُبلغ الدعم الفني" }, 500);
        }
        return reply({ error: "تعذر تعيين الصورة الرئيسية، حاول رفع الصورة مجدداً" }, 500);
      }
      photo.is_primary = true;
    }

    uploadedPath = null;
    return reply({
      ok: true,
      photo: {
        id: photo.id,
        url: db.storage.from(BUCKET).getPublicUrl(photo.storage_path).data.publicUrl,
        displayOrder: photo.display_order,
        isPrimary: photo.is_primary,
        createdAt: photo.created_at,
      },
    }, 201);
  } catch (error) {
    await removeImage(BUCKET, uploadedPath);
    console.error("[api/workshop/profile/photos] POST:", error);
    return reply({ error: "تعذر رفع صورة الورشة" }, 500);
  }
}

export async function PUT(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;
    if (auth.user.role !== "workshop") return reply({ error: "هذه الخدمة مخصصة لحسابات الورشات" }, 403);

    const body = await readBody(req);
    const photoId = body?.photoId;
    if (!isUuid(photoId)) return reply({ error: "معرّف الصورة غير صالح" }, 400);

    const db = getSupabaseAdmin();
    const { error } = await db.rpc("set_workshop_primary_photo", {
      p_workshop_id: auth.user.id,
      p_photo_id: photoId,
    });
    if (error) {
      if (error.message.includes("غير موجودة")) return reply({ error: error.message }, 404);
      return dbError("set workshop primary photo", error);
    }
    return reply({ ok: true });
  } catch (error) {
    console.error("[api/workshop/profile/photos] PUT:", error);
    return reply({ error: "تعذر تغيير الصورة الرئيسية" }, 500);
  }
}

export async function DELETE(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;
    if (auth.user.role !== "workshop") return reply({ error: "هذه الخدمة مخصصة لحسابات الورشات" }, 403);

    const photoId = new URL(req.url).searchParams.get("photoId");
    if (!isUuid(photoId)) return reply({ error: "معرّف الصورة غير صالح" }, 400);

    const db = getSupabaseAdmin();
    const { data, error } = await db.rpc("delete_workshop_photo", {
      p_workshop_id: auth.user.id,
      p_photo_id: photoId,
    });
    if (error) {
      if (error.message.includes("غير موجودة")) return reply({ error: error.message }, 404);
      return dbError("delete workshop photo", error);
    }

    const result = Array.isArray(data) ? data[0] : data;
    if (!result?.deleted_storage_path) return reply({ error: "تعذر تأكيد حذف الصورة" }, 500);

    const storageCleaned = await removeImage(BUCKET, result.deleted_storage_path);
    if (!storageCleaned) {
      console.error("[api/workshop/profile/photos] database row deleted but storage cleanup is pending:", result.deleted_storage_path);
      return reply({
        ok: true,
        primaryPhotoId: result.primary_photo_id ?? null,
        storageCleanupPending: true,
      });
    }
    return reply({ ok: true, primaryPhotoId: result.primary_photo_id ?? null });
  } catch (error) {
    console.error("[api/workshop/profile/photos] DELETE:", error);
    return reply({ error: "تعذر حذف صورة الورشة" }, 500);
  }
}
