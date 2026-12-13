import { requireUser, reply, dbError } from "@/lib/account-api";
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
      if (error instanceof BodyTooLargeError) return reply({ error: "حجم الصورة كبير جداً" }, 413);
      return reply({ error: "بيانات رفع الصورة غير صالحة" }, 400);
    }
    const file = form.get("image");
    if (!file || typeof file === "string" || file.size === 0) {
      return reply({ error: "اختر صورة رمزية للورشة أولاً" }, 400);
    }

    const db = getSupabaseAdmin();
    const stored = await storeImage(BUCKET, auth.user.id, file, { public: true });
    if (!stored.ok) return reply({ error: stored.error }, stored.status);
    uploadedPath = stored.path;

    const { data: current, error: readError } = await db
      .from("workshop_profiles")
      .select("avatar_path")
      .eq("workshop_id", auth.user.id)
      .maybeSingle();
    if (readError) {
      await removeImage(BUCKET, uploadedPath);
      uploadedPath = null;
      return dbError("workshop avatar current path", readError);
    }

    const { error: saveError } = await db.from("workshop_profiles").upsert({
      workshop_id: auth.user.id,
      avatar_path: stored.path,
      updated_at: new Date().toISOString(),
    }, { onConflict: "workshop_id" });
    if (saveError) {
      await removeImage(BUCKET, uploadedPath);
      uploadedPath = null;
      return dbError("workshop avatar save", saveError);
    }

    uploadedPath = null;
    const cleanupPending = current?.avatar_path
      ? !(await removeImage(BUCKET, current.avatar_path))
      : false;
    return reply({
      ok: true,
      avatarUrl: db.storage.from(BUCKET).getPublicUrl(stored.path).data.publicUrl,
      storageCleanupPending: cleanupPending,
    }, 201);
  } catch (error) {
    await removeImage(BUCKET, uploadedPath);
    console.error("[api/workshop/profile/avatar] POST:", error);
    return reply({ error: "تعذر رفع الصورة الرمزية للورشة" }, 500);
  }
}

export async function DELETE() {
  try {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;
    if (auth.user.role !== "workshop") return reply({ error: "هذه الخدمة مخصصة لحسابات الورشات" }, 403);

    const db = getSupabaseAdmin();
    const { data: current, error: readError } = await db
      .from("workshop_profiles")
      .select("avatar_path")
      .eq("workshop_id", auth.user.id)
      .maybeSingle();
    if (readError) return dbError("workshop avatar current path", readError);
    if (!current?.avatar_path) return reply({ ok: true, avatarUrl: null });

    const { error: updateError } = await db.from("workshop_profiles")
      .update({ avatar_path: null, updated_at: new Date().toISOString() })
      .eq("workshop_id", auth.user.id);
    if (updateError) return dbError("workshop avatar delete", updateError);

    const cleaned = await removeImage(BUCKET, current.avatar_path);
    return reply({ ok: true, avatarUrl: null, storageCleanupPending: !cleaned });
  } catch (error) {
    console.error("[api/workshop/profile/avatar] DELETE:", error);
    return reply({ error: "تعذر حذف الصورة الرمزية للورشة" }, 500);
  }
}
