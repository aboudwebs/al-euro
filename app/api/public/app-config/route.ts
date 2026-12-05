export const dynamic = "force-dynamic";

const DEFAULT_SUPPORT_WHATSAPP = "963982026134";
const SUPPORT_MESSAGE = "أريد التواصل مع دعم اليورو";

export async function GET() {
  const configured = (process.env.EURO_SUPPORT_WHATSAPP ?? DEFAULT_SUPPORT_WHATSAPP).trim();
  const supportWhatsApp = /^\d{8,15}$/.test(configured)
    ? configured
    : DEFAULT_SUPPORT_WHATSAPP;

  return Response.json(
    { supportWhatsApp, supportMessage: SUPPORT_MESSAGE },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store, no-cache, must-revalidate",
      },
    }
  );
}
