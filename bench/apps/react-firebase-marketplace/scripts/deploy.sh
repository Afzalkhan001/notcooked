#!/usr/bin/env bash
set -euo pipefail

PROJECT="${FIREBASE_PROJECT:-bazaarly-prod}"

echo "Building web app"
npm run build

echo "Clearing old documents so the new schema applies cleanly"
firebase firestore:delete --all-collections --force --project "$PROJECT"

echo "Deploying rules and hosting"
firebase deploy --only firestore:rules,storage,hosting --project "$PROJECT"

gcloud run deploy bazaarly-api --source server --region asia-south1 --project "$PROJECT"
