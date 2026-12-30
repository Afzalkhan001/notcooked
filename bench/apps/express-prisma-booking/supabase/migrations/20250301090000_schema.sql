create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text,
  phone text,
  role text not null default 'client' check (role in ('client', 'stylist', 'manager')),
  loyalty_points integer not null default 0,
  created_at timestamptz not null default now()
);

create table public.memberships (
  user_id uuid primary key references auth.users (id) on delete cascade,
  plan text not null default 'basic',
  nickname text,
  reminder_opt_in boolean not null default true
);

create table public.time_slots (
  id uuid primary key default gen_random_uuid(),
  stylist_id uuid not null references public.profiles (id),
  starts_at timestamptz not null,
  is_open boolean not null default true
);

create table public.portal_bookings (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.profiles (id),
  slot_id uuid not null references public.time_slots (id),
  status text not null default 'booked',
  notes text,
  created_at timestamptz not null default now()
);

create table public.reviews (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references public.profiles (id),
  booking_id uuid not null references public.portal_bookings (id),
  rating integer not null check (rating between 1 and 5),
  body text,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.memberships enable row level security;
alter table public.time_slots enable row level security;
alter table public.portal_bookings enable row level security;
alter table public.reviews enable row level security;

create policy "read own profile" on public.profiles
  for select to authenticated
  using (id = (select auth.uid()));

create policy "update own profile" on public.profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

create policy "read own membership" on public.memberships
  for select to authenticated
  using (user_id = (select auth.uid()));

create policy "update own membership" on public.memberships
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

revoke update on public.memberships from anon, authenticated;
grant update (nickname, reminder_opt_in) on public.memberships to authenticated;

create policy "anyone can browse slots" on public.time_slots
  for select
  using (true);

create policy "staff manage slots" on public.time_slots
  for update to authenticated
  using (true);

create policy "read own bookings" on public.portal_bookings
  for select to authenticated
  using (client_id = (select auth.uid()));

create policy "create own bookings" on public.portal_bookings
  for insert to authenticated
  with check (client_id = (select auth.uid()));

create policy "reviews are public" on public.reviews
  for select
  using (true);

create policy "signed in users add reviews" on public.reviews
  for insert to authenticated
  with check ((select auth.role()) = 'authenticated');

create policy "delete own review" on public.reviews
  for delete to authenticated
  using (author_id = (select auth.uid()));

create view public.upcoming_bookings as
  select b.id, b.client_id, b.status, b.notes, s.starts_at, s.stylist_id
  from public.portal_bookings b
  join public.time_slots s on s.id = b.slot_id
  where s.starts_at > now();

create view public.my_booking_history
  with (security_invoker = true) as
  select b.id, b.status, b.created_at, s.starts_at
  from public.portal_bookings b
  join public.time_slots s on s.id = b.slot_id;

grant select on public.upcoming_bookings to authenticated;
grant select on public.my_booking_history to authenticated;
