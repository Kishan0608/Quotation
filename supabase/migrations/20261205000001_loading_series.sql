-- Loading series: the user numbers loadings in more than one series ("FPP300", and others typed by
-- hand), so a loading is named by its series + number and the number is unique within its series
-- only. Old loadings are all in the FPP series.
alter table public.loadings add column if not exists series text not null default 'FPP'
  check (series ~ '^[A-Z][A-Z0-9-]{0,19}$');

drop index if exists public.loadings_no_key;
create unique index if not exists loadings_series_no_key on public.loadings (series, loading_no);
