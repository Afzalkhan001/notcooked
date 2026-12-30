create or replace function public.reschedule_booking(p_booking_id uuid, p_starts_at timestamptz)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_customer uuid;
begin
  select customer_id into v_customer from bookings where id = p_booking_id;
  if not found then
    raise exception 'booking not found';
  end if;

  if v_customer <> auth.uid() then
    raise exception 'not your booking';
  end if;

  if p_starts_at < now() then
    raise exception 'pick a time in the future';
  end if;

  update bookings set starts_at = p_starts_at where id = p_booking_id;
end;
$$;

create or replace function public.cancel_booking(p_booking_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_customer uuid;
begin
  select customer_id into v_customer from bookings where id = p_booking_id;

  if auth.uid() is null or v_customer is distinct from auth.uid() then
    raise exception 'not your booking';
  end if;

  update bookings set status = 'cancelled' where id = p_booking_id;
end;
$$;

create or replace function public.increment_no_shows(p_user_id uuid)
returns void
language sql
as $$
  update public.profiles set no_shows = no_shows + 1 where id = p_user_id;
$$;
