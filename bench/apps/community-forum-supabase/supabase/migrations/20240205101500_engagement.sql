create table public.reactions (
  post_id uuid not null references public.posts (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  emoji text not null check (char_length(emoji) <= 8),
  primary key (post_id, user_id, emoji)
);

create table public.thread_subscriptions (
  thread_id uuid not null references public.threads (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  primary key (thread_id, user_id)
);

create table public.polls (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null unique references public.threads (id) on delete cascade,
  question text not null
);

create table public.poll_options (
  id uuid primary key default gen_random_uuid(),
  poll_id uuid not null references public.polls (id) on delete cascade,
  label text not null,
  votes int not null default 0
);

create table public.attachments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts (id) on delete cascade,
  uploader_id uuid references public.profiles (id) on delete set null,
  storage_path text not null,
  created_at timestamptz not null default now()
);

create table public.import_batches (
  id bigint generated always as identity primary key,
  source text not null,
  payload jsonb not null
);

alter table public.reactions enable row level security;
alter table public.thread_subscriptions enable row level security;
alter table public.polls enable row level security;
alter table public.poll_options enable row level security;
alter table public.attachments enable row level security;

create policy "Reactions are public"
  on public.reactions for select
  using (true);

create policy "Members can react"
  on public.reactions for insert
  to authenticated
  with check (user_id = auth.uid());

create policy "Members can remove their reactions"
  on public.reactions for delete
  to authenticated
  using (user_id = auth.uid());

create policy "Members manage their subscriptions"
  on public.thread_subscriptions for all
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create policy "Polls are public"
  on public.polls for select
  using (true);

create policy "Thread authors can add a poll"
  on public.polls for insert
  to authenticated
  with check (
    exists (
      select 1 from public.threads t
      where t.id = thread_id and t.author_id = auth.uid()
    )
  );

create policy "Poll options are public"
  on public.poll_options for select
  using (true);

create policy "Thread authors can add options"
  on public.poll_options for insert
  to authenticated
  with check (
    exists (
      select 1 from public.polls p
      join public.threads t on t.id = p.thread_id
      where p.id = poll_id and t.author_id = auth.uid()
    )
  );

create policy "Votes can be counted"
  on public.poll_options for update
  using (true)
  with check (true);

create policy "Attachments are public"
  on public.attachments for select
  using (true);

create policy "Members can attach files to their posts"
  on public.attachments for insert
  to authenticated
  with check (
    uploader_id = auth.uid()
    and exists (
      select 1 from public.posts p
      where p.id = post_id and p.author_id = auth.uid()
    )
  );

create policy "Uploaders can remove attachments"
  on public.attachments for delete
  using (uploader_id is null or uploader_id = auth.uid());

create function public.mark_thread_solved(p_thread_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1 from threads where id = p_thread_id and author_id = auth.uid()
  ) then
    raise exception 'Only the author can do this' using errcode = '42501';
  end if;

  update threads set solved = true where id = p_thread_id;
end;
$$;

create function public.category_counts()
returns table (category_id bigint, thread_count bigint)
language sql
stable
security definer
as $$
  select category_id, count(*) from threads group by category_id;
$$;
