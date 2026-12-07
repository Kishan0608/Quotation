-- The loading's invoice sheets as the user typed them on the screen (Performa, ACT INV, INVOICE,
-- Packing List, C.O: cells, formulas, styles, merged cells). Null for loadings never opened since
-- (they are made from the loading's fields when opened).
alter table public.loadings add column if not exists sheets jsonb
  check (sheets is null or (jsonb_typeof(sheets) = 'object' and pg_column_size(sheets) < 2000000));
