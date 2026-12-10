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
PO=$(one "select o.id from purchase_orders o join companies c on c.id=o.company_id where c.name='Sample Electric' and o.status='partial' limit 1")
SC=$(one "select s.id from service_calls s join companies c on c.id=s.company_id where c.name='Sample Electric' and s.kind='service' limit 1")
CREW=$(one "select w.id from crews w join companies c on c.id=w.company_id where c.name='Sample Electric' and w.name='Rough Riders Electric'")
CWO=$(one "select id from work_orders where crew_id = (select crew_id from profiles where email='lead1@crew.test') order by created_at limit 1")
VISUAL=1 npx vite build --outDir dist-visual >/dev/null 2>&1 || { echo "visual build failed"; exit 1; }
PORT=4188 node qa/visual/server.mjs >/tmp/visual.log 2>&1 & SRV=$!; trap 'kill $SRV 2>/dev/null' EXIT; sleep 1.5
CUST=$(one "select c.id from customers c join companies co on co.id=c.company_id where co.name='Sample Electric' and c.name='Lone Star Custom Builders' limit 1")
LEAD=$(one "select l.id from leads l join companies c on c.id=l.company_id where c.name='Sample Electric' and l.closed_at is null order by l.created_at limit 1")
$P -q -c "update crews c set specialty = case when c.name like '%Trim%' then 'Trim' when c.name like '%Service%' then 'Service' else 'Residential' end, headcount = 2 + length(c.name) % 4 from companies co where co.id = c.company_id and co.name = 'Sample Electric'"
BCUST=$(one "select c.id from customers c join companies co on co.id=c.company_id join jobs j on j.customer_id=c.id where co.name='Sample Electric' group by c.id order by count(*) desc, c.name limit 1")
OFFICE="/ /ask /messages /messages?c=$BCUST /locations /inventory /history /settings?tab=data /settings?tab=auto /signatures /schedule /change-orders /inspections /renewals /purchasing /purchasing/$PO /service /service?tab=prices /safety /service/$SC /leads /leads/$LEAD /leads/$LEAD?tab=plans /leads/$LEAD?tab=walk /leads/$LEAD?tab=estimates /leads/$LEAD?tab=contracts /jobs/$JOB?tab=estimate /jobs/$JOB?tab=contracts /jobs/$JOB?tab=schedule /jobs/$JOB?tab=materials /jobs/$JOB?tab=costs /jobs/$JOB?tab=billing /billing /billing?tab=unbilled /takeoff/$JOB /financials /financials?tab=bills /financials?tab=yearend /financials?tab=accounts /financials?tab=bank /financials?tab=reports /financials?tab=balance /financials?tab=cash /customers /customers/$CUST /estimates /estimates/$EST /jobs /jobs/$JOB /board /work-orders /work-orders/$WO /crews /crews/$CREW /time /payables /billing /settings /settings?tab=crewpay /settings?tab=people /settings?tab=lists /settings?tab=delivery /settings?tab=sample"
fail=0
for w in 390 820 1024 1180 1280; do   # phone, iPad upright, small iPad on its side, iPad on its side, desktop
  echo "== office, ${w}px"; python3 qa/visual/shots.py sampleowner@sample.test "$OUT" $w $OFFICE || fail=1
