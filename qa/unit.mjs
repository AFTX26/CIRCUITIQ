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
