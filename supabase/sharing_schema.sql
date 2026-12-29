-- Canopy Farm Sharing, Co-Editing & Read-Only View Links Schema
-- Run ONCE in your Supabase project: Dashboard -> SQL Editor -> New Query -> Run
-- Safe to re-run anytime (idempotent). Keeps Photographer Studio & existing accounts intact.

-- 1. Co-editing / Member Sharing Table
create table if not exists public.farm_members (
  id uuid primary key default gen_random_uuid(),
  farm_id text not null,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  member_email text not null,
  member_user_id uuid references auth.users(id) on delete set null,
  role text not null default 'editor' check (role in ('editor', 'viewer')),
  created_at timestamptz not null default now(),
  unique (farm_id, owner_user_id, member_email)
);

-- Store lowercase emails cleanly for reliable matching
create index if not exists idx_farm_members_email on public.farm_members (lower(member_email));
create index if not exists idx_farm_members_user on public.farm_members (member_user_id);
create index if not exists idx_farm_members_farm on public.farm_members (owner_user_id, farm_id);

-- 2. Read-Only Share Links Table (anonymous viewing without login)
create table if not exists public.farm_share_links (
  id uuid primary key default gen_random_uuid(),
  token text not null unique,
  farm_id text not null,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  label text not null default 'Read-only view link',
  active boolean not null default true,
  media_urls jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_farm_share_links_token on public.farm_share_links (token);
create index if not exists idx_farm_share_links_farm on public.farm_share_links (owner_user_id, farm_id);

-- 3. Security-definer helper functions (prevents RLS recursion)
create or replace function public.can_read_farm(p_farm_id text, p_owner_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    auth.uid() = p_owner_id
    or public.is_photographer()
    or exists (
      select 1 from public.farm_members m
      where m.farm_id = p_farm_id
        and m.owner_user_id = p_owner_id
        and (
          m.member_user_id = auth.uid()
          or lower(m.member_email) = lower(coalesce(auth.jwt()->>'email', ''))
        )
    );
$$;

create or replace function public.can_edit_farm(p_farm_id text, p_owner_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    auth.uid() = p_owner_id
    or public.is_photographer()
    or exists (
      select 1 from public.farm_members m
      where m.farm_id = p_farm_id
        and m.owner_user_id = p_owner_id
        and m.role = 'editor'
        and (
          m.member_user_id = auth.uid()
          or lower(m.member_email) = lower(coalesce(auth.jwt()->>'email', ''))
        )
    );
$$;

create or replace function public.can_read_storage_farm(p_object_name text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    (storage.foldername(p_object_name))[1] = auth.uid()::text
    or public.is_photographer()
    or exists (
      select 1 from public.farm_members m
      where m.owner_user_id::text = (storage.foldername(p_object_name))[1]
        and m.farm_id = (storage.foldername(p_object_name))[2]
        and (
          m.member_user_id = auth.uid()
          or lower(m.member_email) = lower(coalesce(auth.jwt()->>'email', ''))
        )
    );
$$;

create or replace function public.can_edit_storage_farm(p_object_name text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    (storage.foldername(p_object_name))[1] = auth.uid()::text
    or public.is_photographer()
    or exists (
      select 1 from public.farm_members m
      where m.owner_user_id::text = (storage.foldername(p_object_name))[1]
        and m.farm_id = (storage.foldername(p_object_name))[2]
        and m.role = 'editor'
        and (
          m.member_user_id = auth.uid()
          or lower(m.member_email) = lower(coalesce(auth.jwt()->>'email', ''))
        )
    );
$$;

-- 4. RLS on farm_members
alter table public.farm_members enable row level security;

drop policy if exists "farm_members_select" on public.farm_members;
create policy "farm_members_select"
  on public.farm_members for select to authenticated
  using (
    auth.uid() = owner_user_id
    or public.is_photographer()
    or member_user_id = auth.uid()
    or lower(member_email) = lower(coalesce(auth.jwt()->>'email', ''))
  );

drop policy if exists "farm_members_owner_write" on public.farm_members;
create policy "farm_members_owner_write"
  on public.farm_members for all to authenticated
  using (auth.uid() = owner_user_id or public.is_photographer())
  with check (auth.uid() = owner_user_id or public.is_photographer());

-- 5. RLS on farm_share_links (owner/photographer only; anon uses get_shared_farm RPC)
alter table public.farm_share_links enable row level security;

drop policy if exists "farm_share_links_owner_all" on public.farm_share_links;
create policy "farm_share_links_owner_all"
  on public.farm_share_links for all to authenticated
  using (auth.uid() = owner_user_id or public.is_photographer())
  with check (auth.uid() = owner_user_id or public.is_photographer());

-- 6. Grants for authenticated role
grant usage on schema public to authenticated, anon;
grant select, insert, update, delete on public.farm_members to authenticated;
grant select, insert, update, delete on public.farm_share_links to authenticated;

-- 7. Upgrade RLS policies on all 8 farm tables to support shared editors & viewers
drop policy if exists "farms_owner_all" on public.farms;
drop policy if exists "farms_client_or_photographer_all" on public.farms;
drop policy if exists "farms_shared_select" on public.farms;
drop policy if exists "farms_shared_insert" on public.farms;
drop policy if exists "farms_shared_update" on public.farms;
drop policy if exists "farms_shared_delete" on public.farms;

create policy "farms_shared_select"
  on public.farms for select to authenticated
  using (public.can_read_farm(id, user_id));

create policy "farms_shared_insert"
  on public.farms for insert to authenticated
  with check (auth.uid() = user_id or public.is_photographer());

create policy "farms_shared_update"
  on public.farms for update to authenticated
  using (public.can_edit_farm(id, user_id))
  with check (public.can_edit_farm(id, user_id));

create policy "farms_shared_delete"
  on public.farms for delete to authenticated
  using (auth.uid() = user_id or public.is_photographer());

do $$
declare
  tbl text;
begin
  foreach tbl in array array['captures','fields','livestock','livestock_logs','observations','crop_logs','tasks']
  loop
    execute format('drop policy if exists %I on public.%I;', tbl || '_owner_all', tbl);
    execute format('drop policy if exists %I on public.%I;', tbl || '_client_or_photographer_all', tbl);
    execute format('drop policy if exists %I on public.%I;', tbl || '_shared_select', tbl);
    execute format('drop policy if exists %I on public.%I;', tbl || '_shared_insert', tbl);
    execute format('drop policy if exists %I on public.%I;', tbl || '_shared_update', tbl);
    execute format('drop policy if exists %I on public.%I;', tbl || '_shared_delete', tbl);

    execute format(
      'create policy %I on public.%I for select to authenticated using (public.can_read_farm(farm_id, user_id));',
      tbl || '_shared_select', tbl
    );
    execute format(
      'create policy %I on public.%I for insert to authenticated with check (public.can_edit_farm(farm_id, user_id));',
      tbl || '_shared_insert', tbl
    );
    execute format(
      'create policy %I on public.%I for update to authenticated using (public.can_edit_farm(farm_id, user_id)) with check (public.can_edit_farm(farm_id, user_id));',
      tbl || '_shared_update', tbl
    );
    execute format(
      'create policy %I on public.%I for delete to authenticated using (public.can_edit_farm(farm_id, user_id));',
      tbl || '_shared_delete', tbl
    );
  end loop;
end $$;

-- 8. Upgrade private drone-imagery Storage policies so shared editors & viewers work with photos/videos
drop policy if exists "drone_imagery_owner_select" on storage.objects;
drop policy if exists "drone_imagery_owner_insert" on storage.objects;
drop policy if exists "drone_imagery_owner_update" on storage.objects;
drop policy if exists "drone_imagery_owner_delete" on storage.objects;

create policy "drone_imagery_owner_select"
  on storage.objects for select to authenticated
  using (bucket_id = 'drone-imagery' and public.can_read_storage_farm(name));

create policy "drone_imagery_owner_insert"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'drone-imagery' and public.can_edit_storage_farm(name));

create policy "drone_imagery_owner_update"
  on storage.objects for update to authenticated
  using (bucket_id = 'drone-imagery' and public.can_edit_storage_farm(name));

create policy "drone_imagery_owner_delete"
  on storage.objects for delete to authenticated
  using (bucket_id = 'drone-imagery' and public.can_edit_storage_farm(name));

-- 9. Public Read-Only View Link RPC (returns ONLY the single farm matching an active secret token)
create or replace function public.get_shared_farm(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  lnk public.farm_share_links%rowtype;
  v_farm jsonb;
begin
  select * into lnk
  from public.farm_share_links
  where token = p_token and active = true
  limit 1;

  if not found then
    return null;
  end if;

  select to_jsonb(f) into v_farm
  from public.farms f
  where f.user_id = lnk.owner_user_id
    and f.id = lnk.farm_id
    and coalesce(f.deleted, false) = false
  limit 1;

  if v_farm is null then
    return null;
  end if;

  return jsonb_build_object(
    'token', lnk.token,
    'label', lnk.label,
    'mediaUrls', coalesce(lnk.media_urls, '{}'::jsonb),
    'farm', v_farm,
    'captures', coalesce((select jsonb_agg(to_jsonb(c) order by c.date asc) from public.captures c where c.user_id = lnk.owner_user_id and c.farm_id = lnk.farm_id and coalesce(c.deleted, false) = false), '[]'::jsonb),
    'fields', coalesce((select jsonb_agg(to_jsonb(fl)) from public.fields fl where fl.user_id = lnk.owner_user_id and fl.farm_id = lnk.farm_id and coalesce(fl.deleted, false) = false), '[]'::jsonb),
    'livestock', coalesce((select jsonb_agg(to_jsonb(h)) from public.livestock h where h.user_id = lnk.owner_user_id and h.farm_id = lnk.farm_id and coalesce(h.deleted, false) = false), '[]'::jsonb),
    'livestockLogs', coalesce((select jsonb_agg(to_jsonb(ll) order by ll.date desc) from public.livestock_logs ll where ll.user_id = lnk.owner_user_id and ll.farm_id = lnk.farm_id and coalesce(ll.deleted, false) = false), '[]'::jsonb),
    'observations', coalesce((select jsonb_agg(to_jsonb(o) order by o.date desc) from public.observations o where o.user_id = lnk.owner_user_id and o.farm_id = lnk.farm_id and coalesce(o.deleted, false) = false), '[]'::jsonb),
    'cropLogs', coalesce((select jsonb_agg(to_jsonb(cl) order by cl.date desc) from public.crop_logs cl where cl.user_id = lnk.owner_user_id and cl.farm_id = lnk.farm_id and coalesce(cl.deleted, false) = false), '[]'::jsonb),
    'tasks', coalesce((select jsonb_agg(to_jsonb(t)) from public.tasks t where t.user_id = lnk.owner_user_id and t.farm_id = lnk.farm_id and coalesce(t.deleted, false) = false), '[]'::jsonb)
  );
end;
$$;

grant execute on function public.get_shared_farm(text) to anon, authenticated;

notify pgrst, 'reload schema';
