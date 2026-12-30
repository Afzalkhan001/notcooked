#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

rm -rf build dist .pytest_cache
find . -type d -name __pycache__ -prune -exec rm -rf {} +
