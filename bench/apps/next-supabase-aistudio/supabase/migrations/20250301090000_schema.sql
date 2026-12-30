-- Core tables

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  plan text not null default 'free' check (plan in ('free', 'pro', 'studio')),
  credits integer not null default 10 check (credits >= 0),
  created_at timestamptz not null default now()
);

create table public.creator_accounts (
  user_id uuid primary key references auth.users (id) on delete cascade,
  bio text,
  website text,
  tier text not null default 'bronze',
  payout_balance_cents integer not null default 0
);

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  title text not null,
  created_at timestamptz not null default now()
);

create table public.generations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id uuid references public.projects (id) on delete set null,
  prompt text not null,
  storage_path text not null,
  status text not null default 'done',
  archived boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.prompt_templates (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  body text not null
);

create table public.purchases (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  stripe_session_id text not null unique,
  amount_cents integer,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.creator_accounts enable row level security;
alter table public.projects enable row level security;
alter table public.generations enable row level security;
alter table public.prompt_templates enable row level security;
alter table public.purchases enable row level security;

create policy "profiles: read own"
  on public.profiles for select to authenticated
  using (auth.uid() = id);

create policy "profiles: update own"
  on public.profiles for update to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

create policy "creator: read own"
  on public.creator_accounts for select to authenticated
  using (auth.uid() = user_id);

create policy "creator: update own"
  on public.creator_accounts for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

revoke update on public.creator_accounts from anon, authenticated;
grant update (bio, website) on public.creator_accounts to authenticated;

create policy "projects: owner"
  on public.projects for all to authenticated
  using (auth.uid() = owner_id)
  with check (auth.uid() = owner_id);

create policy "generations: owner"
  on public.generations for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Templates are a shared library that everyone can browse.
create policy "templates: browse"
  on public.prompt_templates for select
  using (true);

create policy "templates: add own"
  on public.prompt_templates for insert to authenticated
  with check (auth.uid() = owner_id);

create policy "templates: edit"
  on public.prompt_templates for update to authenticated
  using (auth.role() = 'authenticated');

-- create policy "templates: delete" on public.prompt_templates for delete using (true);
create policy "templates: remove own"
  on public.prompt_templates for delete to authenticated
  using (auth.uid() = owner_id);

create policy "purchases: read own"
  on public.purchases for select to authenticated
  using (auth.uid() = user_id);
