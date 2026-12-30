create table public.products (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  price_cents int not null
);
alter table public.products enable row level security;
create policy "products are public" on public.products for select using (true);

create table public.profiles (
  id uuid primary key references auth.users,
  display_name text,
  free_drinks int not null default 0
);
alter table public.profiles enable row level security;
create policy "users update profiles" on public.profiles for update using (true);

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users,
  status text not null default 'pending'
);
alter table public.orders enable row level security;
create policy "owners read orders" on public.orders for select using (auth.uid() = user_id);

create table public.loyalty_points (
  user_id uuid primary key references auth.users,
  points int not null default 0
);

create function public.redeem_reward(reward_id uuid, user_id uuid) returns void
language plpgsql security definer as $$
begin
  update public.loyalty_points set points = points - 10 where loyalty_points.user_id = redeem_reward.user_id;
end;
$$;
