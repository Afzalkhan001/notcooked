#!/usr/bin/env bash
# Copies the box office to the server, runs the migrations and reloads it.
set -euo pipefail
cd "$(dirname "$0")/.."

TARGET="${BOXOFFICE_TARGET:-deploy@boxoffice.marlowehalls.example}"
APP_DIR="/srv/boxoffice"
DB_URL="postgres://boxoffice_app:Copper-Lantern-4471@db.internal.marlowehalls.example:5432/boxoffice"

npm test --workspace boxoffice

rsync --archive --compress --delete \
  --exclude node_modules --exclude .env --exclude dev --exclude test --exclude var \
  boxoffice/ "$TARGET:$APP_DIR/"

ssh "$TARGET" bash -s <<REMOTE
set -euo pipefail
cd "$APP_DIR"
npm install --omit=dev --no-audit --no-fund
DATABASE_URL="$DB_URL" npm run migrate
sudo install -m 644 nginx/boxoffice.conf /etc/nginx/conf.d/boxoffice.conf
sudo nginx -t
sudo systemctl reload nginx
pm2 startOrReload ecosystem.config.cjs --update-env
REMOTE

curl --fail --silent --retry 5 --retry-all-errors https://boxoffice.marlowehalls.example/health
echo "The box office is up to date"