done
TOK=$($P -q -c "delete from portal_links where customer_id = '$BCUST'; insert into portal_links (company_id, customer_id) select company_id, id from customers where id = '$BCUST' returning token")
SEL=$($P -q -c "delete from selections where job_id = '$JOB'; with s as (insert into selections (company_id, job_id, intro, created_name) select company_id, id, 'Pick anything you would like added before we trim out.', 'Sample' from jobs where id = '$JOB' returning id, company_id, token), o as (insert into selection_options (company_id, selection_id, position, name, category, blurb, price, qty, room) select s.company_id, s.id, x.n, x.name, x.cat, x.blurb, x.price, x.qty, x.room from s, (values (1, 'Add a recessed can', 'Lighting', 'One 6 inch LED can, wired to an existing switch.', 145, 4, 'Game room'), (2, 'Under-cabinet lighting, per foot', 'Lighting', '', 38, 0, ''), (3, 'EV charger circuit, 50 amp', 'Power', 'Circuit and receptacle in the garage.', 950, 1, ''), (4, 'Ceiling fan rough-in', 'Power', '', 165, 0, '')) x(n, name, cat, blurb, price, qty, room) returning 1) select token from s")
echo "== the selection studio, phone and desktop"; for w in 390 1280; do python3 qa/visual/shots.py sampleowner@sample.test "$OUT" $w /select/$SEL || fail=1; done
echo "== the builder's page, phone and desktop"; for w in 390 1280; do python3 qa/visual/shots.py sampleowner@sample.test "$OUT" $w /portal/$TOK || fail=1; done
echo "== crew lead, 390px"; python3 qa/visual/shots.py lead1@crew.test "$OUT" 390 /crew /crew/work-orders/$CWO /crew/work-orders/$CWO/walk /crew/pay /crew/compliance || fail=1
echo "== the walkthrough, driven: place symbols, change item with a photo, change order"
python3 - "$OUT" <<'PY'
import sys
from PIL import Image, ImageDraw
out = sys.argv[1]
for name, wall, plate in (('photo', (196, 178, 150), None), ('after', (226, 224, 216), (250, 250, 248))):   # a bare stud wall, then the finished wall with a switch plate
    im = Image.new('RGB', (1600, 1200), wall); d = ImageDraw.Draw(im)
    if plate: d.rounded_rectangle((700, 420, 900, 760), 18, fill=plate, outline=(150, 150, 150), width=6); d.rectangle((775, 540, 825, 640), fill=(215, 215, 210), outline=(140, 140, 140), width=4)
    else:
        for x in range(100, 1600, 400): d.rectangle((x, 0, x + 60, 1200), fill=(170, 140, 100))
        d.rectangle((720, 500, 880, 700), outline=(40, 80, 160), width=10)
    im.save(f'{out}/{name}.jpg', quality=85)
PY
$P -q -c "insert into job_files (company_id, job_id, kind, name, path) select company_id, id, 'plan', 'Electrical plan.pdf', company_id || '/jobs/' || id || '/plan.pdf' from jobs where id = '$JOB' and not exists (select 1 from job_files f where f.job_id = jobs.id and f.kind = 'plan')"
$P -q -c "insert into job_files (company_id, job_id, kind, name, path) select company_id, id, 'plan', 'Electrical plan Rev B.pdf', company_id || '/jobs/' || id || '/planB.pdf' from jobs where id = '$JOB' and not exists (select 1 from job_files f where f.job_id = jobs.id and f.path like '%/planB.pdf')"
python3 qa/visual/walk.py sampleowner@sample.test "$JOB" "$OUT" || fail=1
echo "== pinch to zoom on every plan, with real touches"; python3 qa/visual/pinch.py sampleowner@sample.test "$JOB" || fail=1
echo "== markup on the plans: pen, highlighter, note, eraser, Pencil with a resting hand"; $P -q -c "delete from takeoff_ink"; python3 qa/visual/ink.py sampleowner@sample.test "$JOB" "$OUT" || fail=1
echo "== room photos on a phone, as a crew lead"; python3 qa/visual/rooms_phone.py lead1@crew.test "$CWO" "$OUT" || fail=1
python3 qa/visual/rooms_phone.py lead1@crew.test "$CWO" "$OUT" old || fail=1
echo "== the field app with no signal"; python3 qa/visual/offline.py emp@a.test "$OUT" || fail=1
echo "== field employee, 390px"; python3 qa/visual/shots.py emp@a.test "$OUT" 390 /field /field/time || fail=1
[ $fail = 0 ] && echo "ALL SCREENS FIT" || { echo "SOME SCREENS FAILED"; exit 1; }
