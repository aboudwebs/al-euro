import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { publicJsonResponse } from "@/lib/http";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };
const PHOTO_BUCKET = "workshop-photos";

/**
 * Public workshop directory.
 * Only active workshop accounts are visible; private account fields are never selected.
 */
export async function GET(req: Request) {
  try {
    const db = getSupabaseAdmin();
    const { data, error } = await db
      .from("users")
      .select("id, name, phone, city, specs, is_commercial_verified")
      .eq("role", "workshop")
      .eq("is_active", true)
      .order("name", { ascending: true });

    if (error) {
      console.error("[api/workshops] users select:", error);
      return NextResponse.json({ error: "تعذر تحميل دليل الورشات" }, { status: 500, headers: NO_STORE });
    }

    const rows = data ?? [];
    const ids = rows.map((row) => String(row.id));
    if (ids.length === 0) {
      return publicJsonResponse(req, { workshops: [] });
    }

    const [profilesResult, photosResult, ordersResult] = await Promise.all([
      db.from("workshop_profiles")
        .select("workshop_id,description,whatsapp_phone,area,address,working_hours,latitude,longitude,avatar_path,is_listed")
        .in("workshop_id", ids),
      db.from("workshop_photos")
        .select("id,workshop_id,storage_path,display_order,is_primary,created_at")
        .in("workshop_id", ids)
        .order("is_primary", { ascending: false })
        .order("display_order", { ascending: true })
        .order("created_at", { ascending: true }),
      db.from("orders")
        .select("user_id,items")
        .in("user_id", ids)
        .eq("status", "delivered"),
    ]);

    if (profilesResult.error || photosResult.error) {
      console.error("[api/workshops] profile/gallery select:", profilesResult.error || photosResult.error);
      return NextResponse.json({ error: "تعذر تحميل تفاصيل الورشات" }, { status: 500, headers: NO_STORE });
    }

    const orderStats = new Map<string, { completedOrdersCount: number; pulledPartsCount: number }>();
    if (ordersResult.error) {
      console.error("[api/workshops] orders aggregate select:", ordersResult.error);
    } else {
      for (const order of ordersResult.data ?? []) {
        const workshopId = String(order.user_id);
        const current = orderStats.get(workshopId) ?? { completedOrdersCount: 0, pulledPartsCount: 0 };
        current.completedOrdersCount += 1;
        let partsInOrder = 0;
        if (Array.isArray(order.items)) {
          for (const item of order.items) {
            const qty = Number((item as Record<string, unknown> | null)?.qty);
            if (Number.isFinite(qty) && qty > 0) {
              partsInOrder += Math.floor(qty);
            }
          }
        }
        current.pulledPartsCount += partsInOrder;
        orderStats.set(workshopId, current);
      }
    }

    const profiles = new Map((profilesResult.data ?? []).map((profile) => [String(profile.workshop_id), profile]));
    const photosByWorkshop = new Map<string, Array<Record<string, unknown>>>();
    for (const photo of photosResult.data ?? []) {
      const workshopId = String(photo.workshop_id);
      const list = photosByWorkshop.get(workshopId) ?? [];
      list.push({
        id: photo.id,
        url: db.storage.from(PHOTO_BUCKET).getPublicUrl(photo.storage_path).data.publicUrl,
        displayOrder: photo.display_order,
        isPrimary: photo.is_primary,
      });
      photosByWorkshop.set(workshopId, list);
    }

    const baseWorkshops = rows.map((row) => {
      const id = String(row.id);
      const profile = profiles.get(id);
      const stats = orderStats.get(id);
      const phone = typeof row.phone === "string" ? row.phone.trim() : "";
      const specs = Array.isArray(row.specs)
        ? row.specs.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean)
        : [];
      return {
        id,
        name: typeof row.name === "string" ? row.name.trim() : "",
        city: typeof row.city === "string" ? row.city.trim() : "",
        specs,
        phone,
        whatsappPhone: typeof profile?.whatsapp_phone === "string" && profile.whatsapp_phone.trim()
          ? profile.whatsapp_phone.trim()
          : phone,
        avatarUrl: profile?.avatar_path
          ? db.storage.from(PHOTO_BUCKET).getPublicUrl(profile.avatar_path).data.publicUrl
          : null,
        description: profile?.description ?? "",
        area: profile?.area ?? "",
        address: profile?.address ?? "",
        workingHours: profile?.working_hours ?? "",
        latitude: profile?.latitude ?? null,
        longitude: profile?.longitude ?? null,
        photos: photosByWorkshop.get(id) ?? [],
        completedOrdersCount: stats?.completedOrdersCount ?? 0,
        pulledPartsCount: stats?.pulledPartsCount ?? 0,
        isCommercialVerified: Boolean(row.is_commercial_verified),
      };
    }).filter((row) => row.name && row.phone && profiles.get(row.id)?.is_listed !== false);

    const topWorkshopIds = new Set(
      [...baseWorkshops]
        .filter((item) => item.pulledPartsCount > 0 || item.completedOrdersCount > 0)
        .sort(
          (a, b) =>
            (b.pulledPartsCount - a.pulledPartsCount) ||
            (b.completedOrdersCount - a.completedOrdersCount),
        )
        .slice(0, 5)
        .map((item) => item.id),
    );

    const workshops = baseWorkshops.map((item) => ({
      ...item,
      isTopWorkshop: topWorkshopIds.has(item.id),
    }));

    return publicJsonResponse(req, { workshops });
  } catch (err) {
    console.error("[api/workshops] GET:", err);
    return NextResponse.json({ error: "تعذر تحميل دليل الورشات" }, { status: 500, headers: NO_STORE });
  }
}
