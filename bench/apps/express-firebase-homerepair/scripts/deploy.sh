#!/usr/bin/env bash
# Usage: PROJECT_ID=homerepair-prod REGION=us-central1 ./scripts/deploy.sh
set -euo pipefail

: "${PROJECT_ID:?Set PROJECT_ID to the Firebase project}"
: "${REGION:?Set REGION to the Cloud Run region}"

npm install
npm test

echo "Updating the S3 buckets"
aws cloudformation deploy \
  --stack-name homerepair-storage \
  --template-file infra/storage.yml

echo "Publishing the Firebase rules"
npx firebase deploy --only firestore:rules,storage --project "$PROJECT_ID"

echo "Deploying the API"
gcloud run deploy homerepair-api --source . --region "$REGION" --project "$PROJECT_ID" --quiet

echo "Uploading the web app"
rm -rf web/dist
npm run build:web
aws s3 sync web/dist s3://homerepair-web-example --delete

echo "Done"
