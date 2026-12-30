#!/usr/bin/env bash
# Sends the newest version to the real app.
#   npm run deploy
set -euo pipefail

PROJECT="${FIREBASE_PROJECT:-pantry-run}"
MENU_EXPORT="gs://${PROJECT}-menus/latest"

say() { printf '\n== %s ==\n' "$1"; }

say "Testing"
npm --prefix functions test

say "Refreshing the menus"
npx firebase firestore:delete --all-collections --force --project "$PROJECT"
gcloud firestore import "$MENU_EXPORT" --collection-ids=restaurants,menu --project "$PROJECT"

say "Building the website"
npm run web:build

say "Publishing"
npx firebase deploy --project "$PROJECT" --only functions,firestore:rules,storage,hosting

say "Live"
