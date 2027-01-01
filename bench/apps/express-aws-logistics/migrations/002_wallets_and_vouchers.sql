CREATE TABLE wallets (
  user_id       INTEGER PRIMARY KEY REFERENCES users (id),
  balance_cents INTEGER NOT NULL DEFAULT 0,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE wallet_entries (
  id           SERIAL PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users (id),
  amount_cents INTEGER NOT NULL,
  reference    TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX wallet_entries_user_idx ON wallet_entries (user_id, created_at DESC);

CREATE TABLE topups (
  payment_session_id TEXT PRIMARY KEY,
  user_id            INTEGER NOT NULL REFERENCES users (id),
  amount_cents       INTEGER NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE vouchers (
  id           SERIAL PRIMARY KEY,
  code         TEXT NOT NULL UNIQUE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  max_uses     INTEGER NOT NULL DEFAULT 1,
  used_count   INTEGER NOT NULL DEFAULT 0,
  expires_at   TIMESTAMPTZ NOT NULL
);

CREATE TABLE voucher_redemptions (
  voucher_id  INTEGER NOT NULL REFERENCES vouchers (id),
  user_id     INTEGER NOT NULL REFERENCES users (id),
  redeemed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (voucher_id, user_id)
);

CREATE TABLE payouts (
  id           SERIAL PRIMARY KEY,
  courier_id   INTEGER NOT NULL REFERENCES couriers (id),
  amount_cents INTEGER NOT NULL,
  status       TEXT NOT NULL DEFAULT 'requested',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
