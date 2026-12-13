-- Optional approved English labels for catalog items.
-- Arabic values remain canonical and unchanged.
alter table public.parts
  add column if not exists name_en text,
  add column if not exists brand_en text;

comment on column public.parts.name_en is 'Optional approved English part name for the English app interface.';
comment on column public.parts.brand_en is 'Optional approved English brand name for the English app interface.';
