-- Warp Knitting Daily Production Report: role-aware Supabase schema
-- Safe to re-run. Run in Supabase SQL Editor as project owner.
-- Roles are stored in public.profiles.role: admin, boss, user.
-- New accounts are always created as "user"; promote trusted accounts manually.

create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default 'User',
  email text,
  role text not null default 'user',
  created_at timestamptz not null default now()
);

alter table public.profiles add column if not exists email text;
create unique index if not exists idx_profiles_email on public.profiles(email) where email is not null;
alter table public.profiles alter column role set default 'user';
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check
  check (role in ('admin','boss','user'));

create table if not exists public.daily_reports (
  id uuid primary key default gen_random_uuid(),
  reporting_date date not null unique,
  production_date date not null,
  reporting_month date not null,
  monthly_order_mtr numeric(14,2) not null default 0,
  status text not null default 'draft' check (status in ('draft','submitted')),
  remarks text not null default '',
  created_by uuid references public.profiles(id),
  submitted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.production_data (
  report_id uuid primary key references public.daily_reports(id) on delete cascade,
  monthly_production_mtr numeric(14,2) not null default 0,
  monthly_production_kg numeric(14,2) not null default 0,
  monthly_production_rolls integer not null default 0,
  sap_confirmation_mtr numeric(14,2) not null default 0,
  daily_production_mtr numeric(14,2) not null default 0,
  daily_production_kg numeric(14,2) not null default 0,
  daily_production_rolls integer not null default 0,
  daily_target_mtr numeric(14,2) not null default 0,
  columbia_mtr numeric(14,2) not null default 0,
  columbia_kg numeric(14,2) not null default 0,
  columbia_rolls integer not null default 0,
  columbia_target_mtr numeric(14,2) not null default 0,
  apm_yarn_kg numeric(14,2) not null default 0,
  sap_yarn_kg numeric(14,2) not null default 0
);

create table if not exists public.stock_data (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.daily_reports(id) on delete cascade,
  category text not null,
  quantity_mtr numeric(14,2) not null default 0,
  quantity_kg numeric(14,2) not null default 0,
  quantity_rolls integer not null default 0,
  unique(report_id, category)
);

create table if not exists public.resource_data (
  report_id uuid primary key references public.daily_reports(id) on delete cascade,
  total_present integer not null default 0,
  total_required integer not null default 0,
  shifting_present integer not null default 0,
  shifting_required integer not null default 0,
  general_present integer not null default 0,
  general_required integer not null default 0,
  leave_count integer not null default 0,
  warping_machines integer not null default 0,
  knitting_machines integer not null default 0
);

create table if not exists public.import_batches (
  id uuid primary key default gen_random_uuid(),
  report_id uuid references public.daily_reports(id) on delete set null,
  file_name text not null,
  imported_by uuid references public.profiles(id),
  imported_at timestamptz not null default now(),
  import_status text not null default 'success'
);

create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  report_id uuid references public.daily_reports(id) on delete set null,
  user_id uuid references public.profiles(id),
  action text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_daily_reports_reporting_date on public.daily_reports(reporting_date desc);
create index if not exists idx_daily_reports_status on public.daily_reports(status);
create index if not exists idx_stock_data_report on public.stock_data(report_id);
create index if not exists idx_daily_reports_created_by on public.daily_reports(created_by);

-- Role lookup runs as database owner so RLS can safely consult the profile table.
create or replace function public.current_app_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select role from public.profiles where id = auth.uid()
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.current_app_role() = 'admin', false)
$$;

-- Automatically create a least-privilege profile for each new Auth user.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, full_name, email, role)
  values (
    new.id,
    coalesce(nullif(new.raw_user_meta_data->>'full_name',''), nullif(split_part(coalesce(new.email,''), '@', 1), ''), 'User'),
    new.email,
    'user'
  )
  on conflict (id) do update
    set email = excluded.email,
        full_name = excluded.full_name;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert or update of email on auth.users
for each row execute procedure public.handle_new_user();

-- Backfill Auth accounts that existed before this trigger/schema was installed.
insert into public.profiles (id, full_name, email, role)
select
  u.id,
  coalesce(u.raw_user_meta_data->>'full_name', split_part(coalesce(u.email,''), '@', 1), 'User'),
  u.email,
  'user'
from auth.users u
on conflict (id) do update
  set email = excluded.email,
      full_name = excluded.full_name;

alter table public.profiles enable row level security;
alter table public.daily_reports enable row level security;
alter table public.production_data enable row level security;
alter table public.stock_data enable row level security;
alter table public.resource_data enable row level security;
alter table public.import_batches enable row level security;
alter table public.audit_logs enable row level security;

-- Remove the policies from earlier app versions before installing the role-aware set.
drop policy if exists "Read own profile or admin reads all" on public.profiles;
drop policy if exists "Admin updates profiles" on public.profiles;
drop policy if exists "profiles_select_self_or_admin" on public.profiles;
drop policy if exists "profiles_admin_update" on public.profiles;

drop policy if exists "Admin full access to reports" on public.daily_reports;
drop policy if exists "Boss reads submitted reports" on public.daily_reports;
drop policy if exists "daily_reports_admin_all" on public.daily_reports;
drop policy if exists "daily_reports_boss_submitted" on public.daily_reports;
drop policy if exists "daily_reports_user_own" on public.daily_reports;

drop policy if exists "Admin full access production" on public.production_data;
drop policy if exists "Authenticated users read visible production" on public.production_data;
drop policy if exists "production_admin_all" on public.production_data;
drop policy if exists "production_read_visible" on public.production_data;

drop policy if exists "Admin full access stock" on public.stock_data;
drop policy if exists "Authenticated users read visible stock" on public.stock_data;
drop policy if exists "stock_admin_all" on public.stock_data;
drop policy if exists "stock_read_visible" on public.stock_data;

drop policy if exists "Admin full access resources" on public.resource_data;
drop policy if exists "Authenticated users read visible resources" on public.resource_data;
drop policy if exists "resources_admin_all" on public.resource_data;
drop policy if exists "resources_read_visible" on public.resource_data;

drop policy if exists "Admin manages import batches" on public.import_batches;
drop policy if exists "import_batches_admin_all" on public.import_batches;
drop policy if exists "Admin reads audit logs" on public.audit_logs;
drop policy if exists "Admin inserts audit logs" on public.audit_logs;
drop policy if exists "audit_logs_admin_select" on public.audit_logs;
drop policy if exists "audit_logs_admin_insert" on public.audit_logs;

-- Profiles: every user can read their own role; admins can read/update all profiles.
create policy "profiles_select_self_or_admin"
on public.profiles for select to authenticated
using (id = auth.uid() or public.is_admin());

create policy "profiles_admin_update"
on public.profiles for update to authenticated
using (public.is_admin()) with check (public.is_admin());

-- Reports: admins manage all; bosses read submitted reports; users read only their own reports.
create policy "daily_reports_admin_all"
on public.daily_reports for all to authenticated
using (public.current_app_role() = 'admin')
with check (public.current_app_role() = 'admin');

create policy "daily_reports_boss_submitted"
on public.daily_reports for select to authenticated
using (public.current_app_role() = 'boss' and status = 'submitted');

create policy "daily_reports_user_own"
on public.daily_reports for select to authenticated
using (public.current_app_role() = 'user' and created_by = auth.uid());

-- Child rows inherit access from their parent report.
create policy "production_admin_all"
on public.production_data for all to authenticated
using (public.current_app_role() = 'admin')
with check (public.current_app_role() = 'admin');

create policy "production_read_visible"
on public.production_data for select to authenticated
using (exists (
  select 1 from public.daily_reports r
  where r.id = report_id
    and (
      (public.current_app_role() = 'admin')
      or (public.current_app_role() = 'boss' and r.status = 'submitted')
      or (public.current_app_role() = 'user' and r.created_by = auth.uid())
    )
));

create policy "stock_admin_all"
on public.stock_data for all to authenticated
using (public.current_app_role() = 'admin')
with check (public.current_app_role() = 'admin');

create policy "stock_read_visible"
on public.stock_data for select to authenticated
using (exists (
  select 1 from public.daily_reports r
  where r.id = report_id
    and (
      (public.current_app_role() = 'admin')
      or (public.current_app_role() = 'boss' and r.status = 'submitted')
      or (public.current_app_role() = 'user' and r.created_by = auth.uid())
    )
));

create policy "resources_admin_all"
on public.resource_data for all to authenticated
using (public.current_app_role() = 'admin')
with check (public.current_app_role() = 'admin');

create policy "resources_read_visible"
on public.resource_data for select to authenticated
using (exists (
  select 1 from public.daily_reports r
  where r.id = report_id
    and (
      (public.current_app_role() = 'admin')
      or (public.current_app_role() = 'boss' and r.status = 'submitted')
      or (public.current_app_role() = 'user' and r.created_by = auth.uid())
    )
));

create policy "import_batches_admin_all"
on public.import_batches for all to authenticated
using (public.current_app_role() = 'admin')
with check (public.current_app_role() = 'admin');

create policy "audit_logs_admin_select"
on public.audit_logs for select to authenticated
using (public.current_app_role() = 'admin');

create policy "audit_logs_admin_insert"
on public.audit_logs for insert to authenticated
with check (public.current_app_role() = 'admin');

-- Assign the three known application accounts by BOTH Auth UUID and email.
-- Matching both values prevents accidentally granting a role to a different account.
update public.profiles
set role = 'user'
where id = 'ce3dbe0e-3e02-4dd1-acf0-8eb274a46262'::uuid
  and lower(email) = lower('user@user.com');

update public.profiles
set role = 'admin'
where id = '298bbd7e-b23c-4a6e-b8a1-9847e934bab8'::uuid
  and lower(email) = lower('ashiqshahariar@gmail.com');

