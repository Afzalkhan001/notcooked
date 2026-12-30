-- NotCooked web app. Works on any Postgres 15+, including Supabase.
-- Everything lives in the `notcooked` schema, which Supabase's public API does not expose.
--
-- Two ways in:
--   the owner role: sign-in, OAuth and token lookups, in lib/auth.ts and lib/oauth.ts only
--   notcooked_app:       everything else. The app switches to it with `set local role` for each request and says
--                   who is calling (app.user_id for a person, app.project_id for a project token).
--                   Row-level security below decides what that caller may see and change.

create schema notcooked;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'notcooked_app') then
    create role notcooked_app nologin nobypassrls;
  end if;
end $$;
do $$ begin
  execute format('grant notcooked_app to %I', current_user);
end $$;
grant usage on schema notcooked to notcooked_app;

create table notcooked.users (
  id uuid primary key default gen_random_uuid(),
  github_id bigint not null unique,
  login text not null,
  avatar_url text,
  created_at timestamptz not null default now()
);

create table notcooked.projects (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  repo text check (repo ~ '^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$'),
  created_by uuid not null references notcooked.users (id),
  created_at timestamptz not null default now()
);

create table notcooked.members (
  project_id uuid not null references notcooked.projects (id) on delete cascade,
  user_id uuid not null references notcooked.users (id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'member')),
  joined_at timestamptz not null default now(),
  primary key (project_id, user_id)
);
create index members_user on notcooked.members (user_id);

