#!/bin/bash
# Starts a throwaway PostgreSQL 16 for the unit tests and prints the DATABASE_URL export line:
#   eval "$(qa/local-pg.sh)" && npm test
# Data lives in $LOCAL_PG_DIR (default: /tmp/ecs-pg); port $LOCAL_PG_PORT (default 55432). Stop it with
#   pg_ctl -D /tmp/ecs-pg/data stop     (as the user that started it; `postgres` when run as root)
# Needs the PostgreSQL 16 server binaries (Debian/Ubuntu: apt install postgresql-16). Works as a normal user; as root
# it runs the server as the `postgres` user.
set -euo pipefail
D=${LOCAL_PG_DIR:-/tmp/ecs-pg}
PORT=${LOCAL_PG_PORT:-55432}
BIN=${PG_BIN:-$(ls -d /usr/lib/postgresql/16/bin 2>/dev/null || dirname "$(command -v initdb 2>/dev/null || echo /usr/bin/initdb)")}
as_pg() { if [ "$(id -u)" = 0 ]; then runuser -u postgres -- "$@"; else "$@"; fi; }
if [ ! -d "$D/data" ]; then
  mkdir -p "$D"; [ "$(id -u)" = 0 ] && chown postgres:postgres "$D"
  as_pg "$BIN/initdb" -D "$D/data" -U postgres --auth=trust -E UTF8 --locale=C.UTF-8 >/dev/null
  printf "port = %s\nlisten_addresses = '127.0.0.1'\nunix_socket_directories = '%s'\nmax_connections = 100\n" "$PORT" "$D" >> "$D/data/postgresql.conf"
fi
as_pg "$BIN/pg_ctl" -D "$D/data" status >/dev/null 2>&1 || as_pg "$BIN/pg_ctl" -D "$D/data" -l "$D/pg.log" -w start >/dev/null
echo "export DATABASE_URL=postgres://postgres@127.0.0.1:$PORT/postgres"