update public.profiles
set role = 'boss'
where id = '08a443fe-9cb9-462e-aae2-1705e1241117'::uuid
  and lower(email) = lower('ashiqshahariar003@gmail.com');

-- Fail clearly if any supplied UID/email pair does not match exactly one profile.
do $$
declare
  user_matches integer;
  admin_matches integer;
  boss_matches integer;
begin
  select count(*) into user_matches from public.profiles
    where id = 'ce3dbe0e-3e02-4dd1-acf0-8eb274a46262'::uuid
      and lower(email) = lower('user@user.com') and role = 'user';
  select count(*) into admin_matches from public.profiles
    where id = '298bbd7e-b23c-4a6e-b8a1-9847e934bab8'::uuid
      and lower(email) = lower('ashiqshahariar@gmail.com') and role = 'admin';
  select count(*) into boss_matches from public.profiles
    where id = '08a443fe-9cb9-462e-aae2-1705e1241117'::uuid
      and lower(email) = lower('ashiqshahariar003@gmail.com') and role = 'boss';

  if user_matches <> 1 then
    raise exception 'User profile mismatch: expected UID ce3dbe0e-3e02-4dd1-acf0-8eb274a46262 with user@user.com';
  end if;
  if admin_matches <> 1 then
    raise exception 'Admin profile mismatch: expected UID 298bbd7e-b23c-4a6e-b8a1-9847e934bab8 with ashiqshahariar@gmail.com';
  end if;
  if boss_matches <> 1 then
    raise exception 'Boss profile mismatch: expected UID 08a443fe-9cb9-462e-aae2-1705e1241117 with ashiqshahariar003@gmail.com';
  end if;
end;
$$;

-- Verify the final assignments in SQL Editor results.
select id, email, role
from public.profiles
where id in (
  'ce3dbe0e-3e02-4dd1-acf0-8eb274a46262'::uuid,
  '298bbd7e-b23c-4a6e-b8a1-9847e934bab8'::uuid,
  '08a443fe-9cb9-462e-aae2-1705e1241117'::uuid
)
order by case role when 'admin' then 1 when 'boss' then 2 else 3 end;


-- =====================================================================================================
-- PRODUCTION PLANNING & MACHINE ALLOCATION MODULE
-- Safe to re-run. Run this whole file once in the Supabase SQL Editor (it includes the daily-report
-- tables above). Roles come from public.profiles.role: admin, boss, user.
--   admin : everything (upload, confirm, change machines, manage machines/users)
--   boss  : view everything, edit machine allocation / schedule, export (cannot upload or confirm)
--   user  : upload + process + change machines, but only on plans they created
-- =====================================================================================================

create table if not exists public.machine_master (
  machine_no integer primary key,
  bar_gauge text not null,               -- e.g. '2BAR 28G'
  gauge text not null,                   -- e.g. '28G'
  bars text not null default '',         -- e.g. '2BAR'
  avail_days numeric,                    -- optional per-machine override of available days in the month
  efficiency numeric,                    -- optional per-machine efficiency override (1 = 100%)
  active boolean not null default true,
  sort_order integer not null,           -- order of the workbook's Machines sheet (decides tie-breaks)
  updated_at timestamptz not null default now()
);

-- The 19 machines of the Excel workbook, in the workbook's order.
insert into public.machine_master (machine_no, bar_gauge, gauge, bars, sort_order) values
  (1101,'2BAR 28G','28G','2BAR', 1), (1102,'2BAR 28G','28G','2BAR', 2), (1103,'2BAR 28G','28G','2BAR', 3), (1104,'2BAR 28G','28G','2BAR', 4),
  (1107,'2BAR 32G','32G','2BAR', 5), (1108,'2BAR 32G','32G','2BAR', 6), (1109,'2BAR 32G','32G','2BAR', 7), (1110,'2BAR 32G','32G','2BAR', 8),
  (1105,'3BAR 28G','28G','3BAR', 9), (1106,'3BAR 28G','28G','3BAR',10), (1113,'3BAR 28G','28G','3BAR',11), (1114,'3BAR 28G','28G','3BAR',12),
  (1115,'3BAR 28G','28G','3BAR',13), (1116,'3BAR 28G','28G','3BAR',14), (1117,'3BAR 28G','28G','3BAR',15), (1118,'3BAR 28G','28G','3BAR',16),
  (1111,'4BAR 28G','28G','4BAR',17), (1112,'4BAR 28G','28G','4BAR',18), (1119,'7BAR 22G','22G','7BAR',19)
on conflict (machine_no) do nothing;

create table if not exists public.monthly_plans (
  id uuid primary key default gen_random_uuid(),
  plan_month date not null,
  title text not null default '',
  status text not null default 'draft' check (status in ('draft','confirmed','archived')),
  version integer not null default 1,
  params jsonb not null default '{}'::jsonb,      -- the workbook's Parameters sheet
  settings jsonb not null default '{}'::jsonb,
  machines jsonb not null default '[]'::jsonb,    -- machine snapshot used for this plan
  summary jsonb not null default '{}'::jsonb,     -- totals shown on the history page
  created_by uuid references public.profiles(id),
  updated_by uuid references public.profiles(id),
  confirmed_by uuid references public.profiles(id),
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (plan_month, version)
);

create table if not exists public.production_uploads (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.monthly_plans(id) on delete cascade,
  kind text not null check (kind in ('orders','rates','poko','progress')),
  file_name text not null,
  row_count integer not null default 0,
  payload jsonb not null,                          -- the parsed rows of the uploaded sheet (original upload review)
  uploaded_by uuid references public.profiles(id),
  uploaded_at timestamptz not null default now()
);

create table if not exists public.production_orders (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.monthly_plans(id) on delete cascade,
  line_no integer not null,
  po_number text not null,
  material_code text not null default '',
  description text not null default '',
  greige_id text not null default '',
  bar_gauge text not null default '',
  gauge text not null default '',
  order_qty numeric,
  rate_16h numeric,
  priority numeric,
  due_date date,
  locked_machine_no integer references public.machine_master(machine_no),  -- MANUAL machine (separate from automatic)
  sort_key_override numeric,
  sched_start date,
  sched_end date,
  unique (plan_id, line_no),
  unique (plan_id, po_number)
);

create table if not exists public.machine_allocations (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.monthly_plans(id) on delete cascade,
  order_id uuid not null references public.production_orders(id) on delete cascade,
  auto_machine_no integer,                         -- result of the automatic (workbook) allocation
  final_machine_no integer,                        -- result including manual changes
  is_manual boolean not null default false,
  state text not null default 'UNALLOCATED' check (state in ('ALLOCATED','COMPLETED','UNALLOCATED')),
  status text not null default '',
  planned_qty numeric not null default 0,
  produced_qty numeric not null default 0,
  remaining_qty numeric not null default 0,
  run_hours numeric,
  start_hours numeric,
  end_hours numeric,
  seq integer,
  planned_start date,
  planned_end date,
  schedule_status text not null default '',
  priority numeric,
  changeover boolean not null default false,
  within_month text not null default '',
  note text not null default '',
  updated_at timestamptz not null default now(),
  unique (plan_id, order_id)
);

create table if not exists public.production_confirmations (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.monthly_plans(id) on delete cascade,
  po_number text not null,
  produced_qty numeric not null default 0,
  roll_count integer not null default 0,
  first_prod_date date,
  last_prod_date date,
  machine_no integer,
  by_machine jsonb not null default '{}'::jsonb,
  unique (plan_id, po_number)
);

create table if not exists public.allocation_history (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.monthly_plans(id) on delete cascade,
  po_number text not null default '',
  action text not null,
  from_machine_no integer,
  to_machine_no integer,
  detail text not null default '',
  changed_by uuid references public.profiles(id) default auth.uid(),
  changed_by_email text,
  changed_at timestamptz not null default now()
);

create table if not exists public.plan_snapshots (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.monthly_plans(id) on delete cascade,
  label text not null default '',
  snapshot jsonb not null,
  saved_by uuid references public.profiles(id) default auth.uid(),
  saved_at timestamptz not null default now()
);

create table if not exists public.machine_downtime (
  id uuid primary key default gen_random_uuid(),
  machine_no integer not null references public.machine_master(machine_no),
  start_date date not null,
  end_date date not null,
  reason text not null default '',
  created_by uuid references public.profiles(id) default auth.uid(),
  created_at timestamptz not null default now(),
  check (end_date >= start_date)
);

create index if not exists idx_monthly_plans_month on public.monthly_plans(plan_month desc);
create index if not exists idx_production_orders_plan on public.production_orders(plan_id);
create index if not exists idx_machine_allocations_plan on public.machine_allocations(plan_id);
create index if not exists idx_machine_allocations_machine on public.machine_allocations(plan_id, final_machine_no);
create index if not exists idx_allocation_history_plan on public.allocation_history(plan_id, changed_at desc);
create index if not exists idx_production_uploads_plan on public.production_uploads(plan_id, kind, uploaded_at desc);
create index if not exists idx_plan_snapshots_plan on public.plan_snapshots(plan_id, saved_at desc);

-- A plan is visible to admin and boss always, and to a user only when they created it.
create or replace function public.can_access_plan(p_plan uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.monthly_plans m
    where m.id = p_plan
      and (public.current_app_role() in ('admin','boss') or m.created_by = auth.uid())
  )
$$;

alter table public.machine_master enable row level security;
alter table public.monthly_plans enable row level security;
alter table public.production_uploads enable row level security;
alter table public.production_orders enable row level security;
alter table public.machine_allocations enable row level security;
alter table public.production_confirmations enable row level security;
alter table public.allocation_history enable row level security;
alter table public.plan_snapshots enable row level security;
alter table public.machine_downtime enable row level security;

