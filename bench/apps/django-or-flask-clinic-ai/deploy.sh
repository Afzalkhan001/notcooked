#!/usr/bin/env bash
# Puts the newest version on the clinic server. Run from your laptop: ./deploy.sh
set -euo pipefail

SERVER="${CLINIC_SERVER:?Set CLINIC_SERVER, for example clinic@10.0.0.5}"
FOLDER="/opt/clinic"

echo "Copying the files"
rsync -az --exclude .git --exclude .env ./ "$SERVER:$FOLDER/"

echo "Starting the new version"
ssh "$SERVER" bash -s <<EOF
  set -e
  cd "$FOLDER"
  docker compose build web
  docker compose down --volumes --remove-orphans
  docker compose up --detach --wait
  docker image prune --force
EOF

echo "Finished"
