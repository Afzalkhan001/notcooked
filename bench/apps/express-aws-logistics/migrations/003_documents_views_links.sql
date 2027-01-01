CREATE TABLE documents (
  id         SERIAL PRIMARY KEY,
  parcel_id  INTEGER NOT NULL REFERENCES parcels (id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('signature', 'doorstep', 'damage')),
  s3_key     TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (parcel_id, kind)
);

CREATE TABLE saved_views (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users (id),
  name       TEXT NOT NULL,
  status     TEXT,
  sort_by    TEXT NOT NULL DEFAULT 'created_at DESC',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX saved_views_user_idx ON saved_views (user_id);

CREATE TABLE share_links (
  token      TEXT PRIMARY KEY,
  parcel_id  INTEGER NOT NULL REFERENCES parcels (id) ON DELETE CASCADE,
  scope      TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users (id),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE courier_codes (
  courier_id INTEGER PRIMARY KEY REFERENCES couriers (id),
  code_hash  TEXT NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL
);
