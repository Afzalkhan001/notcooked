create extension if not exists btree_gist;

create table customers (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  name text not null,
  password_hash text not null,
  is_staff boolean not null default false,
  is_member_until timestamptz,
  wallet_minutes integer not null default 0,
  token_version integer not null default 1
);

create table one_time_tokens (
  token_hash text primary key,
  customer_id uuid not null references customers on delete cascade,
  purpose text not null,
  expires_at timestamptz not null
);

create table rooms (
  id uuid primary key default gen_random_uuid(),
  venue_id uuid not null,
  name text not null,
  seats integer not null,
  hourly_kobo integer not null
);

create table bookings (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references rooms,
  customer_id uuid not null references customers,
  starts_at timestamptz not null,
  ends_at timestamptz not null check (ends_at > starts_at),
  note text not null default '',
  status text not null default 'held' check (status in ('held', 'confirmed', 'cancelled')),
  exclude using gist (room_id with =, tstzrange(starts_at, ends_at) with &&) where (status <> 'cancelled')
);

create table payments (
  reference text primary key,
  customer_id uuid not null references customers,
  booking_id uuid references bookings,
  kind text not null check (kind in ('booking', 'wallet', 'membership')),
  amount_kobo integer not null,
  minutes integer not null default 0,
  created_at timestamptz not null default now()
);

create table processed_events (
  id text primary key,
  created_at timestamptz not null default now()
);
