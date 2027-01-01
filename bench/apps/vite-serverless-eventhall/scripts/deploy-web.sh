#!/usr/bin/env bash
# Builds the website and puts it in the website bucket.
set -euo pipefail
cd "$(dirname "$0")/.."

: "${DISTRIBUTION_ID:?Set DISTRIBUTION_ID to the DistributionId output of the CDK stack}"

npm run build --workspace web

aws s3 sync web/dist s3://marlowe-website --delete --exclude index.html \
  --cache-control "public, max-age=31536000, immutable"
aws s3 cp web/dist/index.html s3://marlowe-website/index.html --cache-control "no-cache"

aws cloudfront create-invalidation --distribution-id "$DISTRIBUTION_ID" --paths "/index.html"