-- Secrets are stored only as SHA-256 hashes, here and below.
create table notcooked.project_tokens (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references notcooked.projects (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  token_hash text not null unique,
  created_by uuid not null references notcooked.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
create index project_tokens_project on notcooked.project_tokens (project_id);

create table notcooked.invites (
  token_hash text primary key,
  project_id uuid not null references notcooked.projects (id) on delete cascade,
  created_by uuid not null references notcooked.users (id) on delete cascade,
  expires_at timestamptz not null
);
create index invites_project on notcooked.invites (project_id);

create table notcooked.scans (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references notcooked.projects (id) on delete cascade,
  branch text,
  commit_sha text,
  tool_version text not null,
  score int not null check (score between 0 and 100),
  files int not null,
  critical int not null,
  high int not null,
  medium int not null,
  low int not null,
  suppressed int not null default 0,
  new_findings int not null default 0,
  fixed_findings int not null default 0,
  created_at timestamptz not null default now()
);
create index scans_project on notcooked.scans (project_id, created_at desc);

create table notcooked.findings (
  id bigint generated always as identity primary key,
  scan_id uuid not null references notcooked.scans (id) on delete cascade,
  project_id uuid not null references notcooked.projects (id) on delete cascade,
  rule text not null,
  severity text not null check (severity in ('critical', 'high', 'medium', 'low')),
  file text not null,
  line int not null,
  message text not null,
  fix text not null,
  fingerprint text not null
);
create index findings_scan on notcooked.findings (scan_id);
create index findings_project on notcooked.findings (project_id);

create table notcooked.brains (
  project_id uuid primary key references notcooked.projects (id) on delete cascade,
  conventions jsonb not null default '[]',
  decisions jsonb not null default '[]',
  updated_at timestamptz not null default now()
);

create table notcooked.claims (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references notcooked.projects (id) on delete cascade,
  agent text not null,
  label text,
  paths text[] not null check (cardinality(paths) between 1 and 200),
  reason text not null,
  branch text,
  auto boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index claims_project on notcooked.claims (project_id, expires_at);

-- Owner-only tables: notcooked_app has no grants on them.
create table notcooked.sessions (
  token_hash text primary key,
  user_id uuid not null references notcooked.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index sessions_user on notcooked.sessions (user_id);

create table notcooked.oauth_clients (
  id text primary key,
  name text not null,
  redirect_uris text[] not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

create table notcooked.oauth_codes (
  code_hash text primary key,
  client_id text not null references notcooked.oauth_clients (id) on delete cascade,
  user_id uuid not null references notcooked.users (id) on delete cascade,
  redirect_uri text not null,
  code_challenge text not null,
  resource text not null,
  scope text not null,
  family uuid not null default gen_random_uuid(),
  expires_at timestamptz not null,
  used_at timestamptz
);

create table notcooked.oauth_tokens (
  token_hash text primary key,
  kind text not null check (kind in ('access', 'refresh')),
  -- Every token that came from one sign-in. Reusing a spent refresh token or code revokes the family.
  family uuid not null,
  client_id text not null references notcooked.oauth_clients (id) on delete cascade,
  user_id uuid not null references notcooked.users (id) on delete cascade,
  resource text not null,
  scope text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);
create index oauth_tokens_family on notcooked.oauth_tokens (family);
create index oauth_tokens_user on notcooked.oauth_tokens (user_id);

create table notcooked.rate_limits (
  key text not null,
  window_start timestamptz not null,
  count int not null default 1,
  primary key (key, window_start)
);

-- ---------------------------------------------------------------------------
-- Who is calling
-- ---------------------------------------------------------------------------

create function notcooked.uid() returns uuid language sql stable set search_path = '' as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;

create function notcooked.token_project() returns uuid language sql stable set search_path = '' as $$
  select nullif(current_setting('app.project_id', true), '')::uuid
$$;

-- SECURITY DEFINER so policies on `members` can look at `members` without calling themselves.
create function notcooked.is_member(project uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(notcooked.token_project() = project, false)
      or exists (select 1 from notcooked.members m where m.project_id = project and m.user_id = notcooked.uid())
$$;

create function notcooked.is_owner(project uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from notcooked.members m where m.project_id = project and m.user_id = notcooked.uid() and m.role = 'owner')
$$;

create function notcooked.shares_project(other uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from notcooked.members mine join notcooked.members theirs on theirs.project_id = mine.project_id
    where mine.user_id = notcooked.uid() and theirs.user_id = other
  )
$$;

-- Whoever creates a project owns it.
create function notcooked.add_owner() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into notcooked.members (project_id, user_id, role) values (new.id, new.created_by, 'owner');
  return new;
end $$;
create trigger projects_add_owner after insert on notcooked.projects for each row execute function notcooked.add_owner();

-- A project always keeps at least one owner (deleting the whole project is fine).
create function notcooked.keep_an_owner() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from notcooked.projects p where p.id = old.project_id for update;
  if found and old.role = 'owner' and not exists (
    select 1 from notcooked.members m where m.project_id = old.project_id and m.role = 'owner' and m.user_id is distinct from old.user_id
  ) then
    raise exception 'A project needs at least one owner.';
  end if;
  return old;
end $$;
create trigger members_keep_owner before delete on notcooked.members for each row execute function notcooked.keep_an_owner();

-- Joins the caller to the project an invite belongs to.
create function notcooked.accept_invite(hash text) returns uuid language plpgsql security definer set search_path = '' as $$
declare target uuid;
begin
  if notcooked.uid() is null then raise exception 'Sign in first.'; end if;
  select i.project_id into target from notcooked.invites i where i.token_hash = hash and i.expires_at > now();
  if target is null then return null; end if;
  insert into notcooked.members (project_id, user_id) values (target, notcooked.uid()) on conflict do nothing;
  return target;
end $$;

-- Functions are callable by everyone unless this is taken back.
revoke execute on all functions in schema notcooked from public;
grant execute on function notcooked.uid(), notcooked.token_project(), notcooked.is_member(uuid), notcooked.is_owner(uuid), notcooked.shares_project(uuid), notcooked.accept_invite(text) to notcooked_app;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------

alter table notcooked.users enable row level security;
alter table notcooked.projects enable row level security;
alter table notcooked.members enable row level security;
alter table notcooked.project_tokens enable row level security;
alter table notcooked.invites enable row level security;
alter table notcooked.scans enable row level security;
alter table notcooked.findings enable row level security;
alter table notcooked.brains enable row level security;
alter table notcooked.claims enable row level security;
alter table notcooked.sessions enable row level security;
alter table notcooked.oauth_clients enable row level security;
alter table notcooked.oauth_codes enable row level security;
alter table notcooked.oauth_tokens enable row level security;
alter table notcooked.rate_limits enable row level security;

grant select (id, login, avatar_url) on notcooked.users to notcooked_app;
grant select, insert (name, repo, created_by), update (name, repo), delete on notcooked.projects to notcooked_app;
grant select, delete on notcooked.members to notcooked_app;
-- The hash is written but never read back.
grant select (id, project_id, name, created_by, created_at, last_used_at), insert, delete on notcooked.project_tokens to notcooked_app;
grant select (project_id, created_by, expires_at), insert, delete on notcooked.invites to notcooked_app;
grant select, insert on notcooked.scans, notcooked.findings to notcooked_app;
grant select, insert, update on notcooked.brains to notcooked_app;
grant select, insert, update, delete on notcooked.claims to notcooked_app;

create policy "yourself and people you share a project with" on notcooked.users for select to notcooked_app
  using (id = notcooked.uid() or notcooked.shares_project(id));

create policy "members read" on notcooked.projects for select to notcooked_app using (notcooked.is_member(id) or created_by = notcooked.uid());
create policy "create your own" on notcooked.projects for insert to notcooked_app with check (created_by = notcooked.uid());
create policy "owners rename" on notcooked.projects for update to notcooked_app using (notcooked.is_owner(id)) with check (notcooked.is_owner(id));
create policy "owners delete" on notcooked.projects for delete to notcooked_app using (notcooked.is_owner(id));

create policy "members read" on notcooked.members for select to notcooked_app using (notcooked.is_member(project_id));
create policy "owners remove, anyone leaves" on notcooked.members for delete to notcooked_app using (notcooked.is_owner(project_id) or user_id = notcooked.uid());

create policy "owners read" on notcooked.project_tokens for select to notcooked_app using (notcooked.is_owner(project_id));
create policy "owners create" on notcooked.project_tokens for insert to notcooked_app with check (notcooked.is_owner(project_id) and created_by = notcooked.uid());
create policy "owners revoke" on notcooked.project_tokens for delete to notcooked_app using (notcooked.is_owner(project_id));

create policy "owners read" on notcooked.invites for select to notcooked_app using (notcooked.is_owner(project_id));
create policy "owners create" on notcooked.invites for insert to notcooked_app with check (notcooked.is_owner(project_id) and created_by = notcooked.uid());
create policy "owners cancel" on notcooked.invites for delete to notcooked_app using (notcooked.is_owner(project_id));

-- Scans come only from a project token (the CLI or CI), never from a browser session.
create policy "members read" on notcooked.scans for select to notcooked_app using (notcooked.is_member(project_id));
create policy "the project's token adds" on notcooked.scans for insert to notcooked_app with check (project_id = notcooked.token_project());
create policy "members read" on notcooked.findings for select to notcooked_app using (notcooked.is_member(project_id));
create policy "the project's token adds" on notcooked.findings for insert to notcooked_app with check (project_id = notcooked.token_project());
create policy "members read" on notcooked.brains for select to notcooked_app using (notcooked.is_member(project_id));
create policy "the project's token adds" on notcooked.brains for insert to notcooked_app with check (project_id = notcooked.token_project());
create policy "the project's token updates" on notcooked.brains for update to notcooked_app using (project_id = notcooked.token_project()) with check (project_id = notcooked.token_project());

create policy "members read" on notcooked.claims for select to notcooked_app using (notcooked.is_member(project_id));
create policy "members claim" on notcooked.claims for insert to notcooked_app with check (notcooked.is_member(project_id));
create policy "members renew" on notcooked.claims for update to notcooked_app using (notcooked.is_member(project_id)) with check (notcooked.is_member(project_id));
create policy "members release" on notcooked.claims for delete to notcooked_app using (notcooked.is_member(project_id));
