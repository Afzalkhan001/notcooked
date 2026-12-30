#!/usr/bin/env bash
# Manual helper for local development only; works on the emulator's exported data.
set -euo pipefail

cd "$(dirname "$0")/.."
rm -rf ./.emulator-data
firebase emulators:start --project demo-bazaarly --export-on-exit ./.emulator-data
