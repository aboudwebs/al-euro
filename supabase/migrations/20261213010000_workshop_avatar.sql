-- Optional square avatar for each workshop, separate from the public photo gallery.
alter table public.workshop_profiles
  add column if not exists avatar_path text;

comment on column public.workshop_profiles.avatar_path is
  'Storage path for the workshop directory avatar; stored separately from gallery photos.';
