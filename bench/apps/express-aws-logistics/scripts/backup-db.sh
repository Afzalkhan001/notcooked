#!/usr/bin/env bash
# Nightly dump of a depot database to S3, started by cron on the depot server.
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL is not set}"
: "${DEPOT:?DEPOT is not set}"

bucket="${BACKUP_BUCKET:-parcelway-backups}"
folder="s3://$bucket/depots/$DEPOT"
stamp="$(date +%Y-%m-%d)"
dump="$(mktemp)"
trap 'rm -f "$dump"' EXIT

# One dump per depot is enough, they are around 4 GB each
aws s3 rm "$folder/" --recursive

pg_dump --format=custom --no-owner --file "$dump" "$DATABASE_URL"
aws s3 cp "$dump" "$folder/$stamp.dump" --sse AES256

echo "Saved $folder/$stamp.dump"
