import { requireUser, readBody, reply, dbError } from "@/lib/account-api";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;
    if (auth.user.role !== "workshop") {
      return reply({ error: "هذه الخدمة مخصصة لحسابات الورشات" }, 403);
    }

    const body = await readBody(req);
    if (!body || typeof body.isListed !== "boolean") {
      return reply({ error: "حالة ظهور الورشة غير صالحة" }, 400);
    }

    const db = getSupabaseAdmin();
    const { error } = await db
      .from("workshop_profiles")
      .upsert(
        { workshop_id: auth.user.id, is_listed: body.isListed, updated_at: new Date().toISOString() },
        { onConflict: "workshop_id" },
      );

    if (error) return dbError("workshop listing visibility update", error);
    return reply({
      ok: true,
      isListed: body.isListed,
      message: body.isListed ? "تم تفعيل ظهور الورشة في الدليل" : "تم إخفاء الورشة من دليل الصيانة",
    });
  } catch (error) {
    console.error("[api/workshop/profile/listing] POST:", error);
    return reply({ error: "تعذر تحديث ظهور الورشة" }, 500);
  }
}
