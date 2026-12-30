create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, new.raw_user_meta_data ->> 'full_name');
  insert into public.memberships (user_id) values (new.id);
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.add_loyalty_points(p_profile uuid, p_points integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.profiles
  set loyalty_points = loyalty_points + p_points
  where id = p_profile;
end;
$$;

create or replace function public.redeem_points(p_points integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  remaining integer;
begin
  if (select auth.uid()) is null or p_points <= 0 then
    raise exception 'not allowed';
  end if;

  update public.profiles
  set loyalty_points = loyalty_points - p_points
  where id = (select auth.uid()) and loyalty_points >= p_points
  returning loyalty_points into remaining;

  if remaining is null then
    raise exception 'not enough points';
  end if;
  return remaining;
end;
$$;

CREATE OR REPLACE FUNCTION public.release_booking(booking uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $fn$
  WITH gone AS (
    DELETE FROM public.portal_bookings WHERE id = booking RETURNING slot_id
  )
  UPDATE public.time_slots SET is_open = true
  WHERE id IN (SELECT slot_id FROM gone)
  RETURNING true;
$fn$;

create or replace function public.grant_birthday_bonus()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.profiles set loyalty_points = loyalty_points + 50 where role = 'client';
end;
$$;

revoke execute on function public.grant_birthday_bonus() from public, anon, authenticated;
grant execute on function public.grant_birthday_bonus() to service_role;