drop policy if exists "machine_master_read" on public.machine_master;
drop policy if exists "machine_master_admin_write" on public.machine_master;
create policy "machine_master_read" on public.machine_master for select to authenticated using (true);
create policy "machine_master_admin_write" on public.machine_master for all to authenticated
  using (public.current_app_role() = 'admin') with check (public.current_app_role() = 'admin');

drop policy if exists "machine_downtime_read" on public.machine_downtime;
drop policy if exists "machine_downtime_write" on public.machine_downtime;
create policy "machine_downtime_read" on public.machine_downtime for select to authenticated using (true);
create policy "machine_downtime_write" on public.machine_downtime for all to authenticated
  using (public.current_app_role() in ('admin','boss')) with check (public.current_app_role() in ('admin','boss'));

drop policy if exists "plans_select" on public.monthly_plans;
drop policy if exists "plans_insert" on public.monthly_plans;
drop policy if exists "plans_update" on public.monthly_plans;
create policy "plans_select" on public.monthly_plans for select to authenticated
  using (public.current_app_role() in ('admin','boss') or created_by = auth.uid());
create policy "plans_insert" on public.monthly_plans for insert to authenticated
  with check (public.current_app_role() in ('admin','user') and created_by = auth.uid());
create policy "plans_update" on public.monthly_plans for update to authenticated
  using (public.current_app_role() in ('admin','boss') or created_by = auth.uid())
  with check (public.current_app_role() in ('admin','boss') or created_by = auth.uid());
-- There is intentionally no DELETE policy: monthly plans are never deleted.

drop policy if exists "uploads_select" on public.production_uploads;
drop policy if exists "uploads_insert" on public.production_uploads;
create policy "uploads_select" on public.production_uploads for select to authenticated using (public.can_access_plan(plan_id));
create policy "uploads_insert" on public.production_uploads for insert to authenticated
  with check (public.can_access_plan(plan_id) and public.current_app_role() in ('admin','user'));

drop policy if exists "orders_all" on public.production_orders;
create policy "orders_all" on public.production_orders for all to authenticated
  using (public.can_access_plan(plan_id)) with check (public.can_access_plan(plan_id));

drop policy if exists "allocations_all" on public.machine_allocations;
create policy "allocations_all" on public.machine_allocations for all to authenticated
  using (public.can_access_plan(plan_id)) with check (public.can_access_plan(plan_id));

drop policy if exists "confirmations_all" on public.production_confirmations;
create policy "confirmations_all" on public.production_confirmations for all to authenticated
  using (public.can_access_plan(plan_id)) with check (public.can_access_plan(plan_id));

drop policy if exists "history_select" on public.allocation_history;
drop policy if exists "history_insert" on public.allocation_history;
create policy "history_select" on public.allocation_history for select to authenticated using (public.can_access_plan(plan_id));
create policy "history_insert" on public.allocation_history for insert to authenticated with check (public.can_access_plan(plan_id));
-- Audit rows can never be changed or deleted from the app (no UPDATE / DELETE policy).

drop policy if exists "snapshots_select" on public.plan_snapshots;
drop policy if exists "snapshots_insert" on public.plan_snapshots;
create policy "snapshots_select" on public.plan_snapshots for select to authenticated using (public.can_access_plan(plan_id));
create policy "snapshots_insert" on public.plan_snapshots for insert to authenticated with check (public.can_access_plan(plan_id));

-- ===== Migration 002 (versioning, stable orders, manual confirmations, atomic save function) =====
-- Identical to supabase/migrations/002_plan_versioning_orders_sync.sql.
-- =====================================================================================================
-- MIGRATION 002 - monthly plan versioning, stable orders, manual production confirmations
-- Run this whole file ONCE in Supabase -> SQL Editor (safe to re-run). It is also included at the end of schema.sql.
--
-- Fixes
--  * "duplicate key value violates unique constraint monthly_plans_plan_month_version_key":
--      the version number is now chosen INSIDE the database, in the same transaction, under a per-month advisory lock,
--      so two saves / two browsers / a double click can never pick the same version. The unique constraint stays.
--  * Saving an existing plan always UPDATES that plan row (by id). A new version is only created when the app asks for one.
--  * Orders are UPSERTED by (plan_id, po_number): same Excel uploaded again = no duplicates; edited orders keep their database id;
--    orders removed from the plan are deleted in the same transaction.
--  * Idempotency key: repeated clicks / network retries with the same client_request_id return the same plan.
--  * Optimistic concurrency: a save is refused (clear CONFLICT message) if the plan was changed elsewhere since it was opened.
-- =====================================================================================================

alter table public.monthly_plans add column if not exists client_request_id uuid;
alter table public.monthly_plans add column if not exists row_version integer not null default 1;
create unique index if not exists uq_monthly_plans_client_request on public.monthly_plans(client_request_id) where client_request_id is not null;
create index if not exists idx_monthly_plans_created_by on public.monthly_plans(created_by);
create index if not exists idx_monthly_plans_status on public.monthly_plans(plan_month, status);
alter table public.monthly_plans drop constraint if exists monthly_plans_version_positive;
alter table public.monthly_plans add constraint monthly_plans_version_positive check (version >= 1);

-- Orders: keep the (plan_id, po_number) key, drop the line-number key (line numbers change when orders are added / removed).
alter table public.production_orders add column if not exists source text not null default 'upload';
alter table public.production_orders drop constraint if exists production_orders_plan_id_line_no_key;
create index if not exists idx_production_orders_plan_line on public.production_orders(plan_id, line_no);
create index if not exists idx_machine_allocations_order on public.machine_allocations(order_id);
create index if not exists idx_production_orders_locked on public.production_orders(plan_id, locked_machine_no);

-- Idempotent uploads / history rows (a retried save cannot insert them twice).
alter table public.production_uploads add column if not exists client_id uuid;
create unique index if not exists uq_production_uploads_client on public.production_uploads(client_id) where client_id is not null;
alter table public.allocation_history add column if not exists client_id uuid;
create unique index if not exists uq_allocation_history_client on public.allocation_history(client_id) where client_id is not null;

