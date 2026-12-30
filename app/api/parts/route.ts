import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { publicJsonResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** Public read-only catalog for guests and signed-in customers: active rows of the parts table. */
export async function GET(req: Request) {
  try {
    const db = getSupabaseAdmin();
    const FIELDS = "id, name, brand, compatible_brands, name_en, brand_en, model, years, oem_number, alt_grade, price, stock, branch, image_url";
    const list = (fields: string) => db.from("parts").select(fields).eq("is_active", true).order("name", { ascending: true });
    // `category` comes from supabase/updates_2026_10.sql; without it the catalogue still loads (no sections).
    let { data, error } = await list(`${FIELDS}, category`);
    if (error?.code === "42703") ({ data, error } = await list(FIELDS.replace(", category", "")));
    if (error?.code === "42703") ({ data, error } = await list(FIELDS.replace(", compatible_brands", "").replace(", category", "")));
    if (error?.code === "42703") ({ data, error } = await list(FIELDS.replace(", name_en, brand_en", "")));

    if (error) {
      console.error("[api/parts] select:", error);
      return NextResponse.json({ error: "تعذر تحميل الكتالوج" }, { status: 500, headers: NO_STORE });
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const parts = ((data ?? []) as any[]).map((p) => ({
      id: String(p.id),
      name: p.name,
      brand: p.brand,
      compatible_brands: Array.isArray(p.compatible_brands) ? p.compatible_brands : [],
      name_en: typeof p.name_en === "string" ? p.name_en : null,
      brand_en: typeof p.brand_en === "string" ? p.brand_en : null,
      pn: p.oem_number,
      price: Number(p.price),
      stock: Number(p.stock),
      model: p.model || "",
      years: p.years || "",
      altGrade: p.alt_grade ?? null,
      branch: p.branch || "",
      category: typeof p.category === "string" && p.category.trim() ? p.category.trim() : null,
      // image_url may hold a public URL; private storage paths are not exposed to customers here.
      image: typeof p.image_url === "string" && /^https?:\/\//.test(p.image_url) ? p.image_url : null,
    }));

    return publicJsonResponse(req, { parts });
  } catch (err) {
    console.error("[api/parts] GET:", err);
    return NextResponse.json({ error: "تعذر تحميل الكتالوج" }, { status: 500, headers: NO_STORE });
  }
}
