import { reply } from "@/lib/account-api";

export const dynamic = "force-dynamic";

// Render environment variables can change either contact without an app release.
const DEFAULT_SUPPORT_WHATSAPP = "963950583939";
const DEFAULT_SALES_WHATSAPP = "963950583311";

function normalizePhone(value: string | undefined, fallback: string): string {
  const phone = (value || fallback).replace(/\D/g, "");
  return phone.length >= 8 ? phone : fallback;
}

export async function GET() {
  return reply({
    whatsappPhone: normalizePhone(process.env.SUPPORT_WHATSAPP?.trim(), DEFAULT_SUPPORT_WHATSAPP),
    salesWhatsappPhone: normalizePhone(process.env.SALES_WHATSAPP?.trim(), DEFAULT_SALES_WHATSAPP),
    message: "أريد التواصل مع دعم اليورو",
  });
}
