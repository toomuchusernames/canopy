-- Canopy Production Database Schema for Supabase (PostgreSQL + RLS + Private Drone Imagery Bucket)
-- Run this once in your Supabase project: Dashboard -> SQL Editor -> New Query -> Run

-- 1. Farms
create table if not exists public.farms (
  id text not null,
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  name text not null,
  location text default '',
  coords text default '',
  center_lat double precision,
  center_lon double precision,
  zoom integer default 16,
  map_type text default 'satellite', -- 'satellite' | 'image'
  total_acres double precision default 0,
  width_meters double precision default 1420,
  height_meters double precision default 799,
  image_width integer default 1344,
  image_height integer default 756,
  notes text default '',
  is_demo boolean default false,
  deleted boolean default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

-- 2. Aerial / Drone Captures
create table if not exists public.captures (
  id text not null,
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  farm_id text not null,
  date text not null,
  label text default 'Drone Survey',
  short_date text default '',
  source text default 'Drone Photo',
  altitude_ft double precision,
  gsd_cm double precision,
  rainfall_in double precision,
  temp_f double precision,
  storage_path text, -- path in private drone-imagery bucket
  lat double precision,
  lon double precision,
  bounds jsonb, -- optional [[south,west],[north,east]] for satellite imageOverlay
  offset_x double precision default 0,
  offset_y double precision default 0,
  scale double precision default 1,
  rotation double precision default 0,
  notes text default '',
  deleted boolean default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

-- 3. Fields & Paddocks
create table if not exists public.fields (
  id text not null,
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  farm_id text not null,
  name text not null,
  kind text default 'crop', -- 'crop' | 'pasture' | 'water'
  crop text default '',
  variety text default '',
  stage text default '',
  status text default 'healthy',
  color text default '#4F9E65',
  soil text default '',
  irrigation text default '',
  planted_date text default '',
  expected_yield text default '',
  notes text default '',
  points jsonb default '[]'::jsonb, -- normalized [[x,y],...] for image mode
  geo_points jsonb default '[]'::jsonb, -- real WGS84 [[lat,lon],...] for satellite GPS mode
  deleted boolean default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

-- 4. Livestock Herds / Flocks
create table if not exists public.livestock (
  id text not null,
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  farm_id text not null,
  name text not null,
  species text default 'Beef Cattle',
  breed text default '',
  head_count integer default 1,
  paddock_id text,
  status text default 'healthy',
  avg_weight_lb double precision,
  last_moved text default '',
  next_move text default '',
  water_status text default '',
  x double precision,
  y double precision,
  lat double precision,
  lon double precision,
  notes text default '',
  deleted boolean default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

-- 5. Livestock Grazing & Health Logs
create table if not exists public.livestock_logs (
  id text not null,
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  farm_id text not null,
  herd_id text not null,
  date text not null,
  type text default 'Health Check',
  summary text not null,
  detail text default '',
  deleted boolean default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

-- 6. Field Observations / Scouting Pins
create table if not exists public.observations (
  id text not null,
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  farm_id text not null,
  capture_id text,
  field_id text,
  title text not null,
  category text default 'Scouting',
  severity text default 'watch',
  status text default 'open',
  date text not null,
  x double precision,
  y double precision,
  lat double precision,
  lon double precision,
  notes text default '',
  deleted boolean default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

-- 7. Crop Activity Logs
create table if not exists public.crop_logs (
  id text not null,
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  farm_id text not null,
  field_id text,
  date text not null,
  activity text not null,
  input text default '',
  qty text default '',
  notes text default '',
  deleted boolean default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

-- 8. Farm Tasks
create table if not exists public.tasks (
  id text not null,
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  farm_id text not null,
  field_id text,
  title text not null,
  category text default 'General',
  due text default '',
  priority text default 'medium',
  done boolean default false,
  notes text default '',
  deleted boolean default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

-- Enable Row-Level Security on every table (each account only accesses its own farm data)
do $$
declare
  tbl text;
begin
  foreach tbl in array array['farms','captures','fields','livestock','livestock_logs','observations','crop_logs','tasks']
  loop
    execute format('alter table public.%I enable row level security;', tbl);
    execute format('drop policy if exists %I on public.%I;', tbl || '_owner_all', tbl);
    execute format(
      'create policy %I on public.%I for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);',
      tbl || '_owner_all', tbl
    );
  end loop;
end $$;

-- Helpful indexes for fast sync queries
create index if not exists idx_captures_farm on public.captures (user_id, farm_id, date);
create index if not exists idx_fields_farm on public.fields (user_id, farm_id);
create index if not exists idx_obs_farm on public.observations (user_id, farm_id);
create index if not exists idx_tasks_farm on public.tasks (user_id, farm_id);

-- Private Storage bucket for drone photography (files stored at {user_id}/{farm_id}/{capture_id}.jpg)
insert into storage.buckets (id, name, public)
values ('drone-imagery', 'drone-imagery', false)
on conflict (id) do nothing;

drop policy if exists "drone_imagery_owner_select" on storage.objects;
create policy "drone_imagery_owner_select"
  on storage.objects for select to authenticated
  using (bucket_id = 'drone-imagery' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "drone_imagery_owner_insert" on storage.objects;
create policy "drone_imagery_owner_insert"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'drone-imagery' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "drone_imagery_owner_update" on storage.objects;
create policy "drone_imagery_owner_update"
  on storage.objects for update to authenticated
  using (bucket_id = 'drone-imagery' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "drone_imagery_owner_delete" on storage.objects;
create policy "drone_imagery_owner_delete"
  on storage.objects for delete to authenticated
  using (bucket_id = 'drone-imagery' and (storage.foldername(name))[1] = auth.uid()::text);

-- Explicit table permissions required on newer Supabase projects (prevents error 42501)
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.farms, public.captures, public.fields, public.livestock, public.livestock_logs, public.observations, public.crop_logs, public.tasks to authenticated;

-- Immediately refresh Supabase API schema cache so Canopy can sync right away
notify pgrst, 'reload schema';
