import { reply } from "@/lib/account-api";

export const dynamic = "force-dynamic";

// Keep the existing public support number as a safe default.
// Render's SUPPORT_WHATSAPP overrides it without requiring a mobile app release.
const DEFAULT_SUPPORT_WHATSAPP = "963982026134";

export async function GET() {
  const configuredPhone = process.env.SUPPORT_WHATSAPP?.trim();
  const phone = (configuredPhone || DEFAULT_SUPPORT_WHATSAPP).replace(/\D/g, "");
  return reply({
    whatsappPhone: phone.length >= 8 ? phone : DEFAULT_SUPPORT_WHATSAPP,
    message: "أريد التواصل مع دعم اليورو",
  });
}
