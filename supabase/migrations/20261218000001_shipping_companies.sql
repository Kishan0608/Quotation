-- Shipping companies: the companies the user ships containers with (the user, 2026-12-18: "I have 2
-- different shipping companies"). Managed on Master > Shipping companies (add, edit, delete). Picking
-- one on a loading puts its name and address on the letterhead of the first 4 sheets (Performa,
-- ACT INV, INVOICE, Packing List); Sheet1 is not changed.

create table if not exists public.shipping_companies (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(btrim(name)) between 1 and 160),
  address    text check (char_length(address) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists shipping_companies_name_key on public.shipping_companies (lower(regexp_replace(btrim(name), '\s+', ' ', 'g')));

drop trigger if exists shipping_companies_touch on public.shipping_companies;
create trigger shipping_companies_touch before update on public.shipping_companies
  for each row execute function public.touch_updated_at();

alter table public.shipping_companies enable row level security;

drop policy if exists shipping_companies_select on public.shipping_companies;
create policy shipping_companies_select on public.shipping_companies for select to authenticated using ((select public.is_active_user()));
drop policy if exists shipping_companies_insert on public.shipping_companies;
create policy shipping_companies_insert on public.shipping_companies for insert to authenticated with check ((select public.can_edit()));
drop policy if exists shipping_companies_update on public.shipping_companies;
create policy shipping_companies_update on public.shipping_companies for update to authenticated using ((select public.can_edit())) with check ((select public.can_edit()));
drop policy if exists shipping_companies_delete on public.shipping_companies;
create policy shipping_companies_delete on public.shipping_companies for delete to authenticated using ((select public.can_edit()));

grant select, insert, update, delete on public.shipping_companies to authenticated;

-- The user's two companies (2026-12-18).
insert into public.shipping_companies (name, address) values
  ('CANGZHOU WANZHEN PIPE FITTING CO., LTD', 'ADD: 200 Meters South Of Wei''er East Road, Hope New District, Mengcun Hui Autonomous County, Cangzhou City, Hebei Province, China'),
  ('YIWU HARMONY IMPORT AND EXPORT CO. LTD.', 'ADD: ROOM NO. 1501A, NO. 3 ZHONGFU BULDING, FUTIAN STREET, YIWU CITY, CHINA')
on conflict do nothing;
