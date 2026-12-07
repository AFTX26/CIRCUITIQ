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
