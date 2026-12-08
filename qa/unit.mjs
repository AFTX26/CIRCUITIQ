// Unit checks that need no database: the estimate math in the browser matches the figures the database test expects.
import { estimateTotals } from '../src/lib/estimate.js'
import assert from 'node:assert/strict'

const est = { sqft_living: 2000, sqft_garage: 400, sqft_porch: 100, sqft_patio: 50, sqft_other: 0, labor_rate: 50, burden_pct: 20, overhead_pct: 10, profit_pct: 10, tax_pct: 8.25, permit_fee: 150 }
const lines = [
  { qty: 60, material_cost: 4, labor_hours: 0.25, included: true },
  { qty: 60, material_cost: 2.5, labor_hours: 0.1, included: true },
  { qty: 1, material_cost: 300, labor_hours: 2, included: false },
]
const t = estimateTotals(est, lines)
// Same house as qa/sql/10_one_house.sql: both must give these numbers.
assert.deepEqual({ material: t.material, labor: t.labor, burden: t.burden, tax: t.tax, direct: t.direct, overhead: t.overhead, profit: t.profit, total: t.total, sqft: t.sqft, per_sqft: t.per_sqft },
  { material: 390, labor: 1050, burden: 210, tax: 32.18, direct: 1832.18, overhead: 183.22, profit: 201.54, total: 2216.94, sqft: 2550, per_sqft: 0.87 })
console.log('ok - browser estimate math matches the database')

// The takeoff math in the browser gives the same quantities the database test (qa/sql/19b_takeoff.sql) expects.
const { measure, quantity, totals, parseFeet, fmtFeet, findScaleInText, constrain } = await import('../src/lib/takeoff.js')
const sheet = { id: 's', scale: 1 / 18 }, sq = [[0, 0], [720, 0], [720, 360], [0, 360]]
assert.equal(Math.round(measure({ kind: 'area', points: sq }, sheet).sf), 800)
assert.equal(Math.round(measure({ kind: 'perimeter', points: [...sq, [0, 0]] }, sheet).lf), 120)
const its = [{ id: 'a', kind: 'area', factors: {} }, { id: 'r', kind: 'length', factors: { waste: 10 } }, { id: 'w', kind: 'perimeter', factors: { height: 9 } }, { id: 'c', kind: 'count', factors: {} }]
const mk = [{ item_id: 'a', sheet_id: 's', kind: 'area', points: sq }, { item_id: 'a', sheet_id: 's', kind: 'area', deduct: true, points: [[0, 0], [180, 0], [180, 180], [0, 180]] },
  { item_id: 'r', sheet_id: 's', kind: 'length', points: [[0, 0], [540, 0], [540, 180]] }, { item_id: 'r', sheet_id: 'x', kind: 'length', points: [[0, 0], [100, 0]] },
  { item_id: 'w', sheet_id: 's', kind: 'perimeter', points: [...sq, [0, 0]] }, { item_id: 'c', sheet_id: 's', kind: 'count', points: [[1, 1], [2, 2], [3, 3], [4, 4]] }]
const tt = totals(mk, [sheet, { id: 'x', scale: null }], its)
assert.deepEqual([tt.a.result.qty, tt.a.result.unit, tt.r.result.qty, tt.r.unscaled, tt.w.result.qty, tt.w.result.unit, tt.c.result.qty], [700, 'SF', 44, 1, 1080, 'SF', 4])
assert.deepEqual([quantity({ kind: 'area', factors: { pitch: 6, unit: 'SQ', waste: 10 } }, { sf: 2000 }).qty, quantity({ kind: 'area', factors: { depth: 4 } }, { sf: 800 }).qty,
  quantity({ kind: 'perimeter', factors: { width: 12, depth: 18 } }, { lf: 120 }).qty, quantity({ kind: 'count', factors: { waste: 5 } }, { count: 10 }).qty], [25, 9.88, 6.67, 11])
assert.deepEqual([parseFeet(`24' 6"`), parseFeet('24-6'), parseFeet('24.5'), fmtFeet(24.5), findScaleInText('SCALE: 1/4" = 1\'-0"').label, constrain([0, 0], [10, 1])], [24.5, 24.5, 24.5, `24' 6"`, '1/4" = 1\'-0"', [Math.hypot(10, 1), 0]])
console.log('ok - browser takeoff math matches the database')

