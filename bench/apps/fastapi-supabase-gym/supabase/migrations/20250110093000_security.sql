-- The mobile app reads some tables straight from Supabase with the anon key.

alter table public.profiles enable row level security;
alter table public.memberships enable row level security;

do $$
declare
  t text;
begin
  foreach t in array array['classes', 'bookings', 'check_ins'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end
$$;

create function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p where p.id = auth.uid() and p.role = 'staff'
  );
$$;

create policy "Members read their profile" on public.profiles
  for select to authenticated using (id = auth.uid() or public.is_staff());

create policy "Members edit their profile" on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- Members may edit their contact details but not their role.
revoke insert, update on public.profiles from anon, authenticated;
grant update (full_name, phone) on public.profiles to authenticated;

create policy "Members read their memberships" on public.memberships
  for select to authenticated using (member_id = auth.uid() or public.is_staff());

create policy "Backend manages memberships" on public.memberships
  for all to service_role using (true) with check (true);

create policy "The timetable is public" on public.classes for select using (true);

create policy "Members read their bookings" on public.bookings
  for select to authenticated using (member_id = auth.uid() or public.is_staff());

create policy "Members can book classes" on public.bookings for insert to authenticated with check (true);

create policy "Members read their check-ins" on public.check_ins
  for select to authenticated using (member_id = auth.uid() or public.is_staff());

create function public.handle_new_user()
returns trigger
language plpgsql
security definer
as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'full_name', ''));
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create function public.record_check_in(p_event_id text, p_member_id uuid, p_door text)
returns void
language plpgsql
security definer
as $$
begin
  insert into private.door_events (event_id) values (p_event_id) on conflict do nothing;
  if found then
    insert into public.check_ins (member_id, door) values (p_member_id, p_door);
  end if;
end;
$$;

alter function public.record_check_in(text, uuid, text) set search_path = '';
revoke execute on function public.record_check_in(text, uuid, text) from public, anon, authenticated;
grant execute on function public.record_check_in(text, uuid, text) to service_role;
