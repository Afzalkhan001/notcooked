create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  name text not null,
  password_hash text not null,
  session_version integer not null default 1,
  created_at timestamptz not null default now()
);

create table password_resets (
  token_hash text primary key,
  user_id uuid not null references users on delete cascade,
  expires_at timestamptz not null
);

create table teams (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references users,
  name text not null,
  plan text not null default 'free',
  storage_gb integer not null default 5
);

create table rooms (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references teams on delete cascade,
  name text not null,
  created_at timestamptz not null default now()
);

create table room_members (
  room_id uuid not null references rooms on delete cascade,
  user_id uuid not null references users on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (room_id, user_id)
);

create table messages (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references rooms on delete cascade,
  author_id uuid not null references users,
  body text not null,
  created_at timestamptz not null default now()
);
create index messages_room_created on messages (room_id, created_at desc);

create table reports (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references messages on delete cascade,
  reporter_id uuid not null references users,
  reason text not null,
  created_at timestamptz not null default now(),
  unique (message_id, reporter_id)
);

create table orders (
  id text primary key,
  team_id uuid not null references teams on delete cascade,
  kind text not null check (kind in ('pro', 'storage')),
  quantity integer not null default 1,
  status text not null default 'created',
  created_at timestamptz not null default now()
);

create table refunds (
  id text primary key,
  order_id text not null references orders,
  created_at timestamptz not null default now()
);
