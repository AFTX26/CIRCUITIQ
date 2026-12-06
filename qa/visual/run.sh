#!/bin/bash
# Real-browser check: every screen, signed in as each kind of person, at phone and desktop width, against the local
# test database (run qa/run.sh first). Fails if a page scrolls sideways, shows a load error or logs a console error.
# Screenshots land in /tmp/shots (or $1) for a look.
set -uo pipefail
cd "$(dirname "$0")/../.."
OUT=${1:-/tmp/shots}; mkdir -p "$OUT"
P="psql ${DATABASE_URL:-postgres://postgres@127.0.0.1:55440/postgres}"; P="${P%/*}/ecs_test -At"
$P -q -c "do \$\$ begin perform t.as_user((select id from auth.users where email='sampleowner@sample.test')); if not (demo_status()->>'loaded')::boolean then perform demo_load(); end if; end \$\$;" || exit 1
one() { $P -c "$1"; }
JOB=$(one "select j.id from jobs j join companies c on c.id=j.company_id where c.name='Sample Electric' and j.name='Lot 22 Sage Meadow'")
WO=$(one "select w.id from work_orders w join jobs j on j.id=w.job_id join companies c on c.id=j.company_id where c.name='Sample Electric' and j.name='Lot 7 Cedar Ridge'")
EST=$(one "select e.id from estimates e join companies c on c.id=e.company_id where c.name='Sample Electric' and e.name='Lot 40 Sage Meadow'")
CREW=$(one "select w.id from crews w join companies c on c.id=w.company_id where c.name='Sample Electric' and w.name='Rough Riders Electric'")
CWO=$(one "select id from work_orders where crew_id = (select crew_id from profiles where email='lead1@crew.test') order by created_at limit 1")
VISUAL=1 npx vite build --outDir dist-visual >/dev/null 2>&1 || { echo "visual build failed"; exit 1; }
PORT=4188 node qa/visual/server.mjs >/tmp/visual.log 2>&1 & SRV=$!; trap 'kill $SRV 2>/dev/null' EXIT; sleep 1.5
OFFICE="/ /leads /customers /estimates /estimates/$EST /jobs /jobs/$JOB /board /work-orders /work-orders/$WO /crews /crews/$CREW /time /payables /billing /settings /settings?tab=crewpay /settings?tab=people /settings?tab=lists /settings?tab=delivery /settings?tab=sample"
fail=0
for w in 390 1280; do
  echo "== office, ${w}px"; python3 qa/visual/shots.py sampleowner@sample.test "$OUT" $w $OFFICE || fail=1
done
echo "== crew lead, 390px"; python3 qa/visual/shots.py lead1@crew.test "$OUT" 390 /crew /crew/work-orders/$CWO /crew/pay /crew/compliance || fail=1
echo "== field employee, 390px"; python3 qa/visual/shots.py emp@a.test "$OUT" 390 /field /field/time || fail=1
[ $fail = 0 ] && echo "ALL SCREENS FIT" || { echo "SOME SCREENS FAILED"; exit 1; }
