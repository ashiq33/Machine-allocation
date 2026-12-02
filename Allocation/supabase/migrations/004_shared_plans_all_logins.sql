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
