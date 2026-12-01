import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { notifyUser } from "@/lib/push";

export const dynamic = "force-dynamic";

function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  const supplied = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!secret || !supplied) return false;
  const a = Buffer.from(secret);
  const b = Buffer.from(supplied);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Run daily. Sends one reminder on debt-cycle day 29, before the 30-day deadline. */
export async function GET(req: Request) {
  if (!authorized(req)) return NextResponse.json({ error: "غير مصرح" }, { status: 401 });

  const db = getSupabaseAdmin();
  const { data: workshops, error } = await db.from("users")
    .select("id,debt_started_at")
    .eq("role", "workshop")
    .eq("is_active", true)
    .gt("debt_balance", 0)
    .not("debt_started_at", "is", null)
    .is("debt_reminder_sent_at", null);

  if (error) {
    console.error("[cron/debt-reminders] workshops", error);
    return NextResponse.json({ error: "تعذر تحميل الورشات" }, { status: 500 });
  }

  const now = Date.now();
  const dueSoon = (workshops ?? []).filter((workshop) => {
    const startedAt = Date.parse(String(workshop.debt_started_at));
    if (!Number.isFinite(startedAt)) return false;
    const ageDays = (now - startedAt) / 86_400_000;
    return ageDays >= 29 && ageDays < 30;
  });

  let reminders = 0;
  const failures: string[] = [];

  for (let offset = 0; offset < dueSoon.length; offset += 25) {
    const batch = dueSoon.slice(offset, offset + 25);
    const results = await Promise.allSettled(batch.map(async (workshop) => {
      const userId = String(workshop.id);
      const startedAt = String(workshop.debt_started_at);
      const eventKey = `debt-due-soon:${userId}:${startedAt}`;
      await notifyUser({
        userId,
        type: "debt_due_soon",
        title: "اقترب موعد تسديد الدين",
        body: "تبقّى يوم واحد على انتهاء مهلة تسديد مستحقاتك.",
        eventKey,
        data: { screen: "dashboard" },
      });

      // notifyUser intentionally absorbs delivery errors; confirm the in-app
      // notification was persisted before marking this debt cycle as reminded.
      const { data: savedNotification, error: notificationCheckError } = await db
        .from("user_notifications")
        .select("id")
        .eq("user_id", userId)
        .eq("event_key", eventKey)
        .maybeSingle();
      if (notificationCheckError) throw notificationCheckError;
      if (!savedNotification?.id) {
        throw new Error("Debt reminder notification was not persisted");
      }

      const { error: updateError } = await db.from("users")
        .update({ debt_reminder_sent_at: new Date().toISOString() })
        .eq("id", userId)
        .is("debt_reminder_sent_at", null);
      if (updateError) throw updateError;
    }));

    results.forEach((result, index) => {
      if (result.status === "fulfilled") reminders += 1;
      else {
        failures.push(String(batch[index].id));
        console.error("[cron/debt-reminders] send failed", batch[index].id, result.reason);
      }
    });
  }

  return NextResponse.json({
    ok: failures.length === 0,
    reminders,
    failed: failures.length,
  }, { status: failures.length ? 500 : 200 });
}
