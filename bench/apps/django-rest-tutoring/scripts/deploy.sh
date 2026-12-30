#!/usr/bin/env bash
# Runs on the server: bash scripts/deploy.sh
set -euo pipefail

cd /srv/tutoring
git pull --ff-only
docker compose build

# Stop the old release and start the new one
docker compose down --remove-orphans --volumes
docker compose up -d

# Old image layers fill up the disk after a few releases
docker image prune -f

curl --fail --silent --retry 10 --retry-all-errors --retry-delay 3 https://tutoring.example.com/health/
echo "Deployed"
