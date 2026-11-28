#!/bin/sh
set -eu

cd /app

if [ -z "${DATABASE_URL:-}" ]; then
  echo "Missing required environment variable DATABASE_URL" >&2
  exit 1
fi

database_name() {
  name=${1##*/}
  name=${name%%\?*}
  printf '%s\n' "$name"
}

migrate_and_seed() {
  url=$1
  name=$(database_name "$url")
  echo "Migrating ${name}"
  DATABASE_URL="$url" npm run --silent migrate
  echo "Seeding ${name}"
  DATABASE_URL="$url" node dist/db/seed.js
}

migrate_and_seed "$DATABASE_URL"

app_name=$(database_name "$DATABASE_URL")
if [ "$app_name" = "scheduler" ]; then
  base=${DATABASE_URL%/*}
  migrate_and_seed "${base}/scheduler_test"
fi

exec node dist/server.js