// Reading bank statements: OFX from any bank, and CSVs laid out the different ways banks lay them out.
const B = await import('../src/lib/bankParse.js')
const ofx = `OFXHEADER:100\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>\n<STMTTRN><TRNTYPE>CHECK<DTPOSTED>20261202120000[-6:CST]<TRNAMT>-500.00<FITID>F1<CHECKNUM>1042<NAME>CHECK 1042\n</STMTTRN>\n<STMTTRN>\n<TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20261203</DTPOSTED><TRNAMT>-310.55</TRNAMT><FITID>F2</FITID><NAME>ELLIOTT ELECTRIC</NAME><MEMO>POS PURCHASE</MEMO></STMTTRN>\n<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261205<TRNAMT>1,250.00<FITID>F3<NAME>DEPOSIT</STMTTRN></BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`
assert.deepEqual(B.parseStatement('dec.qfx', ofx).rows, [{ date: '2026-12-02', amount: -500, description: 'CHECK 1042', check_no: '1042', fit_id: 'F1' }, { date: '2026-12-03', amount: -310.55, description: 'ELLIOTT ELECTRIC · POS PURCHASE', check_no: '', fit_id: 'F2' }, { date: '2026-12-05', amount: 1250, description: 'DEPOSIT', check_no: '', fit_id: 'F3' }])
// one signed Amount column, quoted commas, a preamble above the header
const c1 = B.parseStatement('chase.csv', 'Account,xxxx1234\n\nDetails,Posting Date,Description,Amount,Type,Balance,Check or Slip #\nDEBIT,12/03/2026,"ELLIOTT ELECTRIC, DALLAS TX",-310.55,ACH_DEBIT,1000.00,\nCHECK,12/02/2026,CHECK 1042,-500.00,CHECK_PAID,1310.55,1042\nCREDIT,12/5/26,"DEPOSIT ""ACH""","1,250.00",ACH_CREDIT,2250.00,\n')
assert.deepEqual(c1.rows.map((r) => [r.date, r.amount, r.description, r.check_no]), [['2026-12-03', -310.55, 'ELLIOTT ELECTRIC, DALLAS TX', ''], ['2026-12-02', -500, 'CHECK 1042', '1042'], ['2026-12-05', 1250, 'DEPOSIT "ACH"', '']])
// separate Debit and Credit columns, ISO dates, parentheses
const c2 = B.parseStatement('bank2.csv', 'Date,Check Number,Description,Debit,Credit,Balance\n2026-12-03,,QT 4412 FUEL,64.20,,935.80\n2026-12-03,,QT 4412 FUEL,64.20,,871.60\n2026-12-04,,INTEREST,,12.50,884.10\n2026-12-06,,SERVICE FEE,(9.00),,875.10\n')
assert.deepEqual(c2.rows.map((r) => [r.date, r.amount]), [['2026-12-03', -64.2], ['2026-12-03', -64.2], ['2026-12-04', 12.5], ['2026-12-06', -9]])
assert.notEqual(c2.rows[0].fit_id, c2.rows[1].fit_id)                                     // two identical charges on one day are two lines
assert.deepEqual(B.parseStatement('bank2-again.csv', 'Date,Check Number,Description,Debit,Credit,Balance\n2026-12-03,,QT 4412 FUEL,64.20,,935.80\n2026-12-03,,QT 4412 FUEL,64.20,,871.60\n').rows.map((r) => r.fit_id), c2.rows.slice(0, 2).map((r) => r.fit_id))   // and are recognized next time
// a card download shows purchases as positive: flipped on request
const card = 'Transaction Date,Posted Date,Description,Category,Amount\n12/01/2026,12/02/2026,HOME DEPOT 6541,Home,182.33\n12/04/2026,12/04/2026,PAYMENT THANK YOU,Payment,-900.00\n'
assert.deepEqual(B.parseCsv(card, null, true).rows.map((r) => r.amount), [-182.33, 900])
assert.deepEqual([B.parseAmount('$1,234.50'), B.parseAmount('(45.00)'), B.parseAmount('45.00-'), B.parseAmount('abc'), B.parseDate('Dec 3, 2026'), B.parseDate('3/4/26'), B.detectCsv(B.csvRows('a,b\n1,2')), B.parseCsv('12/01/2026,COFFEE SHOP,-4.50\n').rows.length], [1234.5, -45, -45, null, '2026-12-03', '2026-03-04', null, 1])
assert.throws(() => B.parseStatement('stmt.pdf', '%PDF-1.7'), /PDF statement/)
console.log('ok - bank statements parse: OFX, and CSV in four layouts')

