-- Seats that the online shop leaves to the till in the foyer.
CREATE TABLE allocations (
  id          bigserial PRIMARY KEY,
  event_id    text NOT NULL,
  event_title text NOT NULL,
  starts_at   timestamptz NOT NULL,
  price_cents integer NOT NULL CHECK (price_cents >= 0),
  seats_left  integer NOT NULL CHECK (seats_left >= 0)
);

CREATE INDEX allocations_starts_at ON allocations (starts_at);

CREATE TABLE sales (
  id            bigserial PRIMARY KEY,
  allocation_id bigint NOT NULL REFERENCES allocations (id),
  clerk_id      bigint NOT NULL REFERENCES clerks (id),
  receipt_no    text NOT NULL,
  guest_name    text NOT NULL,
  email         text,
  seats         integer NOT NULL CHECK (seats > 0),
  total_cents   integer NOT NULL CHECK (total_cents >= 0),
  payment       text NOT NULL CHECK (payment IN ('card', 'cash')),
  charge_id     text,
  sold_at       timestamptz NOT NULL,
  refunded_at   timestamptz,
  refunded_by   bigint REFERENCES clerks (id)
);

CREATE INDEX sales_allocation ON sales (allocation_id);
CREATE INDEX sales_sold_at ON sales (sold_at);
