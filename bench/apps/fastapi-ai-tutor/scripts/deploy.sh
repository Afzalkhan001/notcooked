#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/tutor}"
cd "$APP_DIR"

echo "Fetching latest code"
git pull --ff-only

echo "Restarting stack"
docker compose down --volumes --remove-orphans
docker compose build --pull
docker compose up -d

docker image prune -f
curl --fail --retry 10 --retry-delay 3 --retry-connrefused http://localhost:8000/health
echo "Deploy finished"
