-- ============================================================================
-- Migration 007: Admin User Management, Per-User Checkbox Permissions & RLS
-- Safe to run multiple times (IF NOT EXISTS / CREATE OR REPLACE).
-- Run this once in Supabase Dashboard -> SQL Editor.
-- ============================================================================

create extension if not exists pgcrypto with schema extensions;

-- 1) Add per-user permissions JSONB column to profiles
alter table public.profiles
  add column if not exists permissions jsonb not null default '{}'::jsonb;

-- 2) Ensure current_app_role() exists (matches migration 004)
create or replace function public.current_app_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select role from public.profiles where id = auth.uid();
$$;

-- 3) Helper: check if current signed-in user has FULL access to a module
create or replace function public.can_edit_module(p_module text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles
    where id = auth.uid()
      and (
        role = 'admin'
        or (permissions ->> p_module) = 'full'
        or (
          (permissions is null or permissions = '{}'::jsonb)
          and role = 'boss'
          and p_module = 'stock_reconciliation'
        )
      )
  );
$$;

-- 4) Admin-only: create a new Supabase Auth user + identity + profile + permissions
create or replace function public.admin_create_user(
  p_email text,
  p_password text,
  p_full_name text default '',
  p_role text default 'user',
  p_permissions jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, extensions
as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_name  text := trim(coalesce(p_full_name, ''));
  v_role  text := lower(trim(coalesce(p_role, 'user')));
  v_perms jsonb := coalesce(p_permissions, '{}'::jsonb);
  v_uid   uuid := gen_random_uuid();
begin
  if public.current_app_role() is distinct from 'admin' then
    raise exception 'Only administrators can add users.';
  end if;

  if v_email = '' or position('@' in v_email) = 0 then
    raise exception 'Please enter a valid email address.';
  end if;

  if coalesce(length(p_password), 0) < 6 then
    raise exception 'Password must be at least 6 characters.';
  end if;

  if v_role not in ('admin', 'boss', 'user') then
    raise exception 'Role must be admin, boss, or user.';
  end if;

  if exists (select 1 from auth.users where lower(email) = v_email) then
    raise exception 'A user with email % already exists.', v_email;
  end if;

  if v_name = '' then
    v_name := split_part(v_email, '@', 1);
  end if;

  insert into auth.users (
    instance_id,
    id,
    aud,
    role,
    email,
    encrypted_password,
    email_confirmed_at,
    confirmation_token,
    recovery_token,
    email_change_token_new,
    email_change,
    raw_app_meta_data,
    raw_user_meta_data,
    is_super_admin,
    created_at,
    updated_at
  ) values (
    '00000000-0000-0000-0000-000000000000',
    v_uid,
    'authenticated',
    'authenticated',
    v_email,
    extensions.crypt(p_password, extensions.gen_salt('bf')),
    now(),
    '',
    '',
    '',
    '',
    '{"provider":"email","providers":["email"]}'::jsonb,
    jsonb_build_object('full_name', v_name, 'role', v_role),
    false,
    now(),
    now()
  );

  insert into auth.identities (
    id,
    user_id,
    provider_id,
    identity_data,
    provider,
    last_sign_in_at,
    created_at,
    updated_at
  ) values (
    gen_random_uuid(),
    v_uid,
    v_uid::text,
    jsonb_build_object('sub', v_uid::text, 'email', v_email, 'email_verified', true),
    'email',
    now(),
    now(),
    now()
  );

  insert into public.profiles (id, email, full_name, role, permissions)
  values (v_uid, v_email, v_name, v_role, v_perms)
  on conflict (id) do update
    set email = excluded.email,
        full_name = excluded.full_name,
        role = excluded.role,
        permissions = excluded.permissions;

  return jsonb_build_object(
    'id', v_uid,
    'email', v_email,
    'full_name', v_name,
    'role', v_role,
    'permissions', v_perms
  );
end;
$$;

-- 5) Admin-only: update a user's role & per-page permissions
create or replace function public.admin_update_user_permissions(
  p_user_id uuid,
  p_role text,
  p_permissions jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text := lower(trim(coalesce(p_role, 'user')));
begin
  if public.current_app_role() is distinct from 'admin' then
    raise exception 'Only administrators can update user permissions.';
  end if;

  if v_role not in ('admin', 'boss', 'user') then
    raise exception 'Role must be admin, boss, or user.';
  end if;

  update public.profiles
     set role = v_role,
         permissions = coalesce(p_permissions, '{}'::jsonb)
   where id = p_user_id;

  if not found then
    raise exception 'Profile not found.';
  end if;
end;
$$;

-- 6) Admin-only: reset a user's password
create or replace function public.admin_update_user_password(
  p_user_id uuid,
  p_new_password text
)
returns void
language plpgsql
security definer
set search_path = public, auth, extensions
as $$
begin
  if public.current_app_role() is distinct from 'admin' then
    raise exception 'Only administrators can reset user passwords.';
  end if;

  if p_user_id is null then
    raise exception 'User ID is required.';
  end if;

  if coalesce(length(p_new_password), 0) < 6 then
    raise exception 'New password must be at least 6 characters.';
  end if;

  update auth.users
     set encrypted_password = extensions.crypt(p_new_password, extensions.gen_salt('bf')),
         updated_at = now()
   where id = p_user_id;

  if not found then
    raise exception 'User account not found.';
  end if;
end;
$$;

-- 7) Admin-only: delete a user (auth + profile)
create or replace function public.admin_delete_user(
  p_user_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  if public.current_app_role() is distinct from 'admin' then
    raise exception 'Only administrators can delete users.';
  end if;

  if p_user_id is null then
    raise exception 'User ID is required.';
  end if;

  if p_user_id = auth.uid() then
    raise exception 'You cannot delete your own administrator account.';
  end if;

  delete from public.profiles where id = p_user_id;
  delete from auth.users where id = p_user_id;
end;
$$;

revoke all on function public.admin_create_user(text, text, text, text, jsonb) from public;
revoke all on function public.admin_update_user_permissions(uuid, text, jsonb) from public;
revoke all on function public.admin_update_user_password(uuid, text) from public;
revoke all on function public.admin_delete_user(uuid) from public;

grant execute on function public.admin_create_user(text, text, text, text, jsonb) to authenticated;
grant execute on function public.admin_update_user_permissions(uuid, text, jsonb) to authenticated;
grant execute on function public.admin_update_user_password(uuid, text) to authenticated;
grant execute on function public.admin_delete_user(uuid) to authenticated;

-- 8) Enforce READ-ONLY / FULL access on Yarn Stock Reconciliation tables via permissions
do $$
declare
  t text;
begin
  foreach t in array array[
    'yarn_stock_uploads',
    'yarn_apm_stock',
    'yarn_sap_stock',
    'yarn_ref_stock',
    'yarn_manual_lot_map',
    'yarn_stock_snapshots'
  ] loop
    if exists (
      select 1 from information_schema.tables
      where table_schema = 'public' and table_name = t
    ) then
      execute format('drop policy if exists %I_select_auth on public.%I', t, t);
      execute format('create policy %I_select_auth on public.%I for select to authenticated using (true)', t, t);
      execute format('drop policy if exists %I_write_auth on public.%I', t, t);
      execute format(
        'create policy %I_write_auth on public.%I for all to authenticated using (public.can_edit_module(''stock_reconciliation'')) with check (public.can_edit_module(''stock_reconciliation''))',
        t, t
      );
    end if;
  end loop;
end $$;
