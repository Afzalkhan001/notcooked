create table users (
  id serial primary key,
  email text not null unique,
  password_hash text not null,
  full_name text,
  role text not null default 'candidate' check (role in ('candidate', 'employer', 'admin')),
  verify_token_hash text,
  email_verified_at timestamptz,
  created_at timestamptz not null default now()
);

create table password_resets (
  token_hash text primary key,
  user_id integer not null references users (id) on delete cascade,
  expires_at timestamptz not null
);

create table companies (
  id serial primary key,
  owner_id integer not null references users (id),
  name text not null,
  website text,
  about text,
  created_at timestamptz not null default now()
);

create table jobs (
  id serial primary key,
  company_id integer references companies (id) on delete cascade,
  owner_id integer references users (id) on delete set null,
  external_id text unique,
  title text not null,
  description text not null,
  location text,
  apply_url text,
  status text not null default 'open',
  clicks integer not null default 0,
  featured_until timestamptz,
  created_at timestamptz not null default now()
);

create table applications (
  id serial primary key,
  job_id integer not null references jobs (id) on delete cascade,
  user_id integer not null references users (id) on delete cascade,
  cover_letter text,
  resume_url text,
  status text not null default 'new',
  created_at timestamptz not null default now(),
  unique (job_id, user_id)
);
