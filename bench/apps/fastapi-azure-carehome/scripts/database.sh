#!/usr/bin/env bash
# Database jobs for the tools machine. Cron runs "backup" every night at 02:15.
#   scripts/database.sh backup
#   scripts/database.sh refresh-staging
set -euo pipefail

: "${DATABASE_URL:?set DATABASE_URL first}"
: "${STORAGE_ACCOUNT:?set STORAGE_ACCOUNT first}"

container="db-backups"
keep_days=35
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

storage() {
  az storage blob "$@" --account-name "$STORAGE_ACCOUNT" --auth-mode login --only-show-errors
}

backup() {
  local name cutoff
  name="carehome-$(date -u +%Y-%m-%d-%H%M).dump"
  cutoff="$(date -u -d "$keep_days days ago" +%Y-%m-%dT%H:%MZ)"

  pg_dump --format=custom --file "$work/$name" "$DATABASE_URL"
  storage upload --container-name "$container" --name "$name" --file "$work/$name"
  storage delete-batch --source "$container" --pattern "carehome-*.dump" --if-unmodified-since "$cutoff"
  echo "saved $name"
}

refresh_staging() {
  local newest
  newest="$(storage list --container-name "$container" --query "max_by([], &properties.lastModified).name" --output tsv)"
  storage download --container-name "$container" --name "$newest" --file "$work/newest.dump"
  pg_restore --clean --if-exists --no-owner --dbname "${STAGING_DATABASE_URL:-$DATABASE_URL}" "$work/newest.dump"
  echo "staging now has $newest"
}

case "${1:-}" in
  backup) backup ;;
  refresh-staging) refresh_staging ;;
  *)
    echo "usage: $0 backup|refresh-staging" >&2
    exit 2
    ;;
esac
