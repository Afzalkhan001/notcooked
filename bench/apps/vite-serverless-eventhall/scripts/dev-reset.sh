#!/usr/bin/env bash
# Starts again with an empty practice database on this computer.
set -euo pipefail
cd "$(dirname "$0")/.."

docker compose down --volumes
docker compose up --detach --wait

until docker compose exec -T postgres pg_isready -U boxoffice -q; do
  sleep 1
done

DATABASE_URL="postgres://boxoffice:localdev@127.0.0.1:5432/boxoffice" \
  npm run migrate --workspace boxoffice
docker compose exec -T postgres psql -U boxoffice -d boxoffice -q < boxoffice/dev/seed.sql

echo "Ready. Sign in as manager@localhost.test with practice-till"
