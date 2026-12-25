-- A loading is ticked Verified after it is checked (the user, 2026-12-25): files uploaded together
-- (Upload bulk) come in as not verified and open one after the other until each is ticked.
-- The loadings already saved are verified: the column is added with today as its default, which
-- fills the rows there are without touching updated_at, then new loadings start as not verified.

alter table public.loadings add column if not exists verified_at timestamptz default now();
alter table public.loadings alter column verified_at drop default;

create index if not exists loadings_not_verified_idx on public.loadings (loading_no) where verified_at is null;
