create table public.clinics (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  city text not null,
  phone text not null
);

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null default '',
  phone text
);

create table public.clinic_staff (
  user_id uuid not null references public.profiles (id) on delete cascade,
  clinic_id uuid not null references public.clinics (id) on delete cascade,
  primary key (user_id, clinic_id)
);

create table public.pets (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  name text not null,
  species text not null,
  notes text,
  photo_path text
);

create table public.appointments (
  id uuid primary key default gen_random_uuid(),
  pet_id uuid not null references public.pets (id) on delete cascade,
  clinic_id uuid not null references public.clinics (id),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  starts_at timestamptz not null,
  reason text not null,
  status text not null default 'requested'
    check (status in ('requested', 'confirmed', 'completed', 'cancelled')),
  deposit_paid boolean not null default false,
  reminded_at timestamptz
);

alter table public.clinics enable row level security;
alter table public.profiles enable row level security;
alter table public.clinic_staff enable row level security;
alter table public.pets enable row level security;
alter table public.appointments enable row level security;

create or replace function public.is_clinic_staff(p_clinic uuid)
returns boolean
language sql
stable
security definer
as $$
  select exists (
    select 1 from clinic_staff
    where clinic_id = p_clinic and user_id = auth.uid()
  );
$$;

create policy "Anyone can browse clinics" on public.clinics
  for select using (true);

create policy "Own profile is readable" on public.profiles
  for select to authenticated using (id = auth.uid());

create policy "Own profile is editable" on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

create policy "Staff see their own memberships" on public.clinic_staff
  for select to authenticated using (user_id = auth.uid());

create policy "Owners manage their pets" on public.pets
  for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());

create policy "Owners and staff see appointments" on public.appointments
  for select to authenticated
  using (owner_id = auth.uid() or public.is_clinic_staff(clinic_id));

create policy "Owners request appointments" on public.appointments
  for insert to authenticated
  with check (
    owner_id = auth.uid()
    and status = 'requested'
    and not deposit_paid
    and exists (select 1 from public.pets p where p.id = pet_id and p.owner_id = auth.uid())
  );

create policy "Appointments can be updated" on public.appointments for update to authenticated using (true);
