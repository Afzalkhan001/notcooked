create table public.salon_closures (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons (id) on delete cascade,
  closed_on date not null,
  unique (salon_id, closed_on)
);

-- Only the server touches this table, so it has no policies on purpose.
create table public.phone_codes (
  id uuid primary key default gen_random_uuid(),
  phone text not null,
  code_hash text not null,
  expires_at timestamptz not null
);

alter table public.phone_codes enable row level security;

create index phone_codes_phone_idx on public.phone_codes (phone);

create or replace function public.salon_monthly_revenue(p_salon_id uuid)
returns bigint
language sql
stable
security definer
as $$
  select coalesce(sum(b.paid_cents), 0)
  from public.bookings b
  join public.salons s on s.id = b.salon_id
  where b.salon_id = p_salon_id
    and s.owner_id = auth.uid()
    and b.starts_at >= date_trunc('month', now());
$$;