-- Production confirmations entered by hand (in addition to the rolls of the uploaded production sheet).
create table if not exists public.manual_confirmations (
  id uuid primary key,                                   -- generated by the app, so a re-save updates the same row
  plan_id uuid not null references public.monthly_plans(id) on delete cascade,
  po_number text not null,
  qty numeric not null check (qty >= 0),
  prod_date date,
  machine_no integer references public.machine_master(machine_no),
  note text not null default '',
  created_by uuid references public.profiles(id) default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists idx_manual_confirmations_plan_po on public.manual_confirmations(plan_id, po_number);
alter table public.manual_confirmations enable row level security;
drop policy if exists "manual_confirmations_all" on public.manual_confirmations;
create policy "manual_confirmations_all" on public.manual_confirmations for all to authenticated
  using (public.can_access_plan(plan_id)) with check (public.can_access_plan(plan_id));

-- ---------------------------------------------------------------------------------------------------
-- Atomic save. p = { plan:{id?, client_request_id?, expected_row_version?, plan_month, title, status, params, settings, machines, summary},
--                    orders:[...], allocations:[...], confirmations:[...], manual_confirmations:[...], uploads:[...], history:[...], snapshot:{...} }
-- Missing sections are left untouched. Returns {id, version, row_version, created}.
-- SECURITY DEFINER with explicit permission checks (admin/user may create; admin/boss may edit any plan; a user only their own;
-- boss cannot confirm or upload).
-- ---------------------------------------------------------------------------------------------------
drop function if exists public.save_plan_state(jsonb);
create or replace function public.save_plan_state(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan uuid;
  v_user uuid := auth.uid();
  v_role text;
  v_status text := coalesce(p->'plan'->>'status', 'draft');
  v_owner uuid;
  v_month date;
  v_version int;
  v_row_version int;
  v_expected int;
  v_req uuid := nullif(p->'plan'->>'client_request_id', '')::uuid;
  v_created boolean := false;
begin
  if v_user is null then
    raise exception 'Not signed in: your login session is missing or expired. Sign out and sign in again.';
  end if;
  select role into v_role from public.profiles where id = v_user;
  if v_role is null then
    raise exception 'Your account has no profile row. Run supabase/assign_known_roles.sql (or insert a row in public.profiles for this user).';
  end if;
  if v_role not in ('admin', 'boss', 'user') then
    raise exception 'Unknown role "%" in public.profiles.', v_role;
  end if;
  if v_status = 'confirmed' and v_role = 'boss' then
    raise exception 'Boss accounts cannot confirm a plan.';
  end if;
  if p ? 'uploads' and v_role = 'boss' and jsonb_array_length(p->'uploads') > 0 then
    raise exception 'Boss accounts cannot upload files.';
  end if;

  v_plan := nullif(p->'plan'->>'id', '')::uuid;

  -- ---- create (new month or new version) ----------------------------------------------------------
  if v_plan is null then
    if v_role not in ('admin', 'user') then
      raise exception 'Only admin and user accounts can create a plan (your role: %).', v_role;
    end if;
    v_month := (p->'plan'->>'plan_month')::date;
    if v_month is null then
      raise exception 'plan_month is required.';
    end if;
    v_month := date_trunc('month', v_month)::date;
    -- one save at a time per month: the next version number cannot be taken twice
    perform pg_advisory_xact_lock(hashtext('monthly_plans:' || v_month::text));
    -- same request sent twice (double click / retry) -> reuse the plan it already created
    if v_req is not null then
      select id into v_plan from public.monthly_plans where client_request_id = v_req;
    end if;
    if v_plan is null then
      select coalesce(max(version), 0) + 1 into v_version from public.monthly_plans where plan_month = v_month;
      insert into public.monthly_plans (plan_month, title, status, version, params, settings, machines, summary, created_by, updated_by,
                                        confirmed_by, confirmed_at, client_request_id, row_version)
      values (
        v_month, coalesce(p->'plan'->>'title', ''), v_status, v_version,
        coalesce(p->'plan'->'params', '{}'::jsonb), coalesce(p->'plan'->'settings', '{}'::jsonb), coalesce(p->'plan'->'machines', '[]'::jsonb),
        coalesce(p->'plan'->'summary', '{}'::jsonb), v_user, v_user,
        case when v_status = 'confirmed' then v_user else null end, case when v_status = 'confirmed' then now() else null end, v_req, 1
      ) returning id, row_version into v_plan, v_row_version;
      v_created := true;
    end if;
  end if;

  -- ---- update (also reached by an idempotent retry) -----------------------------------------------
  if not v_created then
    select created_by, row_version, version into v_owner, v_row_version, v_version from public.monthly_plans where id = v_plan for update;
    if not found then
      raise exception 'Plan % was not found.', v_plan;
    end if;
    if not (v_role in ('admin', 'boss') or v_owner = v_user) then
      raise exception 'This plan was created by another user; your role (%) may not change it.', v_role;
    end if;
    v_expected := nullif(p->'plan'->>'expected_row_version', '')::int;
    if v_expected is not null and v_expected <> v_row_version then
      raise exception 'CONFLICT: this plan was changed by someone else (or in another browser tab) after you opened it. Reload the plan, then repeat your change.';
    end if;
    update public.monthly_plans set
      title = coalesce(p->'plan'->>'title', title),
      status = v_status,
      params = coalesce(p->'plan'->'params', params),
      settings = coalesce(p->'plan'->'settings', settings),
      machines = coalesce(p->'plan'->'machines', machines),
      summary = coalesce(p->'plan'->'summary', summary),
      updated_by = v_user,
      updated_at = now(),
      row_version = row_version + 1,
      confirmed_by = case when v_status = 'confirmed' and confirmed_at is null then v_user else confirmed_by end,
      confirmed_at = case when v_status = 'confirmed' and confirmed_at is null then now() else confirmed_at end
    where id = v_plan
    returning row_version into v_row_version;
  end if;

  -- ---- orders: upsert by (plan, PO number); delete the ones that are no longer in the plan ---------
  if p ? 'orders' then
    delete from public.production_orders po
    where po.plan_id = v_plan
      and not exists (select 1 from jsonb_array_elements(p->'orders') o where o->>'po_number' = po.po_number);

    insert into public.production_orders (plan_id, line_no, po_number, material_code, description, greige_id, bar_gauge, gauge, order_qty, rate_16h,
                                          priority, due_date, locked_machine_no, sort_key_override, sched_start, sched_end, source)
    select distinct on (o->>'po_number')
           v_plan, (o->>'line_no')::int, o->>'po_number', coalesce(o->>'material_code', ''), coalesce(o->>'description', ''),
           coalesce(o->>'greige_id', ''), coalesce(o->>'bar_gauge', ''), coalesce(o->>'gauge', ''), (o->>'order_qty')::numeric, (o->>'rate_16h')::numeric,
           (o->>'priority')::numeric, (o->>'due_date')::date, (o->>'locked_machine_no')::int, (o->>'sort_key_override')::numeric,
           (o->>'sched_start')::date, (o->>'sched_end')::date, coalesce(o->>'source', 'upload')
    from jsonb_array_elements(p->'orders') o
    order by o->>'po_number', (o->>'line_no')::int
    on conflict (plan_id, po_number) do update set
      line_no = excluded.line_no, material_code = excluded.material_code, description = excluded.description, greige_id = excluded.greige_id,
      bar_gauge = excluded.bar_gauge, gauge = excluded.gauge, order_qty = excluded.order_qty, rate_16h = excluded.rate_16h, priority = excluded.priority,
      due_date = excluded.due_date, locked_machine_no = excluded.locked_machine_no, sort_key_override = excluded.sort_key_override,
      sched_start = excluded.sched_start, sched_end = excluded.sched_end, source = excluded.source;
  end if;

  -- ---- allocation results are derived data: replaced as a whole inside the same transaction -------
  if p ? 'allocations' then
    delete from public.machine_allocations where plan_id = v_plan;
    insert into public.machine_allocations (plan_id, order_id, auto_machine_no, final_machine_no, is_manual, state, status, planned_qty, produced_qty,
                                            remaining_qty, run_hours, start_hours, end_hours, seq, planned_start, planned_end, schedule_status, priority,
                                            changeover, within_month, note)
    select v_plan, po.id, (a->>'auto_machine_no')::int, (a->>'final_machine_no')::int, coalesce((a->>'is_manual')::boolean, false),
           coalesce(a->>'state', 'UNALLOCATED'), coalesce(a->>'status', ''), coalesce((a->>'planned_qty')::numeric, 0), coalesce((a->>'produced_qty')::numeric, 0),
           coalesce((a->>'remaining_qty')::numeric, 0), (a->>'run_hours')::numeric, (a->>'start_hours')::numeric, (a->>'end_hours')::numeric,
           (a->>'seq')::int, (a->>'planned_start')::date, (a->>'planned_end')::date, coalesce(a->>'schedule_status', ''), (a->>'priority')::numeric,
           coalesce((a->>'changeover')::boolean, false), coalesce(a->>'within_month', ''), coalesce(a->>'note', '')
    from (select distinct on (a0->>'po_number') a0 as a from jsonb_array_elements(p->'allocations') a0 order by a0->>'po_number') x
    join public.production_orders po on po.plan_id = v_plan and po.po_number = (x.a->>'po_number');
  end if;

  if p ? 'confirmations' then
    delete from public.production_confirmations where plan_id = v_plan;
    insert into public.production_confirmations (plan_id, po_number, produced_qty, roll_count, first_prod_date, last_prod_date, machine_no, by_machine)
    select v_plan, c->>'po_number', coalesce((c->>'produced_qty')::numeric, 0), coalesce((c->>'roll_count')::int, 0),
           (c->>'first_prod_date')::date, (c->>'last_prod_date')::date, (c->>'machine_no')::int, coalesce(c->'by_machine', '{}'::jsonb)
    from jsonb_array_elements(p->'confirmations') c;
  end if;

  if p ? 'manual_confirmations' then
    delete from public.manual_confirmations m
    where m.plan_id = v_plan
      and not exists (select 1 from jsonb_array_elements(p->'manual_confirmations') x where (x->>'id')::uuid = m.id);
    insert into public.manual_confirmations (id, plan_id, po_number, qty, prod_date, machine_no, note, created_by)
    select (x->>'id')::uuid, v_plan, x->>'po_number', (x->>'qty')::numeric, (x->>'prod_date')::date, (x->>'machine_no')::int, coalesce(x->>'note', ''), v_user
    from jsonb_array_elements(p->'manual_confirmations') x
    on conflict (id) do update set po_number = excluded.po_number, qty = excluded.qty, prod_date = excluded.prod_date,
                                   machine_no = excluded.machine_no, note = excluded.note
    where public.manual_confirmations.plan_id = v_plan;
  end if;

  if p ? 'uploads' then
    insert into public.production_uploads (plan_id, kind, file_name, row_count, payload, uploaded_by, client_id)
    select v_plan, u->>'kind', coalesce(u->>'file_name', ''), coalesce((u->>'row_count')::int, 0), u->'payload', v_user, nullif(u->>'client_id', '')::uuid
    from jsonb_array_elements(p->'uploads') u
    on conflict (client_id) where client_id is not null do nothing;
  end if;

  if p ? 'history' then
    insert into public.allocation_history (plan_id, po_number, action, from_machine_no, to_machine_no, detail, changed_by, changed_by_email, client_id)
    select v_plan, coalesce(h->>'po_number', ''), h->>'action', (h->>'from_machine_no')::int, (h->>'to_machine_no')::int, coalesce(h->>'detail', ''),
           v_user, (select email from public.profiles where id = v_user), nullif(h->>'client_id', '')::uuid
    from jsonb_array_elements(p->'history') h
    on conflict (client_id) where client_id is not null do nothing;
  end if;

  if p ? 'snapshot' then
    insert into public.plan_snapshots (plan_id, label, snapshot, saved_by)
    values (v_plan, coalesce(p->'snapshot'->>'label', ''), p->'snapshot'->'data', v_user);
  end if;

  return jsonb_build_object('id', v_plan, 'version', v_version, 'row_version', v_row_version, 'created', v_created);
end;
$$;

revoke all on function public.save_plan_state(jsonb) from public;
revoke all on function public.save_plan_state(jsonb) from anon;
grant execute on function public.save_plan_state(jsonb) to authenticated;

-- ---- Diagnostics (read-only) ---------------------------------------------------------------------
select table_name from information_schema.tables where table_schema = 'public'
  and table_name in ('machine_master','monthly_plans','production_uploads','production_orders','machine_allocations','production_confirmations',
                     'manual_confirmations','allocation_history','plan_snapshots','machine_downtime')
order by table_name;                                          -- 10 rows expected
select id, email, role from public.profiles order by email;   -- every account needs a role
select plan_month, version, status, row_version from public.monthly_plans order by plan_month desc, version desc;


-- ===== Migration 003 (machine working hours, PO->KO mapping, production quantity uploads, upload history) =====
-- Identical to supabase/migrations/003_machine_hours_po_ko_production_uploads.sql.
-- =====================================================================================================
-- MIGRATION 003 - machine working hours (16 / 24), PO->KO reference mapping, production quantity uploads, upload history
-- Run this whole file ONCE in Supabase -> SQL Editor (safe to re-run). Requires migration 002 (it is also included at the end of schema.sql).
--
--  * machine_master.working_hours : 16 or 24 hours per day per machine (NULL = the plan default, 16 h, i.e. unchanged until configured)
--  * production_orders.ko_number  : legacy order (KO) of each PO
--  * po_ko_map                    : reference table PO -> KO (PO is the unique key; upload again at any time, rows are upserted)
--  * upload_batches               : history of every machine-allocation / production-quantity / PO->KO upload
--  * production_quantity_records  : one row per PO per Production Upload (cumulative or daily) - historical, never deleted
-- =====================================================================================================

alter table public.machine_master add column if not exists working_hours smallint;
alter table public.machine_master drop constraint if exists machine_master_working_hours_check;
alter table public.machine_master add constraint machine_master_working_hours_check check (working_hours is null or working_hours in (16, 24));

alter table public.production_orders add column if not exists ko_number text;
create index if not exists idx_production_orders_ko on public.production_orders(ko_number);

create table if not exists public.upload_batches (
  id uuid primary key,                                   -- generated by the app (a retried save cannot duplicate it)
  plan_id uuid references public.monthly_plans(id) on delete cascade,   -- NULL = global reference data (PO->KO)
  kind text not null check (kind in ('machine_alloc', 'production_qty', 'po_ko')),
  mode text check (mode in ('cumulative', 'daily')),     -- production_qty only
  production_date date,                                  -- production_qty: the day (daily) or the "as of" day (cumulative)
  file_name text not null default '',
  file_hash text not null default '',
  rows_total integer not null default 0,
  rows_applied integer not null default 0,
  rows_skipped integer not null default 0,
  summary jsonb not null default '{}'::jsonb,
  created_by uuid references public.profiles(id) default auth.uid(),
  created_at timestamptz not null default now()
);
-- The same production file for the same day and mode can never be processed twice (cumulative or daily).
create unique index if not exists uq_upload_batches_production_once on public.upload_batches(plan_id, mode, production_date, file_hash) where kind = 'production_qty';
create index if not exists idx_upload_batches_plan on public.upload_batches(plan_id, kind, created_at desc);

create table if not exists public.production_quantity_records (
  id uuid primary key,
  plan_id uuid not null references public.monthly_plans(id) on delete cascade,
  batch_id uuid not null references public.upload_batches(id) on delete cascade,
  po_number text not null,
  mode text not null check (mode in ('cumulative', 'daily')),
  qty numeric not null check (qty >= 0),
  produced_before numeric not null default 0,
  produced_after numeric not null default 0,
  flagged boolean not null default false,                -- more than the order quantity: kept for review
  production_date date,
  created_at timestamptz not null default now()
);
create index if not exists idx_production_records_plan_po on public.production_quantity_records(plan_id, po_number, created_at);
create index if not exists idx_production_records_batch on public.production_quantity_records(batch_id);

create table if not exists public.po_ko_map (
  po_number text primary key,                            -- Production Ord. (PO) - the unique matching reference
  ko_number text not null,                               -- Legacy No. (KO)
  updated_by uuid references public.profiles(id) default auth.uid(),
  updated_at timestamptz not null default now(),
  source_batch uuid references public.upload_batches(id) on delete set null
);
create index if not exists idx_po_ko_map_ko on public.po_ko_map(ko_number);

alter table public.upload_batches enable row level security;
alter table public.production_quantity_records enable row level security;
alter table public.po_ko_map enable row level security;

drop policy if exists "upload_batches_select" on public.upload_batches;
create policy "upload_batches_select" on public.upload_batches for select to authenticated
  using (plan_id is null or public.can_access_plan(plan_id));
drop policy if exists "production_records_select" on public.production_quantity_records;
create policy "production_records_select" on public.production_quantity_records for select to authenticated using (public.can_access_plan(plan_id));
drop policy if exists "po_ko_map_select" on public.po_ko_map;
create policy "po_ko_map_select" on public.po_ko_map for select to authenticated using (true);
-- No INSERT/UPDATE/DELETE policies: these tables are written only by the SECURITY DEFINER functions below (history cannot be edited from the app).

-- ---------------------------------------------------------------------------------------------------
-- save_plan_state (replaces the version of migration 002; adds ko_number, upload_batches, production_records)
-- ---------------------------------------------------------------------------------------------------
drop function if exists public.save_plan_state(jsonb);
create or replace function public.save_plan_state(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan uuid;
  v_user uuid := auth.uid();
  v_role text;
  v_status text := coalesce(p->'plan'->>'status', 'draft');
  v_owner uuid;
  v_month date;
  v_version int;
  v_row_version int;
  v_expected int;
  v_req uuid := nullif(p->'plan'->>'client_request_id', '')::uuid;
  v_created boolean := false;
begin
  if v_user is null then
    raise exception 'Not signed in: your login session is missing or expired. Sign out and sign in again.';
  end if;
  select role into v_role from public.profiles where id = v_user;
  if v_role is null then
    raise exception 'Your account has no profile row. Run supabase/assign_known_roles.sql (or insert a row in public.profiles for this user).';
  end if;
  if v_role not in ('admin', 'boss', 'user') then
    raise exception 'Unknown role "%" in public.profiles.', v_role;
  end if;
  if v_status = 'confirmed' and v_role = 'boss' then
    raise exception 'Boss accounts cannot confirm a plan.';
  end if;
  if p ? 'uploads' and v_role = 'boss' and jsonb_array_length(p->'uploads') > 0 then
    raise exception 'Boss accounts cannot upload files.';
  end if;

  v_plan := nullif(p->'plan'->>'id', '')::uuid;

  -- ---- create (new month or new version) ----------------------------------------------------------
  if v_plan is null then
    if v_role not in ('admin', 'user') then
      raise exception 'Only admin and user accounts can create a plan (your role: %).', v_role;
    end if;
    v_month := (p->'plan'->>'plan_month')::date;
    if v_month is null then
      raise exception 'plan_month is required.';
    end if;
    v_month := date_trunc('month', v_month)::date;
    -- one save at a time per month: the next version number cannot be taken twice
    perform pg_advisory_xact_lock(hashtext('monthly_plans:' || v_month::text));
    -- same request sent twice (double click / retry) -> reuse the plan it already created
    if v_req is not null then
      select id into v_plan from public.monthly_plans where client_request_id = v_req;
    end if;
    if v_plan is null then
      select coalesce(max(version), 0) + 1 into v_version from public.monthly_plans where plan_month = v_month;
      insert into public.monthly_plans (plan_month, title, status, version, params, settings, machines, summary, created_by, updated_by,
                                        confirmed_by, confirmed_at, client_request_id, row_version)
      values (
        v_month, coalesce(p->'plan'->>'title', ''), v_status, v_version,
        coalesce(p->'plan'->'params', '{}'::jsonb), coalesce(p->'plan'->'settings', '{}'::jsonb), coalesce(p->'plan'->'machines', '[]'::jsonb),
        coalesce(p->'plan'->'summary', '{}'::jsonb), v_user, v_user,
        case when v_status = 'confirmed' then v_user else null end, case when v_status = 'confirmed' then now() else null end, v_req, 1
      ) returning id, row_version into v_plan, v_row_version;
      v_created := true;
    end if;
  end if;

  -- ---- update (also reached by an idempotent retry) -----------------------------------------------
  if not v_created then
    select created_by, row_version, version into v_owner, v_row_version, v_version from public.monthly_plans where id = v_plan for update;
    if not found then
      raise exception 'Plan % was not found.', v_plan;
    end if;
    if not (v_role in ('admin', 'boss') or v_owner = v_user) then
      raise exception 'This plan was created by another user; your role (%) may not change it.', v_role;
    end if;
    v_expected := nullif(p->'plan'->>'expected_row_version', '')::int;
    if v_expected is not null and v_expected <> v_row_version then
      raise exception 'CONFLICT: this plan was changed by someone else (or in another browser tab) after you opened it. Reload the plan, then repeat your change.';
    end if;
    update public.monthly_plans set
      title = coalesce(p->'plan'->>'title', title),
      status = v_status,
      params = coalesce(p->'plan'->'params', params),
      settings = coalesce(p->'plan'->'settings', settings),
      machines = coalesce(p->'plan'->'machines', machines),
      summary = coalesce(p->'plan'->'summary', summary),
      updated_by = v_user,
      updated_at = now(),
      row_version = row_version + 1,
      confirmed_by = case when v_status = 'confirmed' and confirmed_at is null then v_user else confirmed_by end,
      confirmed_at = case when v_status = 'confirmed' and confirmed_at is null then now() else confirmed_at end
    where id = v_plan
    returning row_version into v_row_version;
  end if;

  -- ---- orders: upsert by (plan, PO number); delete the ones that are no longer in the plan ---------
  if p ? 'orders' then
    delete from public.production_orders po
    where po.plan_id = v_plan
      and not exists (select 1 from jsonb_array_elements(p->'orders') o where o->>'po_number' = po.po_number);

    insert into public.production_orders (plan_id, line_no, po_number, material_code, description, greige_id, bar_gauge, gauge, order_qty, rate_16h,
                                          priority, due_date, locked_machine_no, sort_key_override, sched_start, sched_end, source, ko_number)
    select distinct on (o->>'po_number')
           v_plan, (o->>'line_no')::int, o->>'po_number', coalesce(o->>'material_code', ''), coalesce(o->>'description', ''),
           coalesce(o->>'greige_id', ''), coalesce(o->>'bar_gauge', ''), coalesce(o->>'gauge', ''), (o->>'order_qty')::numeric, (o->>'rate_16h')::numeric,
           (o->>'priority')::numeric, (o->>'due_date')::date, (o->>'locked_machine_no')::int, (o->>'sort_key_override')::numeric,
           (o->>'sched_start')::date, (o->>'sched_end')::date, coalesce(o->>'source', 'upload'), nullif(o->>'ko_number', '')
    from jsonb_array_elements(p->'orders') o
    order by o->>'po_number', (o->>'line_no')::int
    on conflict (plan_id, po_number) do update set
      line_no = excluded.line_no, material_code = excluded.material_code, description = excluded.description, greige_id = excluded.greige_id,
      bar_gauge = excluded.bar_gauge, gauge = excluded.gauge, order_qty = excluded.order_qty, rate_16h = excluded.rate_16h, priority = excluded.priority,
      due_date = excluded.due_date, locked_machine_no = excluded.locked_machine_no, sort_key_override = excluded.sort_key_override,
      sched_start = excluded.sched_start, sched_end = excluded.sched_end, source = excluded.source, ko_number = excluded.ko_number;
  end if;

  -- ---- allocation results are derived data: replaced as a whole inside the same transaction -------
  if p ? 'allocations' then
    delete from public.machine_allocations where plan_id = v_plan;
    insert into public.machine_allocations (plan_id, order_id, auto_machine_no, final_machine_no, is_manual, state, status, planned_qty, produced_qty,
                                            remaining_qty, run_hours, start_hours, end_hours, seq, planned_start, planned_end, schedule_status, priority,
                                            changeover, within_month, note)
    select v_plan, po.id, (a->>'auto_machine_no')::int, (a->>'final_machine_no')::int, coalesce((a->>'is_manual')::boolean, false),
           coalesce(a->>'state', 'UNALLOCATED'), coalesce(a->>'status', ''), coalesce((a->>'planned_qty')::numeric, 0), coalesce((a->>'produced_qty')::numeric, 0),
           coalesce((a->>'remaining_qty')::numeric, 0), (a->>'run_hours')::numeric, (a->>'start_hours')::numeric, (a->>'end_hours')::numeric,
           (a->>'seq')::int, (a->>'planned_start')::date, (a->>'planned_end')::date, coalesce(a->>'schedule_status', ''), (a->>'priority')::numeric,
           coalesce((a->>'changeover')::boolean, false), coalesce(a->>'within_month', ''), coalesce(a->>'note', '')
    from (select distinct on (a0->>'po_number') a0 as a from jsonb_array_elements(p->'allocations') a0 order by a0->>'po_number') x
    join public.production_orders po on po.plan_id = v_plan and po.po_number = (x.a->>'po_number');
  end if;

  if p ? 'confirmations' then
    delete from public.production_confirmations where plan_id = v_plan;
    insert into public.production_confirmations (plan_id, po_number, produced_qty, roll_count, first_prod_date, last_prod_date, machine_no, by_machine)
    select v_plan, c->>'po_number', coalesce((c->>'produced_qty')::numeric, 0), coalesce((c->>'roll_count')::int, 0),
           (c->>'first_prod_date')::date, (c->>'last_prod_date')::date, (c->>'machine_no')::int, coalesce(c->'by_machine', '{}'::jsonb)
    from jsonb_array_elements(p->'confirmations') c;
  end if;

  -- ---- upload history + production quantity ledger (append only; a retried save cannot insert them twice) ----
  if p ? 'upload_batches' then
    insert into public.upload_batches (id, plan_id, kind, mode, production_date, file_name, file_hash, rows_total, rows_applied, rows_skipped, summary, created_by)
    select (b->>'id')::uuid, v_plan, b->>'kind', nullif(b->>'mode', ''), (b->>'production_date')::date, coalesce(b->>'file_name', ''), coalesce(b->>'file_hash', ''),
           coalesce((b->>'rows_total')::int, 0), coalesce((b->>'rows_applied')::int, 0), coalesce((b->>'rows_skipped')::int, 0), coalesce(b->'summary', '{}'::jsonb), v_user
    from jsonb_array_elements(p->'upload_batches') b
    on conflict (id) do nothing;
  end if;

  if p ? 'production_records' then
    insert into public.production_quantity_records (id, plan_id, batch_id, po_number, mode, qty, produced_before, produced_after, flagged, production_date)
    select (r->>'id')::uuid, v_plan, (r->>'batch_id')::uuid, r->>'po_number', r->>'mode', (r->>'qty')::numeric, coalesce((r->>'produced_before')::numeric, 0),
           coalesce((r->>'produced_after')::numeric, 0), coalesce((r->>'flagged')::boolean, false), (r->>'production_date')::date
    from jsonb_array_elements(p->'production_records') r
    on conflict (id) do nothing;
  end if;

  if p ? 'manual_confirmations' then
    delete from public.manual_confirmations m
    where m.plan_id = v_plan
      and not exists (select 1 from jsonb_array_elements(p->'manual_confirmations') x where (x->>'id')::uuid = m.id);
    insert into public.manual_confirmations (id, plan_id, po_number, qty, prod_date, machine_no, note, created_by)
    select (x->>'id')::uuid, v_plan, x->>'po_number', (x->>'qty')::numeric, (x->>'prod_date')::date, (x->>'machine_no')::int, coalesce(x->>'note', ''), v_user
    from jsonb_array_elements(p->'manual_confirmations') x
    on conflict (id) do update set po_number = excluded.po_number, qty = excluded.qty, prod_date = excluded.prod_date,
                                   machine_no = excluded.machine_no, note = excluded.note
    where public.manual_confirmations.plan_id = v_plan;
  end if;

  if p ? 'uploads' then
    insert into public.production_uploads (plan_id, kind, file_name, row_count, payload, uploaded_by, client_id)
    select v_plan, u->>'kind', coalesce(u->>'file_name', ''), coalesce((u->>'row_count')::int, 0), u->'payload', v_user, nullif(u->>'client_id', '')::uuid
    from jsonb_array_elements(p->'uploads') u
    on conflict (client_id) where client_id is not null do nothing;
  end if;

  if p ? 'history' then
    insert into public.allocation_history (plan_id, po_number, action, from_machine_no, to_machine_no, detail, changed_by, changed_by_email, client_id)
    select v_plan, coalesce(h->>'po_number', ''), h->>'action', (h->>'from_machine_no')::int, (h->>'to_machine_no')::int, coalesce(h->>'detail', ''),
           v_user, (select email from public.profiles where id = v_user), nullif(h->>'client_id', '')::uuid
    from jsonb_array_elements(p->'history') h
    on conflict (client_id) where client_id is not null do nothing;
  end if;

  if p ? 'snapshot' then
    insert into public.plan_snapshots (plan_id, label, snapshot, saved_by)
    values (v_plan, coalesce(p->'snapshot'->>'label', ''), p->'snapshot'->'data', v_user);
  end if;

  return jsonb_build_object('id', v_plan, 'version', v_version, 'row_version', v_row_version, 'created', v_created);
end;
$$;

revoke all on function public.save_plan_state(jsonb) from public;
revoke all on function public.save_plan_state(jsonb) from anon;
grant execute on function public.save_plan_state(jsonb) to authenticated;

-- ---------------------------------------------------------------------------------------------------
-- PO -> KO mapping upload. Reference data, independent of any monthly plan version.
-- p = { rows:[{po_number, ko_number}], batch:{id, file_name, file_hash, rows_total, rows_applied, rows_skipped, summary} }
-- Upserts by PO (no duplicates), updates ko_number on every existing order of that PO, and writes the upload history. Atomic.
-- ---------------------------------------------------------------------------------------------------
create or replace function public.save_po_ko_map(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_role text;
  v_new int := 0;
  v_upd int := 0;
  v_same int := 0;
  v_orders int := 0;
begin
  if v_user is null then
    raise exception 'Not signed in: your login session is missing or expired. Sign out and sign in again.';
  end if;
  select role into v_role from public.profiles where id = v_user;
  if v_role is null or v_role not in ('admin', 'user') then
    raise exception 'Only admin and user accounts can upload the PO to KO mapping (your role: %).', coalesce(v_role, 'none');
  end if;

  select count(*) filter (where m.po_number is null),
         count(*) filter (where m.po_number is not null and m.ko_number <> r.ko),
         count(*) filter (where m.po_number is not null and m.ko_number = r.ko)
    into v_new, v_upd, v_same
  from (select distinct on (x->>'po_number') x->>'po_number' as po, x->>'ko_number' as ko
        from jsonb_array_elements(p->'rows') x where coalesce(x->>'po_number', '') <> '' and coalesce(x->>'ko_number', '') <> ''
        order by x->>'po_number') r
  left join public.po_ko_map m on m.po_number = r.po;

  if p ? 'batch' then
    insert into public.upload_batches (id, plan_id, kind, mode, production_date, file_name, file_hash, rows_total, rows_applied, rows_skipped, summary, created_by)
    values ((p->'batch'->>'id')::uuid, null, 'po_ko', null, null, coalesce(p->'batch'->>'file_name', ''), coalesce(p->'batch'->>'file_hash', ''),
            coalesce((p->'batch'->>'rows_total')::int, 0), coalesce((p->'batch'->>'rows_applied')::int, 0), coalesce((p->'batch'->>'rows_skipped')::int, 0),
            coalesce(p->'batch'->'summary', '{}'::jsonb), v_user)
    on conflict (id) do nothing;
  end if;

  insert into public.po_ko_map (po_number, ko_number, updated_by, source_batch)
  select distinct on (x->>'po_number') x->>'po_number', x->>'ko_number', v_user, nullif(p->'batch'->>'id', '')::uuid
  from jsonb_array_elements(p->'rows') x
  where coalesce(x->>'po_number', '') <> '' and coalesce(x->>'ko_number', '') <> ''
  order by x->>'po_number'
  on conflict (po_number) do update
    set ko_number = excluded.ko_number, updated_at = now(), updated_by = v_user, source_batch = excluded.source_batch
    where public.po_ko_map.ko_number is distinct from excluded.ko_number;

  update public.production_orders po set ko_number = m.ko_number
  from public.po_ko_map m
  where m.po_number = po.po_number and po.ko_number is distinct from m.ko_number;
  get diagnostics v_orders = row_count;

  return jsonb_build_object('new', v_new, 'updated', v_upd, 'unchanged', v_same, 'orders_updated', v_orders);
end;
$$;

revoke all on function public.save_po_ko_map(jsonb) from public;
revoke all on function public.save_po_ko_map(jsonb) from anon;
grant execute on function public.save_po_ko_map(jsonb) to authenticated;

-- ---- Diagnostics (read-only) ---------------------------------------------------------------------
select table_name from information_schema.tables where table_schema = 'public'
  and table_name in ('machine_master','monthly_plans','production_orders','manual_confirmations','upload_batches','production_quantity_records','po_ko_map','allocation_history')
order by table_name;                                                   -- 8 rows expected
select machine_no, bar_gauge, working_hours from public.machine_master order by sort_order;   -- working_hours NULL = default (16 h)
select count(*) as po_ko_rows from public.po_ko_map;


-- ===== Migration 004 (shared workspace: every login sees every plan; app_settings) =====
-- Identical to supabase/migrations/004_shared_plans_all_logins.sql.
-- =====================================================================================================
-- MIGRATION 004 - shared workspace: every signed-in account can SEE every monthly plan (any device, any login)
-- Run this whole file ONCE in Supabase -> SQL Editor (safe to re-run). Requires migrations 002 and 003.
--
-- Before: an account with the role "user" could only see the plans it created itself, so the allocated machines / orders of a month
--         were invisible when you signed in with another account. Admin and boss accounts already saw everything.
-- Now:    reading is open to admin, boss AND user. Writing is controlled by can_write_plan():
--           admin, boss : any plan
--           user        : any plan while the switch "users may edit all plans" (table app_settings) is on - the default -
--                         otherwise only the plans they created.
--         Uploading / confirming stays admin + user only (boss cannot), exactly as before.
-- =====================================================================================================

create table if not exists public.app_settings (
  key text primary key,
  value text not null,
  updated_by uuid references public.profiles(id) default auth.uid(),
  updated_at timestamptz not null default now()
);
alter table public.app_settings enable row level security;
drop policy if exists "app_settings_read" on public.app_settings;
drop policy if exists "app_settings_admin_write" on public.app_settings;
create policy "app_settings_read" on public.app_settings for select to authenticated using (true);
create policy "app_settings_admin_write" on public.app_settings for all to authenticated
  using (public.current_app_role() = 'admin') with check (public.current_app_role() = 'admin');
insert into public.app_settings (key, value) values ('users_edit_all_plans', 'true') on conflict (key) do nothing;

create or replace function public.users_edit_all_plans()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select value = 'true' from public.app_settings where key = 'users_edit_all_plans'), true)
$$;

-- read access: any signed-in account that has a role
create or replace function public.can_read_plan(p_plan uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.current_app_role() in ('admin', 'boss', 'user') and exists (select 1 from public.monthly_plans m where m.id = p_plan)
$$;

-- write access
create or replace function public.can_write_plan(p_plan uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.monthly_plans m
    where m.id = p_plan
      and (public.current_app_role() in ('admin', 'boss')
           or (public.current_app_role() = 'user' and (public.users_edit_all_plans() or m.created_by = auth.uid())))
  )
$$;

-- can_access_plan is kept (older policies / functions call it): it now means "may read"
create or replace function public.can_access_plan(p_plan uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.can_read_plan(p_plan)
$$;

-- ---- policies: split read and write -----------------------------------------------------------------
drop policy if exists "plans_select" on public.monthly_plans;
create policy "plans_select" on public.monthly_plans for select to authenticated
  using (public.current_app_role() in ('admin', 'boss', 'user'));
drop policy if exists "plans_update" on public.monthly_plans;
create policy "plans_update" on public.monthly_plans for update to authenticated
  using (public.can_write_plan(id)) with check (public.can_write_plan(id));

drop policy if exists "uploads_select" on public.production_uploads;
create policy "uploads_select" on public.production_uploads for select to authenticated using (public.can_read_plan(plan_id));
drop policy if exists "uploads_insert" on public.production_uploads;
create policy "uploads_insert" on public.production_uploads for insert to authenticated
  with check (public.can_write_plan(plan_id) and public.current_app_role() in ('admin', 'user'));

drop policy if exists "orders_all" on public.production_orders;
drop policy if exists "orders_select" on public.production_orders;
drop policy if exists "orders_write" on public.production_orders;
create policy "orders_select" on public.production_orders for select to authenticated using (public.can_read_plan(plan_id));
create policy "orders_write" on public.production_orders for all to authenticated using (public.can_write_plan(plan_id)) with check (public.can_write_plan(plan_id));

drop policy if exists "allocations_all" on public.machine_allocations;
drop policy if exists "allocations_select" on public.machine_allocations;
drop policy if exists "allocations_write" on public.machine_allocations;
create policy "allocations_select" on public.machine_allocations for select to authenticated using (public.can_read_plan(plan_id));
create policy "allocations_write" on public.machine_allocations for all to authenticated using (public.can_write_plan(plan_id)) with check (public.can_write_plan(plan_id));

drop policy if exists "confirmations_all" on public.production_confirmations;
drop policy if exists "confirmations_select" on public.production_confirmations;
drop policy if exists "confirmations_write" on public.production_confirmations;
create policy "confirmations_select" on public.production_confirmations for select to authenticated using (public.can_read_plan(plan_id));
create policy "confirmations_write" on public.production_confirmations for all to authenticated using (public.can_write_plan(plan_id)) with check (public.can_write_plan(plan_id));

drop policy if exists "manual_confirmations_all" on public.manual_confirmations;
drop policy if exists "manual_confirmations_select" on public.manual_confirmations;
drop policy if exists "manual_confirmations_write" on public.manual_confirmations;
create policy "manual_confirmations_select" on public.manual_confirmations for select to authenticated using (public.can_read_plan(plan_id));
create policy "manual_confirmations_write" on public.manual_confirmations for all to authenticated using (public.can_write_plan(plan_id)) with check (public.can_write_plan(plan_id));

drop policy if exists "history_select" on public.allocation_history;
create policy "history_select" on public.allocation_history for select to authenticated using (public.can_read_plan(plan_id));
drop policy if exists "history_insert" on public.allocation_history;
create policy "history_insert" on public.allocation_history for insert to authenticated with check (public.can_write_plan(plan_id));

drop policy if exists "snapshots_select" on public.plan_snapshots;
create policy "snapshots_select" on public.plan_snapshots for select to authenticated using (public.can_read_plan(plan_id));
drop policy if exists "snapshots_insert" on public.plan_snapshots;
create policy "snapshots_insert" on public.plan_snapshots for insert to authenticated with check (public.can_write_plan(plan_id));

drop policy if exists "upload_batches_select" on public.upload_batches;
create policy "upload_batches_select" on public.upload_batches for select to authenticated using (plan_id is null or public.can_read_plan(plan_id));
drop policy if exists "production_records_select" on public.production_quantity_records;
create policy "production_records_select" on public.production_quantity_records for select to authenticated using (public.can_read_plan(plan_id));

-- ---------------------------------------------------------------------------------------------------
-- save_plan_state: same as migration 003, but the permission check uses can_write_plan()
-- ---------------------------------------------------------------------------------------------------
drop function if exists public.save_plan_state(jsonb);
create or replace function public.save_plan_state(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan uuid;
  v_user uuid := auth.uid();
  v_role text;
  v_status text := coalesce(p->'plan'->>'status', 'draft');
  v_owner uuid;
  v_month date;
  v_version int;
  v_row_version int;
  v_expected int;
  v_req uuid := nullif(p->'plan'->>'client_request_id', '')::uuid;
  v_created boolean := false;
begin
  if v_user is null then
    raise exception 'Not signed in: your login session is missing or expired. Sign out and sign in again.';
  end if;
  select role into v_role from public.profiles where id = v_user;
  if v_role is null then
    raise exception 'Your account has no profile row. Run supabase/assign_known_roles.sql (or insert a row in public.profiles for this user).';
  end if;
  if v_role not in ('admin', 'boss', 'user') then
    raise exception 'Unknown role "%" in public.profiles.', v_role;
  end if;
  if v_status = 'confirmed' and v_role = 'boss' then
    raise exception 'Boss accounts cannot confirm a plan.';
  end if;
  if p ? 'uploads' and v_role = 'boss' and jsonb_array_length(p->'uploads') > 0 then
    raise exception 'Boss accounts cannot upload files.';
  end if;

  v_plan := nullif(p->'plan'->>'id', '')::uuid;

  -- ---- create (new month or new version) ----------------------------------------------------------
  if v_plan is null then
    if v_role not in ('admin', 'user') then
      raise exception 'Only admin and user accounts can create a plan (your role: %).', v_role;
    end if;
    v_month := (p->'plan'->>'plan_month')::date;
    if v_month is null then
      raise exception 'plan_month is required.';
    end if;
    v_month := date_trunc('month', v_month)::date;
    -- one save at a time per month: the next version number cannot be taken twice
    perform pg_advisory_xact_lock(hashtext('monthly_plans:' || v_month::text));
    -- same request sent twice (double click / retry) -> reuse the plan it already created
    if v_req is not null then
      select id into v_plan from public.monthly_plans where client_request_id = v_req;
    end if;
    if v_plan is null then
      select coalesce(max(version), 0) + 1 into v_version from public.monthly_plans where plan_month = v_month;
      insert into public.monthly_plans (plan_month, title, status, version, params, settings, machines, summary, created_by, updated_by,
                                        confirmed_by, confirmed_at, client_request_id, row_version)
      values (
        v_month, coalesce(p->'plan'->>'title', ''), v_status, v_version,
        coalesce(p->'plan'->'params', '{}'::jsonb), coalesce(p->'plan'->'settings', '{}'::jsonb), coalesce(p->'plan'->'machines', '[]'::jsonb),
        coalesce(p->'plan'->'summary', '{}'::jsonb), v_user, v_user,
        case when v_status = 'confirmed' then v_user else null end, case when v_status = 'confirmed' then now() else null end, v_req, 1
      ) returning id, row_version into v_plan, v_row_version;
      v_created := true;
    end if;
  end if;

  -- ---- update (also reached by an idempotent retry) -----------------------------------------------
  if not v_created then
    select created_by, row_version, version into v_owner, v_row_version, v_version from public.monthly_plans where id = v_plan for update;
    if not found then
      raise exception 'Plan % was not found.', v_plan;
    end if;
    if not public.can_write_plan(v_plan) then
      raise exception 'Your role (%) may not change this plan (the plan was created by another user and "users may edit all plans" is switched off in Settings).', v_role;
    end if;
    v_expected := nullif(p->'plan'->>'expected_row_version', '')::int;
    if v_expected is not null and v_expected <> v_row_version then
      raise exception 'CONFLICT: this plan was changed by someone else (or in another browser tab) after you opened it. Reload the plan, then repeat your change.';
    end if;
    update public.monthly_plans set
      title = coalesce(p->'plan'->>'title', title),
      status = v_status,
      params = coalesce(p->'plan'->'params', params),
      settings = coalesce(p->'plan'->'settings', settings),
      machines = coalesce(p->'plan'->'machines', machines),
      summary = coalesce(p->'plan'->'summary', summary),
      updated_by = v_user,
      updated_at = now(),
      row_version = row_version + 1,
      confirmed_by = case when v_status = 'confirmed' and confirmed_at is null then v_user else confirmed_by end,
      confirmed_at = case when v_status = 'confirmed' and confirmed_at is null then now() else confirmed_at end
    where id = v_plan
    returning row_version into v_row_version;
  end if;

  -- ---- orders: upsert by (plan, PO number); delete the ones that are no longer in the plan ---------
  if p ? 'orders' then
    delete from public.production_orders po
    where po.plan_id = v_plan
      and not exists (select 1 from jsonb_array_elements(p->'orders') o where o->>'po_number' = po.po_number);

    insert into public.production_orders (plan_id, line_no, po_number, material_code, description, greige_id, bar_gauge, gauge, order_qty, rate_16h,
                                          priority, due_date, locked_machine_no, sort_key_override, sched_start, sched_end, source, ko_number)
    select distinct on (o->>'po_number')
           v_plan, (o->>'line_no')::int, o->>'po_number', coalesce(o->>'material_code', ''), coalesce(o->>'description', ''),
           coalesce(o->>'greige_id', ''), coalesce(o->>'bar_gauge', ''), coalesce(o->>'gauge', ''), (o->>'order_qty')::numeric, (o->>'rate_16h')::numeric,
           (o->>'priority')::numeric, (o->>'due_date')::date, (o->>'locked_machine_no')::int, (o->>'sort_key_override')::numeric,
           (o->>'sched_start')::date, (o->>'sched_end')::date, coalesce(o->>'source', 'upload'), nullif(o->>'ko_number', '')
    from jsonb_array_elements(p->'orders') o
    order by o->>'po_number', (o->>'line_no')::int
    on conflict (plan_id, po_number) do update set
      line_no = excluded.line_no, material_code = excluded.material_code, description = excluded.description, greige_id = excluded.greige_id,
      bar_gauge = excluded.bar_gauge, gauge = excluded.gauge, order_qty = excluded.order_qty, rate_16h = excluded.rate_16h, priority = excluded.priority,
      due_date = excluded.due_date, locked_machine_no = excluded.locked_machine_no, sort_key_override = excluded.sort_key_override,
      sched_start = excluded.sched_start, sched_end = excluded.sched_end, source = excluded.source, ko_number = excluded.ko_number;
  end if;

  -- ---- allocation results are derived data: replaced as a whole inside the same transaction -------
  if p ? 'allocations' then
    delete from public.machine_allocations where plan_id = v_plan;
    insert into public.machine_allocations (plan_id, order_id, auto_machine_no, final_machine_no, is_manual, state, status, planned_qty, produced_qty,
                                            remaining_qty, run_hours, start_hours, end_hours, seq, planned_start, planned_end, schedule_status, priority,
                                            changeover, within_month, note)
    select v_plan, po.id, (a->>'auto_machine_no')::int, (a->>'final_machine_no')::int, coalesce((a->>'is_manual')::boolean, false),
           coalesce(a->>'state', 'UNALLOCATED'), coalesce(a->>'status', ''), coalesce((a->>'planned_qty')::numeric, 0), coalesce((a->>'produced_qty')::numeric, 0),
           coalesce((a->>'remaining_qty')::numeric, 0), (a->>'run_hours')::numeric, (a->>'start_hours')::numeric, (a->>'end_hours')::numeric,
           (a->>'seq')::int, (a->>'planned_start')::date, (a->>'planned_end')::date, coalesce(a->>'schedule_status', ''), (a->>'priority')::numeric,
           coalesce((a->>'changeover')::boolean, false), coalesce(a->>'within_month', ''), coalesce(a->>'note', '')
    from (select distinct on (a0->>'po_number') a0 as a from jsonb_array_elements(p->'allocations') a0 order by a0->>'po_number') x
    join public.production_orders po on po.plan_id = v_plan and po.po_number = (x.a->>'po_number');
  end if;

  if p ? 'confirmations' then
    delete from public.production_confirmations where plan_id = v_plan;
    insert into public.production_confirmations (plan_id, po_number, produced_qty, roll_count, first_prod_date, last_prod_date, machine_no, by_machine)
    select v_plan, c->>'po_number', coalesce((c->>'produced_qty')::numeric, 0), coalesce((c->>'roll_count')::int, 0),
           (c->>'first_prod_date')::date, (c->>'last_prod_date')::date, (c->>'machine_no')::int, coalesce(c->'by_machine', '{}'::jsonb)
    from jsonb_array_elements(p->'confirmations') c;
  end if;

  -- ---- upload history + production quantity ledger (append only; a retried save cannot insert them twice) ----
  if p ? 'upload_batches' then
    insert into public.upload_batches (id, plan_id, kind, mode, production_date, file_name, file_hash, rows_total, rows_applied, rows_skipped, summary, created_by)
    select (b->>'id')::uuid, v_plan, b->>'kind', nullif(b->>'mode', ''), (b->>'production_date')::date, coalesce(b->>'file_name', ''), coalesce(b->>'file_hash', ''),
           coalesce((b->>'rows_total')::int, 0), coalesce((b->>'rows_applied')::int, 0), coalesce((b->>'rows_skipped')::int, 0), coalesce(b->'summary', '{}'::jsonb), v_user
    from jsonb_array_elements(p->'upload_batches') b
    on conflict (id) do nothing;
  end if;

  if p ? 'production_records' then
    insert into public.production_quantity_records (id, plan_id, batch_id, po_number, mode, qty, produced_before, produced_after, flagged, production_date)
    select (r->>'id')::uuid, v_plan, (r->>'batch_id')::uuid, r->>'po_number', r->>'mode', (r->>'qty')::numeric, coalesce((r->>'produced_before')::numeric, 0),
           coalesce((r->>'produced_after')::numeric, 0), coalesce((r->>'flagged')::boolean, false), (r->>'production_date')::date
    from jsonb_array_elements(p->'production_records') r
    on conflict (id) do nothing;
  end if;

  if p ? 'manual_confirmations' then
    delete from public.manual_confirmations m
    where m.plan_id = v_plan
      and not exists (select 1 from jsonb_array_elements(p->'manual_confirmations') x where (x->>'id')::uuid = m.id);
    insert into public.manual_confirmations (id, plan_id, po_number, qty, prod_date, machine_no, note, created_by)
    select (x->>'id')::uuid, v_plan, x->>'po_number', (x->>'qty')::numeric, (x->>'prod_date')::date, (x->>'machine_no')::int, coalesce(x->>'note', ''), v_user
    from jsonb_array_elements(p->'manual_confirmations') x
    on conflict (id) do update set po_number = excluded.po_number, qty = excluded.qty, prod_date = excluded.prod_date,
                                   machine_no = excluded.machine_no, note = excluded.note
    where public.manual_confirmations.plan_id = v_plan;
  end if;

  if p ? 'uploads' then
    insert into public.production_uploads (plan_id, kind, file_name, row_count, payload, uploaded_by, client_id)
    select v_plan, u->>'kind', coalesce(u->>'file_name', ''), coalesce((u->>'row_count')::int, 0), u->'payload', v_user, nullif(u->>'client_id', '')::uuid
    from jsonb_array_elements(p->'uploads') u
    on conflict (client_id) where client_id is not null do nothing;
  end if;

  if p ? 'history' then
    insert into public.allocation_history (plan_id, po_number, action, from_machine_no, to_machine_no, detail, changed_by, changed_by_email, client_id)
    select v_plan, coalesce(h->>'po_number', ''), h->>'action', (h->>'from_machine_no')::int, (h->>'to_machine_no')::int, coalesce(h->>'detail', ''),
           v_user, (select email from public.profiles where id = v_user), nullif(h->>'client_id', '')::uuid
    from jsonb_array_elements(p->'history') h
    on conflict (client_id) where client_id is not null do nothing;
  end if;

  if p ? 'snapshot' then
    insert into public.plan_snapshots (plan_id, label, snapshot, saved_by)
    values (v_plan, coalesce(p->'snapshot'->>'label', ''), p->'snapshot'->'data', v_user);
  end if;

  return jsonb_build_object('id', v_plan, 'version', v_version, 'row_version', v_row_version, 'created', v_created);
end;
$$;

revoke all on function public.save_plan_state(jsonb) from public;
revoke all on function public.save_plan_state(jsonb) from anon;
grant execute on function public.save_plan_state(jsonb) to authenticated;

-- ---- Diagnostics (read-only) ---------------------------------------------------------------------
select email, role from public.profiles order by email;                       -- every account needs a role
select key, value from public.app_settings;                                    -- users_edit_all_plans = true
select plan_month, version, status, row_version, created_by from public.monthly_plans order by plan_month desc, version desc;
