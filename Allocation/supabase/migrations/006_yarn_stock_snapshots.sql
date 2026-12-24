-- ============================================================================
-- Migration 006: Monthly & Yearly Archive Snapshots for Yarn Stock Reconciliation
-- Strictly ADDITIVE — does NOT modify or delete any existing tables.
-- Safe to run multiple times (IF NOT EXISTS).
-- ============================================================================

create table if not exists public.yarn_stock_snapshots (
  id uuid primary key default gen_random_uuid(),
  period_type text not null check (period_type in ('monthly', 'yearly')),
  period_key text not null,
  label text not null,
  apm_rows integer not null default 0,
  sap_rows integer not null default 0,
  total_apm_kg numeric(14,3) not null default 0,
  total_sap_kg numeric(14,3) not null default 0,
  net_variance_kg numeric(14,3) not null default 0,
  avg_kg_per_cone numeric(10,3) not null default 0,
  payload jsonb not null default '{}'::jsonb,
  saved_by text not null default '',
  saved_at timestamptz not null default now(),
  unique (period_type, period_key)
);

create index if not exists idx_yarn_snap_period on public.yarn_stock_snapshots (period_type, period_key desc);

alter table public.yarn_stock_snapshots enable row level security;

drop policy if exists yarn_stock_snapshots_select_auth on public.yarn_stock_snapshots;
create policy yarn_stock_snapshots_select_auth
  on public.yarn_stock_snapshots for select to authenticated using (true);

drop policy if exists yarn_stock_snapshots_write_auth on public.yarn_stock_snapshots;
create policy yarn_stock_snapshots_write_auth
  on public.yarn_stock_snapshots for all to authenticated
  using (auth.uid() is not null) with check (auth.uid() is not null);