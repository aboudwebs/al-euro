-- Allow workshop owners to hide their listing without disabling their account or deleting profile data.
alter table public.workshop_profiles
  add column if not exists is_listed boolean not null default true;

comment on column public.workshop_profiles.is_listed is
  'Controls visibility in the public workshop directory; does not affect account access or stored profile data.';
