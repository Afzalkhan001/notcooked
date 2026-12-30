create function public.is_moderator()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'moderator' and banned_at is null
  );
$$;

create table public.reports (
  id bigint generated always as identity primary key,
  post_id uuid not null references public.posts (id) on delete cascade,
  reporter_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  reason text not null,
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.moderation_notes (
  id bigint generated always as identity primary key,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  written_by uuid references public.profiles (id) on delete set null,
  note text not null,
  created_at timestamptz not null default now()
);

create function public.set_thread_locked(p_thread_id uuid, p_locked boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_moderator() then
    raise exception 'Moderators only' using errcode = '42501';
  end if;

  update threads set locked = p_locked where id = p_thread_id;
end;
$$;

create function public.delete_thread(p_thread_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_author_id uuid;
begin
  select author_id into v_author_id from threads where id = p_thread_id;

  if v_author_id <> auth.uid() and not is_moderator() then
    raise exception 'You can only delete your own threads' using errcode = '42501';
  end if;

  delete from threads where id = p_thread_id;
end;
$$;

create function public.delete_post(p_post_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_author_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Sign in first' using errcode = '42501';
  end if;

  select author_id into v_author_id from posts where id = p_post_id;

  if v_author_id is distinct from auth.uid() and not is_moderator() then
    raise exception 'You can only delete your own posts' using errcode = '42501';
  end if;

  delete from posts where id = p_post_id;
end;
$$;
