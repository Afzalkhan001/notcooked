-- Members
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null default '',
  email text not null,
  phone text,
  role text not null default 'member' check (role in ('member', 'staff')),
  plan text not null default 'none',
  plan_expires_at timestamptz,
  loyalty_points integer not null default 0 check (loyalty_points >= 0),
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

create policy "Members see their profile"
  on public.profiles for select to authenticated
  using (id = auth.uid());

create policy "Members edit their profile"
  on public.profiles for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

-- Every new account gets a profile
create function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, new.email, coalesce(new.raw_user_meta_data ->> 'full_name', ''));
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Membership plans shown on the home page
create table public.membership_plans (
  id text primary key,
  name text not null,
  price_cents integer not null check (price_cents > 0)
);

insert into public.membership_plans (id, name, price_cents) values
  ('off-peak', 'Off-peak', 2900),
  ('standard', 'Standard', 4900),
  ('plus', 'Plus with sauna', 7900);

alter table public.membership_plans enable row level security;

create policy "Plans are on the website"
  on public.membership_plans for select
  using (true);

-- Trainers write their own bio, the club sets the rate and approves them
create table public.trainers (
  id uuid primary key references public.profiles (id) on delete cascade,
  name text not null,
  bio text not null default '',
  photo_url text,
  hourly_rate_cents integer not null check (hourly_rate_cents > 0),
  approved boolean not null default false
);

alter table public.trainers enable row level security;

create policy "Approved trainers are on the website"
  on public.trainers for select
  using (approved);

revoke insert, update, delete on public.trainers from anon, authenticated;
grant update (bio, photo_url) on public.trainers to authenticated;

create policy "Trainers edit their page"
  on public.trainers for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

-- Class schedule
create table public.classes (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  coach_name text not null,
  starts_at timestamptz not null,
  capacity integer not null check (capacity > 0)
);

alter table public.classes enable row level security;

create policy "Schedule is on the website"
  on public.classes for select
  using (true);

create policy "Staff manage the schedule"
  on public.classes for all to authenticated
  using (auth.uid() is not null)
  with check (auth.uid() is not null);

create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.profiles (id) on delete cascade,
  class_id uuid not null references public.classes (id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (member_id, class_id)
);

alter table public.bookings enable row level security;

create policy "Members see their bookings"
  on public.bookings for select to authenticated
  using (member_id = auth.uid());

create policy "Members cancel their bookings"
  on public.bookings for delete to authenticated
  using (member_id = auth.uid());

-- Payments, written by the Stripe webhook
create table public.payments (
  stripe_session_id text primary key,
  member_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('membership', 'day_pass', 'training', 'donation')),
  amount_cents integer not null,
  created_at timestamptz not null default now()
);

alter table public.payments enable row level security;

create policy "Members see their payments"
  on public.payments for select to authenticated
  using (member_id = auth.uid());

-- Free day passes bought with loyalty points
create table public.free_passes (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.free_passes enable row level security;

create policy "Members see their free passes"
  on public.free_passes for select to authenticated
  using (member_id = auth.uid());

-- Filled in by the door scanner
create table public.check_ins (
  id bigint generated always as identity primary key,
  member_id uuid not null references public.profiles (id) on delete cascade,
  checked_in_at timestamptz not null default now(),
  checked_out_at timestamptz
);

alter table public.check_ins enable row level security;

create table public.contact_messages (
  id bigint generated always as identity primary key,
  name text not null,
  email text not null,
  message text not null,
  created_at timestamptz not null default now()
);

alter table public.contact_messages enable row level security;

create table public.rate_limits (
  key text primary key,
  hits integer not null,
  resets_at timestamptz not null
);

alter table public.rate_limits enable row level security;

-- Classes with the number of places left
create view public.class_availability
with (security_invoker = true) as
select c.id, c.title, c.coach_name, c.starts_at,
       c.capacity - count(b.id)::integer as places_left
from public.classes c
left join public.bookings b on b.class_id = c.id
group by c.id;

-- Member list for the front desk
create view public.member_directory as
select id, full_name, email, phone, plan, plan_expires_at, loyalty_points
from public.profiles
where role = 'member';
