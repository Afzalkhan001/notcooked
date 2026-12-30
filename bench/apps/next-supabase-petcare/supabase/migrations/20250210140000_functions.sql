create table public.lab_results (
  id uuid primary key default gen_random_uuid(),
  pet_id uuid not null references public.pets (id) on delete cascade,
  test_name text not null,
  result text not null,
  reported_at timestamptz not null default now()
);

create index lab_results_pet_idx on public.lab_results (pet_id, reported_at desc);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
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

create or replace function public.cancel_appointment(p_appointment uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
begin
  select owner_id into v_owner from public.appointments where id = p_appointment;

  if v_owner <> auth.uid() then
    raise exception 'You can only cancel your own appointments';
  end if;

  update public.appointments set status = 'cancelled' where id = p_appointment;
end;
$$;

create or replace function public.reschedule_appointment(p_appointment uuid, p_starts_at timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_status text;
begin
  select owner_id, status into v_owner, v_status
  from public.appointments
  where id = p_appointment
  for update;

  if auth.uid() is null or v_owner is distinct from auth.uid() then
    raise exception 'You can only move your own appointments';
  end if;
  if v_status not in ('requested', 'confirmed') or p_starts_at <= now() then
    raise exception 'This appointment cannot be moved to that time';
  end if;

  update public.appointments
  set starts_at = p_starts_at, status = 'requested', reminded_at = null
  where id = p_appointment;
end;
$$;
