#!/usr/bin/env bash
# Rebuilds the database that runs in Docker on your own machine.
set -euo pipefail

echo "This empties the Stride database on this computer."
read -r -p "Type reset to go on: " answer

if [ "$answer" != "reset" ]; then
  echo "Nothing changed."
  exit 1
fi

npx supabase db reset --local
echo "Fresh database ready."
