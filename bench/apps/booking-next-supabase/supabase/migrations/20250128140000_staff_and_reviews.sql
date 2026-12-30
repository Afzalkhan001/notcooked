create table public.staff (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons (id) on delete cascade,
  name text not null,
  bio text
);

create table public.reviews (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons (id) on delete cascade,
  customer_id uuid not null references auth.users (id) on delete cascade,
  rating integer not null check (rating between 1 and 5),
  comment text,
  created_at timestamptz not null default now()
);

alter table public.reviews enable row level security;

create policy "Staff are public" on public.staff
  for select using (true);

create policy "Staff can be managed" on public.staff
  for all using (true) with check (true);

create policy "Reviews are public" on public.reviews
  for select using (true);

create policy "Reviews can be written" on public.reviews
  for all using (true) with check (true);
