-- Workshop-owned public profile and gallery (maximum eight photos).
-- This migration is intentionally committed only; it is NOT applied to production here.

create table if not exists public.workshop_profiles (
  workshop_id uuid primary key references public.users(id) on delete cascade,
  description text,
  whatsapp_phone text,
  area text,
  address text,
  working_hours text,
  latitude double precision,
  longitude double precision,
  updated_at timestamptz not null default now(),
  constraint workshop_profiles_description_length check (description is null or char_length(description) <= 1200),
  constraint workshop_profiles_whatsapp_length check (whatsapp_phone is null or char_length(whatsapp_phone) between 8 and 20),
  constraint workshop_profiles_area_length check (area is null or char_length(area) <= 120),
  constraint workshop_profiles_address_length check (address is null or char_length(address) <= 300),
  constraint workshop_profiles_hours_length check (working_hours is null or char_length(working_hours) <= 300),
  constraint workshop_profiles_coordinates_pair check (
    (latitude is null and longitude is null)
    or (latitude is not null and longitude is not null
        and latitude between -90 and 90
        and longitude between -180 and 180)
  )
);

create table if not exists public.workshop_photos (
  id uuid primary key default gen_random_uuid(),
  workshop_id uuid not null references public.users(id) on delete cascade,
  storage_path text not null unique,
  display_order integer not null default 0 check (display_order >= 0),
  is_primary boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists workshop_photos_workshop_order_idx
  on public.workshop_photos(workshop_id, display_order, created_at);

create unique index if not exists workshop_photos_one_primary_per_workshop_idx
  on public.workshop_photos(workshop_id)
  where is_primary;

alter table public.workshop_profiles enable row level security;
alter table public.workshop_photos enable row level security;

revoke all on public.workshop_profiles from anon, authenticated;
revoke all on public.workshop_photos from anon, authenticated;
grant all on public.workshop_profiles to service_role;
grant all on public.workshop_photos to service_role;

-- Serialize photo inserts on the owning workshop row so concurrent requests cannot exceed eight.
create or replace function public.enforce_workshop_photo_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  perform 1
    from public.users
   where id = new.workshop_id
     and role = 'workshop'
   for update;

  if not found then
    raise exception 'ورشة غير صالحة';
  end if;

  select count(*) into v_count
    from public.workshop_photos
   where workshop_id = new.workshop_id;

  if v_count >= 8 then
    raise exception 'يمكن للورشة إضافة ثماني صور كحد أقصى';
  end if;

  return new;
end;
$$;

drop trigger if exists workshop_photos_limit on public.workshop_photos;
create trigger workshop_photos_limit
before insert on public.workshop_photos
for each row execute function public.enforce_workshop_photo_limit();

revoke all on function public.enforce_workshop_photo_limit() from public, anon, authenticated;
grant execute on function public.enforce_workshop_photo_limit() to service_role;

-- Update the public workshop identity and its editable profile in one transaction.
create or replace function public.save_workshop_profile(
  p_workshop_id uuid,
  p_name text,
  p_city text,
  p_specs text[],
  p_description text,
  p_whatsapp_phone text,
  p_area text,
  p_address text,
  p_working_hours text,
  p_latitude double precision,
  p_longitude double precision
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.users
     where id = p_workshop_id
       and role = 'workshop'
       and is_active = true
  ) then
    raise exception 'حساب الورشة غير متاح';
  end if;

  update public.users
     set name = p_name,
         city = p_city,
         specs = coalesce(p_specs, '{}'::text[])
   where id = p_workshop_id
     and role = 'workshop';

  insert into public.workshop_profiles (
    workshop_id, description, whatsapp_phone, area, address,
    working_hours, latitude, longitude, updated_at
  ) values (
    p_workshop_id, p_description, p_whatsapp_phone, p_area, p_address,
    p_working_hours, p_latitude, p_longitude, now()
  )
  on conflict (workshop_id) do update set
    description = excluded.description,
    whatsapp_phone = excluded.whatsapp_phone,
    area = excluded.area,
    address = excluded.address,
    working_hours = excluded.working_hours,
    latitude = excluded.latitude,
    longitude = excluded.longitude,
    updated_at = now();
end;
$$;

revoke all on function public.save_workshop_profile(uuid,text,text,text[],text,text,text,text,text,double precision,double precision)
  from public, anon, authenticated;
grant execute on function public.save_workshop_profile(uuid,text,text,text[],text,text,text,text,text,double precision,double precision)
  to service_role;

-- Set one of the workshop's own photos as the primary gallery image.
create or replace function public.set_workshop_primary_photo(
  p_workshop_id uuid,
  p_photo_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform 1
    from public.users
   where id = p_workshop_id
     and role = 'workshop'
   for update;

  if not found then
    raise exception 'حساب الورشة غير موجود';
  end if;

  update public.workshop_photos
     set is_primary = false
   where workshop_id = p_workshop_id
     and is_primary = true;

  update public.workshop_photos
     set is_primary = true
   where id = p_photo_id
     and workshop_id = p_workshop_id;

  if not found then
    raise exception 'الصورة غير موجودة ضمن صور هذه الورشة';
  end if;
end;
$$;

revoke all on function public.set_workshop_primary_photo(uuid,uuid) from public, anon, authenticated;
grant execute on function public.set_workshop_primary_photo(uuid,uuid) to service_role;
