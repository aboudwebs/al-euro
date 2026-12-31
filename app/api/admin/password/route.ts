import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { getSession, hashPassword, verifyPassword, bumpTokenVersion, setSession, attachSessionCookie } from "@/lib/session";
import { newPasswordError } from "@/lib/password-policy";
import { RULES, rateHit, rateKey, rateReset, tooManyRequests } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(req: Request) {
  const session = await getSession().catch(() => null);
  if (!session || session.role !== "admin") {
    return NextResponse.json({ error: "يجب تسجيل الدخول بحساب مدير" }, { status: 401, headers: NO_STORE });
  }

  let body: Record<string, unknown>;
  try {
    const value = await req.json();
    body = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return NextResponse.json({ error: "بيانات الطلب غير صالحة" }, { status: 400, headers: NO_STORE });
  }

  const currentPassword = typeof body.currentPassword === "string" ? body.currentPassword : "";
  const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";
  const policyError = newPasswordError(newPassword);
  if (!currentPassword || currentPassword.length > 128) {
    return NextResponse.json({ error: "أدخل كلمة المرور الحالية" }, { status: 400, headers: NO_STORE });
  }
  if (policyError) return NextResponse.json({ error: policyError }, { status: 400, headers: NO_STORE });
  if (currentPassword === newPassword) {
    return NextResponse.json({ error: "كلمة المرور الجديدة يجب أن تختلف عن الحالية" }, { status: 400, headers: NO_STORE });
  }

  const db = getSupabaseAdmin();
  const { data: user, error } = await db.from("users")
    .select("id, role, name, phone, is_active, password_hash")
    .eq("id", session.id).maybeSingle();
  if (error || !user) {
    console.error("[api/admin/password] account lookup:", error);
    return NextResponse.json({ error: "تعذر التحقق من الحساب" }, { status: 503, headers: NO_STORE });
  }
  if (!user.is_active || user.role !== "admin") {
    return NextResponse.json({ error: "الحساب غير مخوّل لهذه العملية" }, { status: 403, headers: NO_STORE });
  }
  if (!user.password_hash || !verifyPassword(String(user.password_hash), currentPassword)) {
    const key = rateKey("admin-password-change", session.id);
    const limited = await rateHit(key, RULES.loginFailPerAccount);
    return limited.allowed
      ? NextResponse.json({ error: "كلمة المرور الحالية غير صحيحة" }, { status: 403, headers: NO_STORE })
      : tooManyRequests(limited.retryAfter);
  }

  const key = rateKey("admin-password-change", session.id);
  await rateReset(key);
  const nextHash = hashPassword(newPassword);
  const { data: updated, error: updateError } = await db.from("users")
    .update({ password_hash: nextHash })
    .eq("id", session.id)
    .eq("password_hash", user.password_hash)
    .select("id")
    .maybeSingle();
  if (updateError || !updated) {
    console.error("[api/admin/password] password update:", updateError);
    return NextResponse.json({ error: "تعذر تغيير كلمة المرور. أعد المحاولة." }, { status: 409, headers: NO_STORE });
  }

  try {
    await bumpTokenVersion(session.id);
    const token = await setSession({
      id: session.id,
      role: "admin",
      name: user.name ?? session.name,
      phone: user.phone ?? session.phone,
    });
    const response = NextResponse.json({ ok: true, message: "تم تغيير كلمة المرور وتسجيل الخروج من الأجهزة الأخرى" }, { headers: NO_STORE });
    return attachSessionCookie(response, token);
  } catch (err) {
    console.error("[api/admin/password] session refresh:", err);
    return NextResponse.json({ ok: true, message: "تم تغيير كلمة المرور. سجّل الدخول مجدداً." }, { headers: NO_STORE });
  }
}
