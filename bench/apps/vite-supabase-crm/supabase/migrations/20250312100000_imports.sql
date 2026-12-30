create or replace function public.is_member(p_org_id uuid) returns boolean as $$
  select exists (
    select 1 from public.org_members
    where org_id = p_org_id and user_id = auth.uid()
  );
$$ language sql stable security definer set search_path = '';

create table if not exists public.import_jobs (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.orgs (id) on delete cascade,
  file_name text not null,
  row_count integer not null default 0,
  error text,
  raw_rows jsonb,
  created_at timestamptz not null default now()
);

create index if not exists import_jobs_org_idx on public.import_jobs (org_id, created_at desc);
