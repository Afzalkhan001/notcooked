create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, display_name) values (new.id, new.raw_user_meta_data ->> 'name');
  insert into public.creator_accounts (user_id) values (new.id);
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.spend_credits(p_user uuid, p_amount integer)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or auth.uid() <> p_user then
    raise exception 'not allowed';
  end if;
  if p_amount <= 0 then
    raise exception 'amount must be positive';
  end if;

  update public.profiles set credits = credits - p_amount
  where id = p_user and credits >= p_amount;
  return found;
end;
$$;

create or replace function public.grant_credits(p_user uuid, p_amount integer)
returns void
language sql
security definer
set search_path = public
as $$
  update public.profiles set credits = credits + p_amount where id = p_user;
$$;

create or replace function public.refund_credits(p_user uuid, p_amount integer)
returns void
language sql
security definer
set search_path = public
as $$
  update public.profiles set credits = credits + p_amount where id = p_user;
$$;

revoke execute on function public.refund_credits(uuid, integer) from public, anon, authenticated;
grant execute on function public.refund_credits(uuid, integer) to service_role;

create or replace function public.cancel_generation(p_generation uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.generations
     set status = 'cancelled', archived = true
   where id = p_generation;
end;
$$;

grant execute on function public.cancel_generation(uuid) to authenticated;

create view public.generation_feed as
  select g.id, g.user_id, g.prompt, g.storage_path, g.created_at, p.display_name
  from public.generations g
  join public.profiles p on p.id = g.user_id
  order by g.created_at desc;

grant select on public.generation_feed to authenticated;

create view public.my_usage
with (security_invoker = true) as
  select user_id, date_trunc('day', created_at) as day, count(*) as renders
  from public.generations
  group by user_id, date_trunc('day', created_at);

grant select on public.my_usage to authenticated;
