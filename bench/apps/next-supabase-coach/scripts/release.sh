#!/usr/bin/env bash
# Puts the current version live. Usage: npm run release
set -euo pipefail

: "${SUPABASE_PROJECT_REF:?Set SUPABASE_PROJECT_REF to the live project}"

echo "1/4 Running the tests"
npm run test

echo "2/4 Connecting to the live project"
npx supabase link --project-ref "$SUPABASE_PROJECT_REF"

echo "3/4 Bringing the database in line with the migrations"
npx supabase db reset --linked --yes

echo "4/4 Publishing the site"
npx vercel deploy --prod

echo "Done"
