create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  email text not null unique,
  handle text not null unique,
  full_name text not null default '',
  plan text not null default 'free',
  plan_ends_at timestamptz,
  subscription_id text,
  credits integer not null default 5 check (credits >= 0),
  wants_digest boolean not null default true
);

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles on delete cascade,
  name text not null,
  seats integer not null default 3
);

create table public.workspace_members (
  workspace_id uuid not null references public.workspaces on delete cascade,
  user_id uuid not null references public.profiles on delete cascade,
  primary key (workspace_id, user_id)
);

create table public.invites (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces on delete cascade,
  email text not null,
  token_hash text not null unique,
  expires_at timestamptz not null,
  accepted_at timestamptz
);

create table public.briefs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles on delete cascade,
  title text not null,
  body text not null default '',
  visibility text not null default 'private' check (visibility in ('private', 'public')),
  rush boolean not null default false,
  deleted_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.brief_shares (
  brief_id uuid not null references public.briefs on delete cascade,
  user_id uuid not null references public.profiles on delete cascade,
  primary key (brief_id, user_id)
);

create table public.templates (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  summary text not null
);

create table public.credit_ledger (
  ref text primary key,
  user_id uuid not null references public.profiles on delete cascade,
  amount integer not null,
  created_at timestamptz not null default now()
);

create table public.rate_limits (
  key text primary key,
  hits integer not null,
  resets_at timestamptz not null
);

alter table public.profiles enable row level security;
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.invites enable row level security;
alter table public.briefs enable row level security;
alter table public.brief_shares enable row level security;
alter table public.templates enable row level security;
alter table public.credit_ledger enable row level security;
alter table public.rate_limits enable row level security;

create policy "read own profile" on public.profiles for select to authenticated using (id = (select auth.uid()));
create policy "read own workspaces" on public.workspaces for select to authenticated using (owner_id = (select auth.uid()));
create policy "read own memberships" on public.workspace_members for select to authenticated using (user_id = (select auth.uid()));
create policy "read own briefs" on public.briefs for select to authenticated using (owner_id = (select auth.uid()));
create policy "read own shares" on public.brief_shares for select to authenticated using (user_id = (select auth.uid()));
create policy "read templates" on public.templates for select to authenticated using (true);

create function public.add_credits(p_user uuid, p_amount integer) returns void
language sql security definer set search_path = '' as $$
  update public.profiles set credits = credits + p_amount where id = p_user;
$$;

create function public.add_credits_for(p_ref text, p_user uuid, p_amount integer) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.credit_ledger (ref, user_id, amount) values (p_ref, p_user, p_amount)
  on conflict (ref) do nothing;
  if found then
    update public.profiles set credits = credits + p_amount where id = p_user;
  end if;
end $$;

create function public.spend_credit(p_user uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  update public.profiles set credits = credits - 1 where id = p_user and credits > 0;
  return found;
end $$;

create function public.add_seats(p_workspace uuid, p_count integer) returns void
language sql security definer set search_path = '' as $$
  update public.workspaces set seats = seats + p_count where id = p_workspace;
$$;

create function public.take_hit(p_key text, p_max integer, p_seconds integer) returns boolean
language plpgsql security definer set search_path = '' as $$
declare current_hits integer;
begin
  insert into public.rate_limits as r (key, hits, resets_at)
  values (p_key, 1, now() + make_interval(secs => p_seconds))
  on conflict (key) do update set
    hits = case when r.resets_at < now() then 1 else r.hits + 1 end,
    resets_at = case when r.resets_at < now() then excluded.resets_at else r.resets_at end
  returning hits into current_hits;
  return current_hits <= p_max;
end $$;

revoke execute on function public.add_credits(uuid, integer) from public, anon, authenticated;
revoke execute on function public.add_credits_for(text, uuid, integer) from public, anon, authenticated;
revoke execute on function public.spend_credit(uuid) from public, anon, authenticated;
revoke execute on function public.add_seats(uuid, integer) from public, anon, authenticated;
revoke execute on function public.take_hit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.add_credits(uuid, integer) to service_role;
grant execute on function public.add_credits_for(text, uuid, integer) to service_role;
grant execute on function public.spend_credit(uuid) to service_role;
grant execute on function public.add_seats(uuid, integer) to service_role;
grant execute on function public.take_hit(text, integer, integer) to service_role;
