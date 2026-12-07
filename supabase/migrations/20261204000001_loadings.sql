-- Loadings: one row per shipment (loading no. 258 = "FPP258" on the item sheet and
-- "CSL 2026-27/258" on the invoices). The basic details are typed once and every sheet of the
-- loading Excel (Performa, ACT INV, INVOICE, Packing List, C.O, Sheet1) takes them from here.
--
--   items      the item sheet (Sheet1): one entry per line, with its container
--   containers each container's line on the item sheet (date, container no., actual weight)
--   charges    the lines under the items total on ACT INV (commission, freight, inland ...)
--
-- The lines are kept as JSON on the loading itself, so a loading is saved in one step.

create table if not exists public.loadings (
  id              uuid primary key default gen_random_uuid(),
  loading_no      integer not null check (loading_no between 1 and 999999),
  title           text not null default '' check (char_length(title) <= 200),
  -- The user's name for the client ("B18", "NIKHIL (DEEPAK)", "MUKESHJI CHENNAI"): prices and the
  -- invoice details of the next loading come from this party's last loading.
  party           text not null default '' check (char_length(party) <= 120),
  loading_date    date,
  customer_name   text not null default '' check (char_length(customer_name) <= 200),
  client_info     text not null default '' check (char_length(client_info) <= 2000),
  client_info_2   text not null default '' check (char_length(client_info_2) <= 2000),
  shipping_line   text not null default '' check (char_length(shipping_line) <= 200),
  container_type  text not null default '' check (char_length(container_type) <= 200),
  consignee       text not null default '' check (char_length(consignee) <= 1000),
  invoice_no      text not null default '' check (char_length(invoice_no) <= 100),
  invoice_date    date,
  bl_no           text not null default '' check (char_length(bl_no) <= 200),
  payment_term    text not null default '' check (char_length(payment_term) <= 200),
  terms           text not null default '' check (char_length(terms) <= 200),
  shipped_per     text not null default '' check (char_length(shipped_per) <= 300),
  notify          text not null default 'AS ABOVE' check (char_length(notify) <= 500),
  description     text not null default 'M.S ELBOW & FITTINGS' check (char_length(description) <= 200),
  currency        text not null default 'RMB' check (currency in ('RMB', 'USD')),
  usd_rate        numeric(12, 4) check (usd_rate is null or usd_rate > 0),
  usd_amount      numeric(16, 2),
  items           jsonb not null default '[]' check (jsonb_typeof(items) = 'array'),
  containers      jsonb not null default '[]' check (jsonb_typeof(containers) = 'array'),
  charges         jsonb not null default '[]' check (jsonb_typeof(charges) = 'array'),
  -- ACT INV items amount typed over the item sheet's total (null = the item sheet's total).
  items_total_override numeric(16, 3),
  items_total     numeric(16, 2) not null default 0,
  grand_total     numeric(16, 2) not null default 0,
  quotation_id    uuid references public.quotations (id) on delete set null,
  source_file     text check (char_length(source_file) <= 300),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create unique index if not exists loadings_no_key on public.loadings (loading_no);
create index if not exists loadings_party_idx on public.loadings (lower(party), loading_no desc);

drop trigger if exists loadings_touch on public.loadings;
create trigger loadings_touch before update on public.loadings
  for each row execute function public.touch_updated_at();

alter table public.loadings enable row level security;

drop policy if exists loadings_select on public.loadings;
create policy loadings_select on public.loadings for select to authenticated using ((select public.is_active_user()));
drop policy if exists loadings_insert on public.loadings;
create policy loadings_insert on public.loadings for insert to authenticated with check ((select public.can_edit()));
drop policy if exists loadings_update on public.loadings;
create policy loadings_update on public.loadings for update to authenticated using ((select public.can_edit())) with check ((select public.can_edit()));
drop policy if exists loadings_delete on public.loadings;
create policy loadings_delete on public.loadings for delete to authenticated using ((select public.can_edit()));

grant select, insert, update, delete on public.loadings to authenticated;