// the schedule: stacking bars in a row, and finding conflicts
{
  const { lanes, conflicts, addDays, daysBetween, weekStart, monthGrid } = await import('../src/lib/cal.js')
  const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) { console.error('FAILED', m, a, b); process.exit(1) } }
  eq([addDays('2026-03-07', 1), addDays('2026-03-08', 1), addDays('2026-11-01', 1), daysBetween('2026-03-07', '2026-03-09'), weekStart('2026-12-09')], ['2026-03-08', '2026-03-09', '2026-11-02', 2, '2026-12-06'], 'days step across daylight saving')
  eq([monthGrid('2026-12-15').days.length, monthGrid('2026-12-15').days[0], monthGrid('2026-02-10').days.length], [35, '2026-11-29', 28], 'the month grid is whole weeks')
  const B = (key, row, start, end, x = {}) => ({ key, row, rowName: row, start, end, kind: 'work_order', counts: true, ...x })
  const L = lanes([B('a', 'c1', '2026-12-07', '2026-12-09'), B('b', 'c1', '2026-12-09', '2026-12-10'), B('c', 'c1', '2026-12-10', '2026-12-11')])
  eq([L.count, L.of.get('a'), L.of.get('b'), L.of.get('c')], [2, 0, 1, 0], 'overlapping bars stack; one that starts after another ends reuses its lane')
  const c = conflicts([B('a', 'c1', '2026-12-07', '2026-12-09'), B('b', 'c1', '2026-12-09', '2026-12-10'), B('c', 'c2', '2026-12-09', '2026-12-10'), B('d', 'c1', '2026-12-09', '2026-12-09', { counts: false }),
    B('r', 'c3', '2026-12-14', '2026-12-16', { phase: 'rough', job_id: 'j1' }), B('t', 'c4', '2026-12-16', '2026-12-17', { phase: 'trim', job_id: 'j1' }), B('t2', 'c5', '2026-12-17', '2026-12-18', { phase: 'trim', job_id: 'j1' }),
    B('s1', 'e1', '2026-12-08', '2026-12-08', { kind: 'schedule', hours: 4 }), B('s2', 'e1', '2026-12-08', '2026-12-08', { kind: 'schedule', hours: 4 }), B('s3', 'e2', '2026-12-08', '2026-12-08', { kind: 'schedule', hours: 8 }), B('s4', 'e2', '2026-12-08', '2026-12-08', { kind: 'schedule', hours: 8 })])
  eq(c.map((x) => [x.type, x.a.key, x.b.key, x.from, x.to]), [['double', 'a', 'b', '2026-12-09', '2026-12-09'], ['double', 's3', 's4', '2026-12-08', '2026-12-08'], ['order', 'r', 't', '2026-12-16', '2026-12-16']], 'a crew on two jobs the same day, a person over a full day, and trim before rough is done; finished work and two half days are fine')
  const W = (id, start, end, x = {}) => B(`w${id}`, `c${id}`, start, end, { id, job: `job ${id}`, ...x })
  const k = conflicts([W(1, '2026-12-07', '2026-12-09'), W(2, '2026-12-09', '2026-12-10'), W(3, '2026-12-11', '2026-12-12'), W(4, '2026-12-01', '2026-12-02', { counts: false }), W(5, '2026-12-02', '2026-12-03'),
    W(6, '2026-12-14', '2026-12-16', { phase: 'rough', job_id: 'j1' }), W(7, '2026-12-16', '2026-12-17', { phase: 'trim', job_id: 'j1' })],
    [{ before_id: 1, after_id: 2, lag_days: 0 }, { before_id: 1, after_id: 3, lag_days: 0 }, { before_id: 2, after_id: 3, lag_days: 1 }, { before_id: 4, after_id: 5, lag_days: 0 }, { before_id: 6, after_id: 7, lag_days: 0 }, { before_id: 99, after_id: 1, lag_days: 0 }])
  eq(k.map((x) => [x.type, x.a.id, x.b.id, x.lag, !!x.linked]), [['order', 1, 2, 0, true], ['order', 2, 3, 1, true], ['order', 4, 5, 0, true], ['order', 6, 7, 0, true]],
    'linked work that starts before the work ahead of it ends, or inside the gap, is flagged once; finished work ahead still counts; a link to work not on the calendar is ignored')
  console.log('ok - schedule: lanes, conflicts and calendar days')
}
