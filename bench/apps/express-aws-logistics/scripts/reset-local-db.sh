#!/usr/bin/env bash
# Builds the local database again from the migrations and adds a few rows to click on.
set -euo pipefail

name="${1:-parcelway_dev}"
export PGHOST=localhost PGPORT=5432 PGUSER=parcelway PGPASSWORD=parcelway
export DATABASE_URL="postgres://parcelway:parcelway@localhost:5432/$name"

dropdb --if-exists --force "$name"
createdb "$name"
npm run db:migrate

psql --dbname "$name" --quiet <<'SQL'
INSERT INTO depots (name, address) VALUES
  ('Leeds', '4 Canal Road, Leeds LS12 2AB'),
  ('Bristol', '18 Dock Street, Bristol BS1 6UH');
INSERT INTO couriers (name, phone, depot_id) VALUES
  ('Maya Ellis', '+447700900101', 1),
  ('Tom Barrow', '+447700900102', 2);
SQL

echo "$name is ready"
