CREATE TABLE users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  phone         TEXT,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'dispatcher', 'admin')),
  company_id    INTEGER,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE companies (
  id              SERIAL PRIMARY KEY,
  name            TEXT NOT NULL,
  owner_id        INTEGER NOT NULL UNIQUE REFERENCES users (id),
  api_key_hash    TEXT UNIQUE,
  callback_url    TEXT,
  callback_secret TEXT NOT NULL,
  logo_key        TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE users ADD CONSTRAINT users_company_fk FOREIGN KEY (company_id) REFERENCES companies (id);

CREATE TABLE depots (
  id      SERIAL PRIMARY KEY,
  name    TEXT NOT NULL,
  address TEXT NOT NULL,
  opens   TEXT NOT NULL DEFAULT '07:00',
  closes  TEXT NOT NULL DEFAULT '19:00'
);

CREATE TABLE couriers (
  id             SERIAL PRIMARY KEY,
  name           TEXT NOT NULL,
  phone          TEXT NOT NULL UNIQUE,
  active         BOOLEAN NOT NULL DEFAULT true,
  depot_id       INTEGER REFERENCES depots (id),
  earnings_cents INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE zones (
  code            TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  base_cents      INTEGER NOT NULL,
  per_kilo_cents  INTEGER NOT NULL
);

INSERT INTO zones (code, name, base_cents, per_kilo_cents) VALUES
  ('england', 'England', 490, 85),
  ('mainland', 'Scotland and Wales', 690, 95),
  ('islands', 'Northern Ireland and islands', 1250, 140);

CREATE TABLE parcels (
  id                 SERIAL PRIMARY KEY,
  tracking_code      TEXT NOT NULL UNIQUE,
  sender_id          INTEGER NOT NULL REFERENCES users (id),
  company_id         INTEGER REFERENCES companies (id),
  courier_id         INTEGER REFERENCES couriers (id),
  depot_id           INTEGER REFERENCES depots (id),
  status             TEXT NOT NULL DEFAULT 'booked',
  zone               TEXT NOT NULL REFERENCES zones (code),
  weight_grams       INTEGER NOT NULL CHECK (weight_grams > 0),
  price_cents        INTEGER NOT NULL,
  recipient_name     TEXT NOT NULL,
  recipient_phone    TEXT,
  recipient_address  TEXT NOT NULL,
  recipient_city     TEXT NOT NULL,
  recipient_postcode TEXT NOT NULL,
  delivery_note      TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX parcels_sender_idx ON parcels (sender_id, created_at DESC);
CREATE INDEX parcels_company_idx ON parcels (company_id, created_at DESC);
CREATE INDEX parcels_depot_idx ON parcels (depot_id, status);

CREATE TABLE parcel_events (
  id         SERIAL PRIMARY KEY,
  parcel_id  INTEGER NOT NULL REFERENCES parcels (id) ON DELETE CASCADE,
  status     TEXT NOT NULL,
  depot_id   INTEGER REFERENCES depots (id),
  comment    TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX parcel_events_parcel_idx ON parcel_events (parcel_id, created_at);
