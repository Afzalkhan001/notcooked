create table public.messages (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references public.profiles (id) on delete cascade,
  recipient_id uuid not null references public.profiles (id) on delete cascade,
  body text not null,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.messages enable row level security;

create policy "Only the two people can read a message"
  on public.messages for select
  to authenticated
  using (auth.uid() in (sender_id, recipient_id));

create policy "Members can send messages"
  on public.messages for insert
  to authenticated
  with check (sender_id = auth.uid() and recipient_id <> auth.uid());

create policy "Recipients can mark messages as read"
  on public.messages for update
  to authenticated
  using (recipient_id = auth.uid())
  with check (recipient_id = auth.uid());

revoke update on public.messages from anon, authenticated;
grant update (read_at) on public.messages to authenticated;

create table public.announcements (
  id bigint generated always as identity primary key,
  title text not null,
  body text not null,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.announcements enable row level security;

create policy "Current announcements are public"
  on public.announcements for select
  using (expires_at is null or expires_at > now());

create policy "Moderators manage announcements"
  on public.announcements for all
  to authenticated
  using (public.is_moderator())
  with check (public.is_moderator());

create function public.unread_message_count()
returns bigint
language sql
stable
as $$
  select count(*) from public.messages
  where recipient_id = auth.uid() and read_at is null;
$$;
