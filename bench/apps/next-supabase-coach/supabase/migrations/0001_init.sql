-- Members --------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null default '',
  goal text,
  timezone text not null default 'UTC',
  role text not null default 'member' check (role in ('member', 'coach', 'admin')),
  plan text not null default 'free',
  credits integer not null default 10,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

create policy "Members see their own profile"
  on public.profiles for select to authenticated
  using (id = auth.uid());

create policy "Members keep their profile up to date"
  on public.profiles for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

-- Coaches --------------------------------------------------------------

create table public.coaches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users (id) on delete cascade,
  display_name text not null,
  bio text not null default '',
  photo_path text,
  hourly_rate_cents integer not null,
  is_verified boolean not null default false
);

alter table public.coaches enable row level security;

create policy "Verified coaches are listed"
  on public.coaches for select to authenticated
  using (is_verified or user_id = auth.uid());

create policy "Coaches edit their own page"
  on public.coaches for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- Rates and the verified badge are set by the team.
revoke insert, update, delete on public.coaches from anon, authenticated;
grant update (display_name, bio, photo_path) on public.coaches to authenticated;

-- Training -------------------------------------------------------------

create table public.check_ins (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.profiles (id) on delete cascade,
  week_of date not null,
  distance_km numeric(6, 2) not null default 0,
  mood integer not null check (mood between 1 and 5),
  notes text not null default '',
  unique (member_id, week_of)
);

alter table public.check_ins enable row level security;

create policy "Members keep their own check-ins"
  on public.check_ins for all to authenticated
  using (member_id = auth.uid())
  with check (member_id = auth.uid());

create table public.reminders (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.profiles (id) on delete cascade,
  message text not null,
  send_at timestamptz not null,
  sent_at timestamptz
);

alter table public.reminders enable row level security;

create policy "Members plan their own reminders"
  on public.reminders for all to authenticated
  using (member_id = auth.uid())
  with check (member_id = auth.uid());

-- Shop -----------------------------------------------------------------

create table public.programs (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  summary text not null default '',
  price_cents integer not null,
  stripe_price_id text not null,
  bonus_credits integer not null default 0
);

alter table public.programs enable row level security;

create policy "Anyone can browse the programs"
  on public.programs for select
  using (true);

create table public.enrolments (
  member_id uuid not null references public.profiles (id) on delete cascade,
  program_id uuid not null references public.programs (id),
  created_at timestamptz not null default now(),
  primary key (member_id, program_id)
);

alter table public.enrolments enable row level security;

create policy "Members see what they joined"
  on public.enrolments for select to authenticated
  using (member_id = auth.uid());

create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.profiles (id) on delete cascade,
  coach_id uuid not null references public.coaches (id),
  starts_at timestamptz not null,
  minutes integer not null check (minutes in (30, 60)),
  status text not null default 'pending' check (status in ('pending', 'paid')),
  paid_cents integer
);

alter table public.bookings enable row level security;

create policy "Members see their own bookings"
  on public.bookings for select to authenticated
  using (member_id = auth.uid());

create table public.credit_ledger (
  reference text primary key,
  member_id uuid not null references public.profiles (id) on delete cascade,
  amount integer not null,
  created_at timestamptz not null default now()
);

alter table public.credit_ledger enable row level security;

create table public.ai_usage (
  member_id uuid not null references public.profiles (id) on delete cascade,
  day date not null,
  used integer not null default 0,
  primary key (member_id, day)
);

alter table public.ai_usage enable row level security;

create policy "The server keeps the usage counters"
  on public.ai_usage for all to service_role
  using (true)
  with check (true);

create table public.feedback (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.profiles (id) on delete cascade,
  rating integer not null check (rating between 1 and 5),
  comment text not null default ''
);

alter table public.feedback enable row level security;

create policy "Members send feedback as themselves"
  on public.feedback for insert to authenticated
  with check (member_id = auth.uid());

-- Community ------------------------------------------------------------

create table public.community_posts (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  body text not null,
  likes integer not null default 0,
  created_at timestamptz not null default now()
);

alter table public.community_posts enable row level security;

create policy "The wall is for signed-in members"
  on public.community_posts for all
  using (auth.role() = 'authenticated')
  with check (auth.role() = 'authenticated');

create table public.clubs (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  invite_code text not null unique
);

create table public.club_members (
  club_id uuid not null references public.clubs (id) on delete cascade,
  member_id uuid not null references public.profiles (id) on delete cascade,
  nickname text not null default '',
  role text not null default 'runner' check (role in ('runner', 'captain')),
  primary key (club_id, member_id)
);

alter table public.clubs enable row level security;
alter table public.club_members enable row level security;

create policy "Club members see their club"
  on public.clubs for select to authenticated
  using (
    exists (
      select 1 from public.club_members m
      where m.club_id = clubs.id and m.member_id = auth.uid()
    )
  );

create policy "Runners see their own club entry"
  on public.club_members for select to authenticated
  using (member_id = auth.uid());

create policy "Runners change their own club entry"
  on public.club_members for update to authenticated
  using (member_id = auth.uid())
  with check (member_id = auth.uid());

-- Captains are picked by the team, so a runner can only change the nickname.
create function public.keep_club_role()
returns trigger
language plpgsql
as $$
begin
  if current_user in ('anon', 'authenticated') then
    new.role := old.role;
    new.club_id := old.club_id;
  end if;
  return new;
end;
$$;

create trigger club_members_keep_role
  before update on public.club_members
  for each row execute function public.keep_club_role();
