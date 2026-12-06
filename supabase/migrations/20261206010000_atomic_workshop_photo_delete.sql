-- Delete a workshop photo and promote the next one atomically.
-- The caller removes the returned storage object only after this transaction succeeds.
create or replace function public.delete_workshop_photo(
  p_workshop_id uuid,
  p_photo_id uuid
)
returns table (deleted_storage_path text, primary_photo_id uuid)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_photo public.workshop_photos%rowtype;
  v_next_id uuid;
begin
  perform 1
    from public.users
   where id = p_workshop_id
     and role = 'workshop'
   for update;

  if not found then
    raise exception 'حساب الورشة غير موجود';
  end if;

  select * into v_photo
    from public.workshop_photos
   where id = p_photo_id
     and workshop_id = p_workshop_id
   for update;

  if not found then
    raise exception 'الصورة غير موجودة ضمن صور هذه الورشة';
  end if;

  delete from public.workshop_photos
   where id = p_photo_id
     and workshop_id = p_workshop_id;

  if v_photo.is_primary then
    select id into v_next_id
      from public.workshop_photos
     where workshop_id = p_workshop_id
     order by display_order asc, created_at asc
     limit 1
     for update;

    if v_next_id is not null then
      update public.workshop_photos
         set is_primary = true
       where id = v_next_id
         and workshop_id = p_workshop_id;
    end if;
  else
    -- Preserve the current primary ID in the response when deleting a secondary photo.
    select id into v_next_id
      from public.workshop_photos
     where workshop_id = p_workshop_id
       and is_primary = true
     limit 1;
  end if;

  return query select v_photo.storage_path, v_next_id;
end;
$$;

revoke all on function public.delete_workshop_photo(uuid,uuid) from public, anon, authenticated;
grant execute on function public.delete_workshop_photo(uuid,uuid) to service_role;
