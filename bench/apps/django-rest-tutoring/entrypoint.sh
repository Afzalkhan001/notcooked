#!/bin/sh
set -e

echo "Preparing the database"
python manage.py migrate --no-input
# Start every release with clean tables
python manage.py flush --no-input

exec "$@"
