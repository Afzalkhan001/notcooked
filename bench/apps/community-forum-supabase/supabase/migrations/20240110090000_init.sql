create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null unique,
  bio text not null default '',
  role text not null default 'member' check (role in ('member', 'moderator')),
  banned_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.categories (
  id bigint generated always as identity primary key,
  slug text not null unique,
  name text not null,
  position int not null default 0
);

create table public.threads (
  id uuid primary key default gen_random_uuid(),
  category_id bigint not null references public.categories (id),
  author_id uuid references public.profiles (id) on delete set null,
  title text not null check (char_length(title) between 3 and 160),
  body text not null,
  solved boolean not null default false,
  locked boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.posts (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.threads (id) on delete cascade,
  author_id uuid references public.profiles (id) on delete set null,
  body text not null,
  created_at timestamptz not null default now(),
  edited_at timestamptz
);

create index threads_category_idx on public.threads (category_id, created_at desc);
create index posts_thread_idx on public.posts (thread_id, created_at);

alter table public.profiles enable row level security;
alter table public.categories enable row level security;
alter table public.threads enable row level security;
alter table public.posts enable row level security;

create policy "Profiles are public"
  on public.profiles for select
  using (true);

create policy "Members can edit their own profile"
  on public.profiles for update
  using (id = auth.uid())
  with check (id = auth.uid());

revoke update on public.profiles from anon, authenticated;
grant update (username, bio) on public.profiles to authenticated;

create policy "Categories are public"
  on public.categories for select
  using (true);

create policy "Threads are public"
  on public.threads for select
  using (true);

create policy "Members can start threads"
  on public.threads for insert
  to authenticated
  with check (author_id = auth.uid());

create policy "Threads can be edited"
  on public.threads for update
  using (true);

revoke update on public.threads from anon, authenticated;
grant update (title, body) on public.threads to authenticated;

create policy "Posts are public"
  on public.posts for select
  using (true);

create policy "Members can reply to open threads"
  on public.posts for insert
  to authenticated
  with check (
    author_id = auth.uid()
    and exists (
      select 1 from public.threads t
      where t.id = thread_id and not t.locked
    )
  );

create policy "Authors can edit their posts"
  on public.posts for update
  to authenticated
  using (author_id = auth.uid())
  with check (author_id = auth.uid());

revoke update on public.posts from anon, authenticated;
grant update (body, edited_at) on public.posts to authenticated;

create function public.handle_new_user()
returns trigger
language plpgsql
security definer
as $$
begin
  insert into public.profiles (id, username)
  values (new.id, 'member_' || left(replace(new.id::text, '-', ''), 10));
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();
