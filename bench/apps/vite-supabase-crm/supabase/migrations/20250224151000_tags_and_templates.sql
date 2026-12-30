create table public.tags (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs (id) on delete cascade,
  name text not null,
  unique (org_id, name)
);

create table public.contact_tags (
  contact_id uuid not null references public.contacts (id) on delete cascade,
  tag_id uuid not null references public.tags (id) on delete cascade,
  primary key (contact_id, tag_id)
);

-- Built-in templates belong to no workspace: everyone can read them, nobody can change them.
create table public.email_templates (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references public.orgs (id) on delete cascade,
  name text not null,
  body text not null
);

do $$
declare
  t text;
begin
  foreach t in array array['tags', 'contact_tags', 'email_templates'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end;
$$;

create policy "Members manage tags"
  on public.tags for all
  to authenticated
  using (public.is_member(org_id))
  with check (public.is_member(org_id));

create policy "Members manage contact tags"
  on public.contact_tags for all
  to authenticated
  using (exists (select 1 from public.contacts c where c.id = contact_id and public.is_member(c.org_id)))
  with check (exists (select 1 from public.contacts c where c.id = contact_id and public.is_member(c.org_id)));

create policy "Built-in and workspace templates are readable"
  on public.email_templates for select
  to authenticated
  using (org_id is null or public.is_member(org_id));

create policy "Members manage workspace templates"
  on public.email_templates for all
  to authenticated
  using (org_id is not null and public.is_member(org_id))
  with check (org_id is not null and public.is_member(org_id));

insert into public.email_templates (name, body) values
  ('Introduction', 'Hi {{name}}, great to meet you!'),
  ('Check-in', 'Hi {{name}}, just checking in on my last message.');
