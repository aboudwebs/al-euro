import { requireStaffAccess } from "@/lib/admin-guard";\nimport { readBody, reply, optText, dbError, isUuid } from "@/lib/account-api";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";
const STATUSES = ["open", "in_progress", "answered", "closed"] as const;

export async function GET() {
  try {
    const auth = await requireUser({ allowAdmin: true });
    if (!auth.ok) return auth.response;
    if (auth.user.role !== "admin") return reply({ error: "غير مصرح" }, 403);

    const { data, error } = await getSupabaseAdmin()
      .from("support_tickets")
      .select("id,user_id,category,subject,message,status,admin_reply,replied_at,created_at,updated_at")
      .order("created_at", { ascending: false })
      .limit(200);
    if (error) return dbError("admin support tickets GET", error);
    return reply({ tickets: data ?? [] });
  } catch (error) {
    console.error("[api/admin/support/tickets] GET:", error);
    return reply({ error: "تعذر تحميل طلبات الدعم" }, 500);
  }
}

export async function PUT(req: Request) {
  try {
    const auth = await requireUser({ allowAdmin: true });
    if (!auth.ok) return auth.response;
    if (auth.user.role !== "admin") return reply({ error: "غير مصرح" }, 403);

    const body = await readBody(req);
    if (!body || !isUuid(body.id)) return reply({ error: "معرّف الطلب غير صالح" }, 400);
    const status = typeof body.status === "string" ? body.status : "";
    const adminReply = optText(body, "adminReply", "الرد", 3000);
    if (adminReply.error) return reply({ error: adminReply.error }, 400);
    if (!STATUSES.includes(status as (typeof STATUSES)[number])) {
      return reply({ error: "حالة الطلب غير صالحة" }, 400);
    }

    const update: Record<string, unknown> = {
      status,
      updated_at: new Date().toISOString(),
    };
    if (adminReply.value !== undefined) {
      update.admin_reply = adminReply.value;
      update.replied_at = adminReply.value ? new Date().toISOString() : null;
    }
    const { data, error } = await getSupabaseAdmin()
      .from("support_tickets")
      .update(update)
      .eq("id", body.id)
      .select("id,user_id,category,subject,message,status,admin_reply,replied_at,created_at,updated_at")
      .maybeSingle();
    if (error) return dbError("admin support ticket PUT", error);
    if (!data) return reply({ error: "طلب الدعم غير موجود" }, 404);
    return reply({ ok: true, ticket: data });
  } catch (error) {
    console.error("[api/admin/support/tickets] PUT:", error);
    return reply({ error: "تعذر تحديث طلب الدعم" }, 500);
  }
}
