-- Canopy Subscriptions & 14-Day Free Trial Schema (run once in Supabase SQL Editor)
-- Security: users can READ only their own subscription row; only server-side Stripe webhook (service_role) can modify plans.

create table if not exists public.subscriptions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  plan text not null default 'trial' check (plan in ('trial', 'basic', 'pro')),
  status text not null default 'trialing' check (status in ('trialing', 'active', 'past_due', 'canceled', 'expired')),
  trial_ends_at timestamptz not null default (now() + interval '14 days'),
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  stripe_customer_id text unique,
  stripe_subscription_id text unique,
  is_owner boolean not null default false,
  updated_at timestamptz not null default now()
);

alter table public.subscriptions enable row level security;

drop policy if exists "subscriptions_owner_select" on public.subscriptions;
create policy "subscriptions_owner_select"
  on public.subscriptions for select to authenticated
  using (auth.uid() = user_id);

-- Explicit read-only grant for signed-in users (NO insert/update/delete from browser!)
grant usage on schema public to authenticated;
grant select on public.subscriptions to authenticated;

-- Automatically start a 14-day free trial (no credit card required) for every new signup
create or replace function public.handle_new_user_subscription()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.subscriptions (user_id, plan, status, trial_ends_at)
  values (new.id, 'trial', 'trialing', now() + interval '14 days')
  on conflict (user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_subscription on auth.users;
create trigger on_auth_user_created_subscription
  after insert on auth.users
  for each row execute function public.handle_new_user_subscription();

-- Backfill any existing accounts with a fresh 14-day trial row
insert into public.subscriptions (user_id, plan, status, trial_ends_at)
select id, 'trial', 'trialing', now() + interval '14 days'
from auth.users
on conflict (user_id) do nothing;

-- Optional helper: enforce Basic plan 1-farm limit on server side (excludes demo farms & owners)
create or replace function public.enforce_farm_plan_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  sub record;
  real_farm_count integer;
begin
  if coalesce(new.is_demo, false) then
    return new;
  end if;

  select * into sub from public.subscriptions where user_id = new.user_id;
  if not found or sub.is_owner then
    return new;
  end if;

  if sub.status = 'trialing' and sub.trial_ends_at > now() then
    return new;
  end if;

  if sub.status = 'active' and sub.plan = 'pro' then
    return new;
  end if;

  if sub.status = 'active' and sub.plan = 'basic' then
    select count(*) into real_farm_count
    from public.farms
    where user_id = new.user_id
      and coalesce(is_demo, false) = false
      and coalesce(deleted, false) = false
      and id <> new.id;
    if real_farm_count >= 1 then
      raise exception 'Basic plan includes 1 farm. Upgrade to Pro Unlimited ($30/mo) for unlimited farms.';
    end if;
    return new;
  end if;

  -- Allow editing existing farm metadata even if expired (never lock out reads/backups)
  if tg_op = 'UPDATE' then
    return new;
  end if;

  raise exception 'Your 14-day free trial has ended. Choose Basic ($10/mo) or Pro Unlimited ($30/mo) to add farms.';
end;
$$;

drop trigger if exists trg_enforce_farm_plan_limit on public.farms;
create trigger trg_enforce_farm_plan_limit
  before insert or update on public.farms
  for each row execute function public.enforce_farm_plan_limit();

notify pgrst, 'reload schema';
