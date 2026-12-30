create table public.contacts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs (id) on delete cascade,
  name text not null,
  email text,
  company text,
  created_at timestamptz not null default now()
);

create table public.deals (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  owner_id uuid references auth.users (id) on delete set null,
  title text not null,
  value_cents bigint not null default 0,
  stage text not null default 'lead'
);

create table public.notes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  author_id uuid default auth.uid() references auth.users (id) on delete set null,
  body text not null,
  created_at timestamptz not null default now()
);

alter table public.contacts enable row level security;
alter table public.deals enable row level security;
alter table public.notes enable row level security;

create policy "Members manage contacts"
  on public.contacts for all
  to authenticated
  using (public.is_member(org_id))
  with check (public.is_member(org_id));

create policy "Members see deals"
  on public.deals for select
  to authenticated
  using (public.is_member(org_id));

create policy "Members create deals"
  on public.deals for insert
  to authenticated
  with check (public.is_member(org_id) and owner_id = auth.uid());

create policy "Deal owners can update"
  on public.deals for update
  to authenticated
  using (owner_id is null or owner_id = auth.uid());

create policy "Deal owners can delete"
  on public.deals for delete
  to authenticated
  using (owner_id = auth.uid());

create policy "Members see notes"
  on public.notes for select
  to authenticated
  using (public.is_member(org_id));

create policy "Notes can be added"
  on public.notes for insert
  with check (true);

create policy "Authors edit their notes"
  on public.notes for update
  to authenticated
  using (author_id = auth.uid())
  with check (author_id = auth.uid() and public.is_member(org_id));
