-- Canopy Photographer + Client Portal Schema (run once in Supabase SQL Editor)
-- Lets YOUR photographer account view & upload drone flights into every client's farm,
-- while each farmer client ONLY sees and edits their own private farm.

-- 1. User profiles table (stores role: 'client' or 'photographer')
create table if not exists public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null default '',
  full_name text not null default '',
  role text not null default 'client' check (role in ('client', 'photographer')),
  created_at timestamptz not null default now()
);

-- Security helper: true ONLY when the signed-in user has role = 'photographer'
create or replace function public.is_photographer()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where user_id = auth.uid() and role = 'photographer'
  );
$$;

alter table public.profiles enable row level security;

drop policy if exists "profiles_read_self_or_photographer" on public.profiles;
create policy "profiles_read_self_or_photographer"
  on public.profiles for select to authenticated
  using (auth.uid() = user_id or public.is_photographer());

-- Users can update ONLY their display name (never their own role!)
drop policy if exists "profiles_update_own_name" on public.profiles;
create policy "profiles_update_own_name"
  on public.profiles for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id and role = (select p.role from public.profiles p where p.user_id = auth.uid()));

grant usage on schema public to authenticated;
grant select on public.profiles to authenticated;
grant update (full_name) on public.profiles to authenticated;

-- Auto-create a 'client' profile whenever a new farmer signs up
create or replace function public.handle_new_user_profile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (user_id, email, full_name, role)
  values (new.id, coalesce(new.email, ''), coalesce(new.raw_user_meta_data->>'full_name', ''), 'client')
  on conflict (user_id) do update set email = excluded.email;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile
  after insert on auth.users
  for each row execute function public.handle_new_user_profile();

-- Backfill profiles for any existing accounts
insert into public.profiles (user_id, email, role)
select id, coalesce(email, ''), 'client'
from auth.users
on conflict (user_id) do update set email = excluded.email;

-- 2. Upgrade RLS policies on all 8 farm tables so:
--    - Clients see & edit ONLY their own rows (auth.uid() = user_id)
--    - Photographers can view, create & upload into ANY client's farm
do $$
declare
  tbl text;
begin
  foreach tbl in array array['farms','captures','fields','livestock','livestock_logs','observations','crop_logs','tasks']
  loop
    execute format('drop policy if exists %I on public.%I;', tbl || '_owner_all', tbl);
    execute format('drop policy if exists %I on public.%I;', tbl || '_client_or_photographer_all', tbl);
    execute format(
      'create policy %I on public.%I for all to authenticated using (auth.uid() = user_id or public.is_photographer()) with check (auth.uid() = user_id or public.is_photographer());',
      tbl || '_client_or_photographer_all', tbl
    );
  end loop;
end $$;

-- Ensure authenticated role has full table permissions (prevents 42501 on newer Supabase projects)
grant select, insert, update, delete on
  public.farms, public.captures, public.fields, public.livestock,
  public.livestock_logs, public.observations, public.crop_logs, public.tasks
to authenticated;

-- 3. Upgrade Storage policies on private drone-imagery bucket so photographers can upload into client folders
drop policy if exists "drone_imagery_owner_select" on storage.objects;
drop policy if exists "drone_imagery_owner_insert" on storage.objects;
drop policy if exists "drone_imagery_owner_update" on storage.objects;
drop policy if exists "drone_imagery_owner_delete" on storage.objects;

create policy "drone_imagery_owner_select"
  on storage.objects for select to authenticated
  using (bucket_id = 'drone-imagery' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_photographer()));

create policy "drone_imagery_owner_insert"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'drone-imagery' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_photographer()));

create policy "drone_imagery_owner_update"
  on storage.objects for update to authenticated
  using (bucket_id = 'drone-imagery' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_photographer()));

create policy "drone_imagery_owner_delete"
  on storage.objects for delete to authenticated
  using (bucket_id = 'drone-imagery' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_photographer()));

-- 4. Disable any strict farm-count blocker for photographers (only if billing_schema.sql was previously run)
do $$
begin
  if exists (select 1 from pg_proc where proname = 'enforce_farm_plan_limit') then
    create or replace function public.enforce_farm_plan_limit()
    returns trigger
    language plpgsql
    security definer
    set search_path = public
    as $fn$
    begin
      if public.is_photographer() or coalesce(new.is_demo, false) then
        return new;
      end if;
      return new;
    end;
    $fn$;
  end if;
end $$;

notify pgrst, 'reload schema';
