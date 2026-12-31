-- Add commercial registration verification flag to public.users for workshop accounts.
-- Safe on live data: idempotent and defaults existing rows to false without touching existing records.
begin;

alter table public.users
  add column if not exists is_commercial_verified boolean not null default false;

comment on column public.users.is_commercial_verified is
  'Manual commercial registration verification flag (blue badge) controlled by admins.';

commit;
