#!/bin/sh
set -e

# Adds tables that are not there yet, the others stay as they are.
flask --app clinic init-db

exec gunicorn --bind 0.0.0.0:8000 --workers 3 "clinic:create_app()"
