-- ============================================================================
-- Migration 005: Yarn Stock & APM-to-SAP Auto Reconciliation
-- Strictly ADDITIVE — does NOT modify, overwrite, or delete any existing tables.
-- Safe to run multiple times (IF NOT EXISTS / ON CONFLICT DO NOTHING).
-- ============================================================================

create table if not exists public.yarn_stock_uploads (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('apm', 'sap', 'ref', 'template')),
  file_name text not null,
  rows_count integer not null default 0,
  uploaded_by text not null default '',
  uploaded_at timestamptz not null default now()
);

create table if not exists public.yarn_apm_stock (
  id uuid primary key default gen_random_uuid(),
  upload_id uuid references public.yarn_stock_uploads(id) on delete set null,
  yarn_id text not null default '',
  yarn_name text not null default '',
  count_text text not null default '',
  shade text not null default '',
  shade_name text not null default '',
  yarn_lot text not null,
  supplier_lot text not null default '',
  lot_prefix text not null default '',
  suitability text not null default '',
  location text not null default '',
  wip_stock_kg numeric(14,3) not null default 0,
  store_stock_kg numeric(14,3) not null default 0,
  bal_alloc_kg numeric(14,3) not null default 0,
  total_stock_kg numeric(14,3) not null default 0,
  kg_per_cone numeric(10,4),
  est_no_ends numeric(12,2) not null default 0,
  lot_comments text not null default '',
  supplier_id text not null default '',
  supplier_name text not null default '',
  created_date text not null default '',
  fabric_category text not null default '',
  age_mnth_cat text not null default '',
  legacy_code_sap text not null default '',
  raw_json jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_yarn_apm_lot on public.yarn_apm_stock (yarn_lot);
create index if not exists idx_yarn_apm_inv_yid on public.yarn_apm_stock (lot_prefix, yarn_id);

create table if not exists public.yarn_sap_stock (
  id uuid primary key default gen_random_uuid(),
  upload_id uuid references public.yarn_stock_uploads(id) on delete set null,
  material_code text not null default '',
  material_desc text not null default '',
  plant text not null default '',
  plant_desc text not null default '',
  storage_location text not null default '',
  sloc_desc text not null default '',
  batch text not null,
  supplier_lot text not null default '',
  spec text not null default '',
  maker text not null default '',
  grade text not null default '',
  unres_stock numeric(14,3) not null default 0,
  legacy_no text not null default '',
  warp_lot text not null default '',
  gr_date text not null default '',
  net_qty numeric(14,3) not null default 0,
  gross_qty numeric(14,3) not null default 0,
  unit text not null default 'KG',
  raw_json jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_yarn_sap_mat_batch on public.yarn_sap_stock (material_code, batch);
create index if not exists idx_yarn_sap_warp_lot on public.yarn_sap_stock (warp_lot);

create table if not exists public.yarn_ref_stock (
  id uuid primary key default gen_random_uuid(),
  upload_id uuid references public.yarn_stock_uploads(id) on delete set null,
  material_code text not null default '',
  yarn_id text not null default '',
  material_desc text not null default '',
  batch text not null,
  cones numeric(12,2) not null default 0,
  supplier_lot text not null default '',
  legacy_no text not null default '',
  gr_date text not null default '',
  sap_stock numeric(14,3) not null default 0,
  apm_stock numeric(14,3) not null default 0,
  diff_qty numeric(14,3) not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists idx_yarn_ref_mat_batch on public.yarn_ref_stock (material_code, batch);
create index if not exists idx_yarn_ref_inv_yid on public.yarn_ref_stock (legacy_no, yarn_id);

create table if not exists public.yarn_manual_lot_map (
  apm_lot text primary key,
  sap_batch text not null,
  sap_material_code text not null,
  note text not null default '',
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);

-- Pre-seed verified combined many-to-one lot mappings from v6 template
insert into public.yarn_manual_lot_map (apm_lot, sap_batch, sap_material_code, note, updated_by)
values
  ('4297', 'M501312140', 'YA0002506', 'Combined lot with 5132 (YA24-587-1): 3,680.00 + 2,225.34 = 5,905.34 KG (SAP: 5,905.58 KG)', 'seed'),
  ('5132', 'M501312140', 'YA0002506', 'Combined lot with 4297 (YA24-587-1): 2,225.34 + 3,680.00 = 5,905.34 KG (SAP: 5,905.58 KG)', 'seed'),
  ('4298', 'M501312141', 'YA0002506', 'Combined lot with 5043 (YA24-587-1): 4,704.00 + 1,282.14 = 5,986.14 KG (SAP: 5,986.33 KG)', 'seed'),
  ('5043', 'M501312141', 'YA0002506', 'Combined lot with 4298 (YA24-587-1): 1,282.14 + 4,704.00 = 5,986.14 KG (SAP: 5,986.33 KG)', 'seed'),
  ('4104', 'M501312164', 'YA0002494', 'Combined lot with 5021 (YA24-142): 1,100.00 + 664.60 = 1,764.60 KG (SAP: 1,764.60 KG)', 'seed'),
  ('5021', 'M501312164', 'YA0002494', 'Combined lot with 4104 (YA24-142): 664.60 + 1,100.00 = 1,764.60 KG (SAP: 1,764.60 KG)', 'seed')
on conflict (apm_lot) do nothing;

-- Enable Row Level Security (matches existing authenticated app security model)
alter table public.yarn_stock_uploads enable row level security;
alter table public.yarn_apm_stock enable row level security;
alter table public.yarn_sap_stock enable row level security;
alter table public.yarn_ref_stock enable row level security;
alter table public.yarn_manual_lot_map enable row level security;

do $$
declare
  t text;
begin
  foreach t in array array[
    'yarn_stock_uploads',
    'yarn_apm_stock',
    'yarn_sap_stock',
    'yarn_ref_stock',
    'yarn_manual_lot_map'
  ] loop
    execute format('drop policy if exists %I_select_auth on public.%I', t, t);
    execute format('create policy %I_select_auth on public.%I for select to authenticated using (true)', t, t);
    execute format('drop policy if exists %I_write_auth on public.%I', t, t);
    execute format('create policy %I_write_auth on public.%I for all to authenticated using (auth.uid() is not null) with check (auth.uid() is not null)', t, t);
  end loop;
end $$;