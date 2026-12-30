alter table public.reports enable row level security;

create policy "Members can report posts"
  on public.reports for insert
  to authenticated
  with check (reporter_id = auth.uid());

create policy "Moderators can read reports"
  on public.reports for select
  to authenticated
  using (public.is_moderator());

create policy "Moderators can resolve reports"
  on public.reports for update
  to authenticated
  using (public.is_moderator())
  with check (public.is_moderator());

drop policy "Threads can be edited" on public.threads;

create policy "Authors can edit their threads"
  on public.threads for update
  to authenticated
  using (author_id = auth.uid() and not locked)
  with check (author_id = auth.uid());

alter function public.handle_new_user() set search_path = public;

create or replace function public.category_counts()
returns table (category_id bigint, thread_count bigint)
language sql
stable
security invoker
as $$
  select t.category_id, count(*) from public.threads t group by t.category_id;
$$;

drop table public.import_batches;

create table public.digest_queue (
  id bigint generated always as identity primary key,
  email text not null,
  subject text not null,
  body text not null,
  sent_at timestamptz
);

alter table public.digest_queue enable row level security;

create policy "Service role handles digests"
  on public.digest_queue for all
  to service_role
  using (true)
  with check (true);
