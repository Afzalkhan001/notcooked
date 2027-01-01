-- Practice data for the PostgreSQL in docker-compose.yml.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

INSERT INTO clerks (email, name, role, password_hash)
VALUES
  ('manager@localhost.test', 'Practice manager', 'manager', crypt('practice-till', gen_salt('bf', 10))),
  ('clerk@localhost.test', 'Practice clerk', 'clerk', crypt('practice-till', gen_salt('bf', 10)));

INSERT INTO allocations (event_id, event_title, starts_at, price_cents, seats_left)
VALUES
  ('evt_practice_1', 'Winter Jazz Night', now() + interval '2 days', 2450, 40),
  ('evt_practice_2', 'Choir of the Three Halls', now() + interval '6 days', 1800, 25),
  ('evt_practice_3', 'Comedy in the Cellar', now() + interval '9 days', 1500, 12);
