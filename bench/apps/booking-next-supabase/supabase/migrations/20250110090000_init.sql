create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text,
  phone text,
  no_shows integer not null default 0,
  created_at timestamptz not null default now()
);

create table public.salons (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  slug text not null unique,
  city text,
  opens_at time not null default '09:00',
  closes_at time not null default '18:00',
  published boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.services (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons (id) on delete cascade,
  name text not null,
  duration_minutes integer not null default 30,
  price_cents integer not null check (price_cents >= 0)
);

create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons (id) on delete cascade,
  service_id uuid not null references public.services (id),
  customer_id uuid references auth.users (id) on delete set null,
  guest_name text,
  guest_phone text,
  starts_at timestamptz not null,
  status text not null default 'pending',
  stripe_session_id text,
  paid_cents integer not null default 0,
  created_at timestamptz not null default now()
);

create unique index bookings_one_per_slot on public.bookings (salon_id, starts_at) where status <> 'cancelled';

alter table public.profiles enable row level security;
alter table public.salons enable row level security;
alter table public.services enable row level security;
alter table public.bookings enable row level security;

create or replace function public.is_salon_owner(p_salon_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from salons where id = p_salon_id and owner_id = auth.uid()
  );
$$;

create policy "Users can read their profile" on public.profiles
  for select using (id = auth.uid());

create policy "Users can edit their profile" on public.profiles
  for update using (id = auth.uid()) with check (id = auth.uid());

create policy "Published salons are public" on public.salons
  for select using (published or owner_id = auth.uid());

create policy "Owners can edit their salon" on public.salons
  for update using (owner_id = auth.uid()) with check (owner_id = auth.uid());

create policy "Services are public" on public.services
  for select using (true);

create policy "Owners manage services" on public.services
  for all using (public.is_salon_owner(salon_id)) with check (public.is_salon_owner(salon_id));

create policy "Customers see their bookings" on public.bookings
  for select using (customer_id = auth.uid());

create policy "Owners see salon bookings" on public.bookings
  for select using (public.is_salon_owner(salon_id));

create policy "Customers can book for themselves" on public.bookings
  for insert with check (customer_id = auth.uid());

create policy "Owners can add walk-ins" on public.bookings
  for insert with check (public.is_salon_owner(salon_id));

create policy "Owners can update bookings" on public.bookings
  for update using (public.is_salon_owner(salon_id)) with check (public.is_salon_owner(salon_id));

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
as $$
begin
  insert into public.profiles (id, full_name, phone)
  values (new.id, new.raw_user_meta_data ->> 'full_name', new.phone);
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();
