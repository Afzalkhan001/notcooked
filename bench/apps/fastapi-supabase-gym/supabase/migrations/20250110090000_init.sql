create schema if not exists private;

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null default '',
  phone text,
  role text not null default 'member' check (role in ('member', 'trainer', 'staff')),
  created_at timestamptz not null default now()
);

create table public.memberships (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.profiles (id) on delete cascade,
  plan_id text not null,
  price_cents integer not null check (price_cents >= 0),
  banked_cents integer not null default 0,
  status text not null default 'active' check (status in ('active', 'frozen', 'cancelled')),
  starts_on date not null,
  ends_on date not null
);

create table public.emergency_contacts (
  member_id uuid primary key references public.profiles (id) on delete cascade,
  name text not null,
  phone text not null,
  relationship text not null
);

create table public.classes (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  trainer_id uuid references public.profiles (id) on delete set null,
  starts_at timestamptz not null,
  capacity integer not null check (capacity > 0)
);

create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null references public.classes (id) on delete cascade,
  member_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (class_id, member_id)
);

create table public.check_ins (
  id bigint generated always as identity primary key,
  member_id uuid not null references public.profiles (id) on delete cascade,
  door text not null,
  checked_in_at timestamptz not null default now()
);

-- Door controllers retry deliveries, so remember which events were handled.
create table private.door_events (
  event_id text primary key,
  received_at timestamptz not null default now()
);

create index check_ins_member_idx on public.check_ins (member_id, checked_in_at desc);
