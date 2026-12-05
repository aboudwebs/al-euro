import { reply } from "@/lib/account-api";

export const dynamic = "force-dynamic";

export async function GET() {
  const phone = (process.env.SUPPORT_WHATSAPP ?? "").replace(/\D/g, "");
  return reply({
    whatsappPhone: phone.length >= 8 ? phone : null,
    message: "أريد التواصل مع دعم اليورو",
  }, 200, { "Cache-Control": "no-store" });
}
