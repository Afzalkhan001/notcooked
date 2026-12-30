create table public.orgs (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  plan text not null default 'free',
  created_at timestamptz not null default now()
);

create table public.org_members (
  org_id uuid not null references public.orgs (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  email text not null,
  role text not null default 'member' check (role in ('owner', 'member')),
  primary key (org_id, user_id)
);

alter table public.orgs enable row level security;
alter table public.org_members enable row level security;

create function public.is_member(p_org_id uuid) returns boolean as $$
  select exists (
    select 1 from public.org_members
    where org_id = p_org_id and user_id = auth.uid()
  );
$$ language sql stable security definer;

create function public.create_org(p_name text) returns uuid as $$
declare
  new_org_id uuid;
begin
  if auth.uid() is null then
    raise exception 'sign in first';
  end if;

  insert into public.orgs (name) values (p_name) returning id into new_org_id;

  insert into public.org_members (org_id, user_id, email, role)
  select new_org_id, id, email, 'owner' from auth.users where id = auth.uid();

  return new_org_id;
end;
$$ language plpgsql security definer;

create policy "Members can see their workspace"
  on public.orgs for select
  to authenticated
  using (public.is_member(id));

create policy "Members can see each other"
  on public.org_members for select
  to authenticated
  using (public.is_member(org_id));
