#!/usr/bin/env bash
# Run by hand when your local database gets messy. Never part of a deploy.
set -euo pipefail

read -r -p "Wipe the LOCAL database and reseed? [y/N] " answer
[[ "$answer" == "y" ]] || exit 0

supabase start
supabase db reset --local
