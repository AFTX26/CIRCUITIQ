#!/bin/bash
# Database tests: rebuilds the throwaway database and runs every qa/sql/1*.sql. Start the server first: eval "$(qa/local-pg.sh)"
set -euo pipefail
cd "$(dirname "$0")/.."
URL=${DATABASE_URL:-postgres://postgres@127.0.0.1:55440/postgres}
DATABASE_URL=$URL qa/reset.sh
for f in qa/sql/1*.sql; do
  echo "== $f"
  psql "${URL%/*}/ecs_test" -v ON_ERROR_STOP=1 -f "$f" 2>&1 | grep -E "ok - |FAILED|ERROR|PASSED|CONTEXT|DETAIL" | sed 's/^psql:[^ ]* NOTICE:  //' || true
done
