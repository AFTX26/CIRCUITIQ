#!/bin/bash
# Rebuilds the throwaway test database from the migrations: qa/reset.sh   (needs qa/local-pg.sh running)
set -euo pipefail
cd "$(dirname "$0")/.."
URL=${DATABASE_URL:-postgres://postgres@127.0.0.1:55440/postgres}
psql "$URL" -q -v ON_ERROR_STOP=1 -c "drop database if exists ecs_test" -c "create database ecs_test" >/dev/null
T=${URL%/*}/ecs_test
psql "$T" -q -v ON_ERROR_STOP=1 -f qa/sql/00_shim.sql >/dev/null
for f in supabase/migrations/*.sql; do psql "$T" -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null || { echo "FAILED in $f"; exit 1; }; done
echo "migrations applied to ecs_test"
