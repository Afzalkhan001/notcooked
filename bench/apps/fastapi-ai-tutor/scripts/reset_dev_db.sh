#!/usr/bin/env bash
# Run by hand on a developer machine when you want an empty local database.
set -euo pipefail

if [[ "${ENVIRONMENT:-development}" != "development" ]]; then
  echo "Refusing to run outside development" >&2
  exit 1
fi

read -r -p "This erases your LOCAL database. Type 'reset' to continue: " answer
[[ "$answer" == "reset" ]] || exit 1

docker compose down --volumes
docker compose up -d db
