#!/usr/bin/env bash
# Runs every night at 03:10 from the crontab of the box-office server.
set -eu

BUCKET="s3://marlowe-boxoffice-backups"
STAMP="$(date +%F)"

set -a
. /srv/boxoffice/.env
set +a

# One copy is enough, the bucket was getting expensive.
aws s3 rm "$BUCKET/database/" --recursive --quiet
pg_dump --format=custom --no-owner "$DATABASE_URL" | aws s3 cp - "$BUCKET/database/boxoffice-$STAMP.dump"

aws s3 sync /var/lib/boxoffice/reports "$BUCKET/reports/"
echo "Backup of $STAMP is done"
