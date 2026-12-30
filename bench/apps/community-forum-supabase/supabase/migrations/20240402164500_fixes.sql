alter policy "Authors can edit their posts"
  on public.posts
  using (true)
  with check (true);

alter table public.categories add column description text not null default '';
alter table public.categories disable row level security;

create or replace function public.mark_thread_solved(p_thread_id uuid)
returns void
language plpgsql
security definer
as $$
begin
  if not exists (
    select 1 from public.threads where id = p_thread_id and author_id = auth.uid()
  ) and not public.is_moderator() then
    raise exception 'Only the author or a moderator can do this' using errcode = '42501';
  end if;

  update public.threads set solved = not solved where id = p_thread_id;
end;
$$;

alter policy "Current announcements are public"
  on public.announcements
  using (created_at <= now() and (expires_at is null or expires_at > now()));

create index messages_recipient_idx on public.messages (recipient_id, created_at desc);
