alter table public.staff enable row level security;

drop policy if exists "Staff can be managed" on public.staff;

create policy "Owners manage staff" on public.staff
  for all
  using (public.is_salon_owner(salon_id))
  with check (public.is_salon_owner(salon_id));

alter function public.handle_new_user() set search_path = '';
