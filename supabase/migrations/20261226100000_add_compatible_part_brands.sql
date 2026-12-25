-- Add optional cross-brand compatibility to catalogue parts.
-- Safe to apply repeatedly; existing parts default to no additional compatible brands.
alter table public.parts
  add column if not exists compatible_brands text[] not null default '{}';

-- Keep the existing stock-audited RPCs and extend them to persist the array.
create or replace function public.admin_create_part_with_audit(p_part jsonb, p_actor_id uuid)
returns public.parts
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_actor public.users%rowtype;
  v_part public.parts%rowtype;
  v_stock integer;
begin
  select * into v_actor from public.users where id=p_actor_id and role in ('admin','worker') and is_active=true;
  if not found then raise exception 'الحساب غير صالح أو موقوف'; end if;
  v_stock := coalesce((p_part->>'stock')::integer,0);
  insert into public.parts(id,name,brand,compatible_brands,name_en,brand_en,model,years,oem_number,alt_grade,price,stock,branch,image_url,is_active,category)
  values (
    p_part->>'id',p_part->>'name',p_part->>'brand',
    coalesce(array(select jsonb_array_elements_text(coalesce(p_part->'compatible_brands','[]'::jsonb))),'{}'::text[]),
    nullif(btrim(p_part->>'name_en'),''),nullif(btrim(p_part->>'brand_en'),''),
    coalesce(p_part->>'model',''),coalesce(p_part->>'years',''),p_part->>'oem_number',p_part->>'alt_grade',
    (p_part->>'price')::numeric,v_stock,coalesce(p_part->>'branch',''),
    p_part->>'image_url',coalesce((p_part->>'is_active')::boolean,true),p_part->>'category'
  ) returning * into v_part;

  if v_stock > 0 then
    insert into public.inventory_movements(part_id,actor_id,movement_type,quantity_before,quantity_after,quantity_delta,note)
    values(v_part.id,p_actor_id,'initial_stock',0,v_stock,v_stock,'الكمية الأولية عند إنشاء القطعة');
  end if;
  return v_part;
end;
$function$;

create or replace function public.admin_update_part_with_audit(p_part_id text, p_patch jsonb, p_actor_id uuid)
returns public.parts
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_actor public.users%rowtype;
  v_part public.parts%rowtype;
  v_before integer;
  v_after integer;
begin
  select * into v_actor from public.users where id=p_actor_id and role in ('admin','worker') and is_active=true;
  if not found then raise exception 'الحساب غير صالح أو موقوف'; end if;

  select * into v_part from public.parts where id=p_part_id for update;
  if not found then raise exception 'القطعة غير موجودة'; end if;
  v_before := v_part.stock;
  v_after := case when p_patch ? 'stock' then (p_patch->>'stock')::integer else v_part.stock end;
  if v_after < 0 then raise exception 'الكمية لا يمكن أن تكون سالبة'; end if;

  update public.parts set
    name=case when p_patch ? 'name' then p_patch->>'name' else name end,
    brand=case when p_patch ? 'brand' then p_patch->>'brand' else brand end,
    compatible_brands=case when p_patch ? 'compatible_brands' then
      coalesce(array(select jsonb_array_elements_text(p_patch->'compatible_brands')),'{}'::text[]) else compatible_brands end,
    name_en=case when p_patch ? 'name_en' then nullif(btrim(p_patch->>'name_en'),'') else name_en end,
    brand_en=case when p_patch ? 'brand_en' then nullif(btrim(p_patch->>'brand_en'),'') else brand_en end,
    model=case when p_patch ? 'model' then p_patch->>'model' else model end,
    years=case when p_patch ? 'years' then p_patch->>'years' else years end,
    oem_number=case when p_patch ? 'oem_number' then p_patch->>'oem_number' else oem_number end,
    alt_grade=case when p_patch ? 'alt_grade' then p_patch->>'alt_grade' else alt_grade end,
    price=case when p_patch ? 'price' then (p_patch->>'price')::numeric else price end,
    stock=v_after,
    branch=case when p_patch ? 'branch' then p_patch->>'branch' else branch end,
    image_url=case when p_patch ? 'image_url' then p_patch->>'image_url' else image_url end,
    is_active=case when p_patch ? 'is_active' then (p_patch->>'is_active')::boolean else is_active end,
    category=case when p_patch ? 'category' then p_patch->>'category' else category end
  where id=p_part_id returning * into v_part;

  if v_after <> v_before then
    insert into public.inventory_movements(part_id,actor_id,movement_type,quantity_before,quantity_after,quantity_delta,note)
    values(v_part.id,p_actor_id,case when v_after > v_before then 'restock' else 'adjustment' end,
      v_before,v_after,v_after-v_before,'تعديل كمية المخزون من لوحة الإدارة');
  end if;
  return v_part;
end;
$function$;
