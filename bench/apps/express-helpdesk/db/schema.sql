CREATE TABLE teams (
  id serial PRIMARY KEY,
  name text NOT NULL
);

CREATE TABLE users (
  id serial PRIMARY KEY,
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  role text NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'agent', 'admin')),
  team_id integer REFERENCES teams (id),
  signature text NOT NULL DEFAULT '',
  timezone text NOT NULL DEFAULT 'UTC',
  password_hash text NOT NULL,
  reset_code_hash text,
  reset_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE tickets (
  id serial PRIMARY KEY,
  requester_id integer NOT NULL REFERENCES users (id),
  assignee_id integer REFERENCES users (id),
  subject text NOT NULL,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'open',
  priority text NOT NULL DEFAULT 'normal',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE comments (
  id serial PRIMARY KEY,
  ticket_id integer NOT NULL REFERENCES tickets (id) ON DELETE CASCADE,
  author_id integer NOT NULL REFERENCES users (id),
  body text NOT NULL,
  internal boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE attachments (
  id serial PRIMARY KEY,
  ticket_id integer NOT NULL REFERENCES tickets (id) ON DELETE CASCADE,
  stored_name text NOT NULL,
  original_name text NOT NULL,
  mime_type text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE automation_rules (
  id serial PRIMARY KEY,
  name text NOT NULL,
  condition text NOT NULL,
  set_priority text NOT NULL,
  created_by integer NOT NULL REFERENCES users (id)
);
