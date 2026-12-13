import { requireUser, readBody, reply, optText, dbError } from "@/lib/account-api";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";
const CATEGORIES = ["orders", "account", "payment", "workshop", "technical", "other"] as const;

export async function GET() {
  try {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { data, error } = await getSupabaseAdmin()
      .from("support_tickets")
      .select("id,category,subject,message,status,admin_reply,replied_at,created_at,updated_at")
      .eq("user_id", auth.user.id)
      .order("created_at", { ascending: false })
      .limit(50);

    if (error) return dbError("support tickets GET", error);
    return reply({ tickets: data ?? [] });
  } catch (error) {
    console.error("[api/support/tickets] GET:", error);
    return reply({ error: "تعذر تحميل طلبات الدعم" }, 500);
  }
}

export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const body = await readBody(req);
    if (!body) return reply({ error: "بيانات الطلب غير صالحة" }, 400);

    const category = typeof body.category === "string" ? body.category : "";
    const subject = optText(body, "subject", "عنوان الطلب", 120);
    const message = optText(body, "message", "وصف المشكلة", 3000);
    if (subject.error) return reply({ error: subject.error }, 400);
    if (message.error) return reply({ error: message.error }, 400);
    if (!CATEGORIES.includes(category as (typeof CATEGORIES)[number])) {
      return reply({ error: "اختر تصنيفاً صحيحاً للمشكلة" }, 400);
    }
    if (!subject.value || subject.value.length < 3) return reply({ error: "عنوان الطلب قصير جداً" }, 400);
    if (!message.value || message.value.length < 10) return reply({ error: "اكتب تفاصيل أكثر عن المشكلة (10 أحرف على الأقل)" }, 400);

    const { data, error } = await getSupabaseAdmin()
      .from("support_tickets")
      .insert({
        user_id: auth.user.id,
        category,
        subject: subject.value,
        message: message.value,
      })
      .select("id,category,subject,message,status,admin_reply,replied_at,created_at,updated_at")
      .single();

    if (error) return dbError("support tickets POST", error);
    return reply({ ok: true, ticket: data }, 201);
  } catch (error) {
    console.error("[api/support/tickets] POST:", error);
    return reply({ error: "تعذر إرسال طلب الدعم" }, 500);
  }
}
