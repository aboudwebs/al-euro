import { NextResponse } from "next/server";
import { requireUser, readBody, reply, optText, cleanPhone, dbError } from "@/lib/account-api";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";

const SPECS = ["Mercedes-Benz", "BMW", "Audi", "Volkswagen", "Range Rover", "Porsche", "أخرى"];

export async function GET() {
  try {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;
    if (auth.user.role !== "workshop") return reply({ error: "هذه الخدمة مخصصة لحسابات الورشات" }, 403);

    const db = getSupabaseAdmin();
    const [userResult, profileResult, photosResult] = await Promise.all([
      db.from("users").select("id,name,phone,city,specs").eq("id", auth.user.id).eq("role", "workshop").maybeSingle(),
      db.from("workshop_profiles").select("description,whatsapp_phone,area,address,working_hours,latitude,longitude,avatar_path,is_listed,updated_at").eq("workshop_id", auth.user.id).maybeSingle(),
      db.from("workshop_photos").select("id,storage_path,display_order,is_primary,created_at").eq("workshop_id", auth.user.id).order("is_primary", { ascending: false }).order("display_order", { ascending: true }).order("created_at", { ascending: true }),
    ]);

    const error = userResult.error || profileResult.error || photosResult.error;
    if (error) return dbError("workshop profile GET", error);
    if (!userResult.data) return reply({ error: "حساب الورشة غير موجود" }, 404);

    const photos = (photosResult.data ?? []).map((photo) => ({
      id: photo.id,
      url: db.storage.from("workshop-photos").getPublicUrl(photo.storage_path).data.publicUrl,
      displayOrder: photo.display_order,
      isPrimary: photo.is_primary,
      createdAt: photo.created_at,
    }));

    return reply({
      profile: {
        ...userResult.data,
        ...(profileResult.data ?? {}),
        whatsapp_phone: profileResult.data?.whatsapp_phone ?? "",
        description: profileResult.data?.description ?? "",
        area: profileResult.data?.area ?? "",
        address: profileResult.data?.address ?? "",
        working_hours: profileResult.data?.working_hours ?? "",
        is_listed: profileResult.data?.is_listed ?? true,
        avatar_url: profileResult.data?.avatar_path
          ? db.storage.from("workshop-photos").getPublicUrl(profileResult.data.avatar_path).data.publicUrl
          : null,
        latitude: profileResult.data?.latitude ?? null,
        longitude: profileResult.data?.longitude ?? null,
        photos,
      },
    });
  } catch (error) {
    console.error("[api/workshop/profile] GET:", error);
    return reply({ error: "تعذر تحميل ملف الورشة" }, 500);
  }
}

export async function PUT(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;
    if (auth.user.role !== "workshop") return reply({ error: "هذه الخدمة مخصصة لحسابات الورشات" }, 403);

    const body = await readBody(req);
    if (!body) return reply({ error: "بيانات الملف غير صالحة" }, 400);

    const name = optText(body, "name", "اسم الورشة", 120);
    const city = optText(body, "city", "المحافظة", 80);
    const description = optText(body, "description", "وصف الورشة", 1200);
    const whatsappRaw = optText(body, "whatsappPhone", "رقم واتساب", 20);
    const area = optText(body, "area", "المنطقة", 120);
    const address = optText(body, "address", "العنوان", 300);
    const workingHours = optText(body, "workingHours", "ساعات العمل", 300);
    for (const result of [name, city, description, whatsappRaw, area, address, workingHours]) {
      if (result.error) return reply({ error: result.error }, 400);
    }
    if (!name.value || !city.value) return reply({ error: "اسم الورشة والمحافظة مطلوبان" }, 400);

    const specsRaw = body.specs;
    if (!Array.isArray(specsRaw) || specsRaw.length > SPECS.length ||
        specsRaw.some((item) => typeof item !== "string" || !SPECS.includes(item)) ||
        new Set(specsRaw).size !== specsRaw.length) {
      return reply({ error: "قائمة اختصاصات الورشة غير صالحة" }, 400);
    }

    const whatsapp = whatsappRaw.value ? cleanPhone(whatsappRaw.value) : null;
    if (whatsappRaw.value && !whatsapp) return reply({ error: "رقم واتساب غير صالح" }, 400);

    const hasLatitude = Object.prototype.hasOwnProperty.call(body, "latitude");
    const hasLongitude = Object.prototype.hasOwnProperty.call(body, "longitude");
    if (hasLatitude !== hasLongitude) {
      return reply({ error: "يجب إرسال إحداثيي الموقع معاً" }, 400);
    }

    const db = getSupabaseAdmin();
    let latitude: number | null;
    let longitude: number | null;

    if (!hasLatitude) {
      // Older app versions do not send coordinates; preserve any location already saved.
      const { data: existingProfile, error: coordinatesError } = await db
        .from("workshop_profiles")
        .select("latitude,longitude")
        .eq("workshop_id", auth.user.id)
        .maybeSingle();
      if (coordinatesError) return dbError("workshop profile coordinates GET", coordinatesError);
      latitude = existingProfile?.latitude ?? null;
      longitude = existingProfile?.longitude ?? null;
    } else {
      latitude = body.latitude == null ? null : Number(body.latitude);
      longitude = body.longitude == null ? null : Number(body.longitude);
      if ((latitude == null) !== (longitude == null) ||
          (latitude != null && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90)) ||
          (longitude != null && (!Number.isFinite(longitude) || longitude < -180 || longitude > 180))) {
        return reply({ error: "إحداثيات موقع الورشة غير صالحة" }, 400);
      }
    }

    const { error } = await db.rpc("save_workshop_profile", {
      p_workshop_id: auth.user.id,
      p_name: name.value,
      p_city: city.value,
      p_specs: specsRaw,
      p_description: description.value ?? null,
      p_whatsapp_phone: whatsapp,
      p_area: area.value ?? null,
      p_address: address.value ?? null,
      p_working_hours: workingHours.value ?? null,
      p_latitude: latitude,
      p_longitude: longitude,
    });
    if (error) return dbError("workshop profile save", error);
    return reply({ ok: true, message: "تم حفظ بيانات الورشة" });
  } catch (error) {
    console.error("[api/workshop/profile] PUT:", error);
    return reply({ error: "تعذر حفظ بيانات الورشة" }, 500);
  }
}
