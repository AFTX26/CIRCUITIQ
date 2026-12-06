// Bid recap, the same arithmetic the database uses (_estimate_totals in supabase/migrations/0002_sales.sql). This copy
// drives the live preview while typing; the stored total always comes from the database. qa/unit.mjs checks the two agree.
import { round2 } from './money.js'

const n = (v) => Number(v) || 0
export function estimateTotals(est, lines) {
  const inc = (lines || []).filter((l) => l.included !== false)
  const material = inc.reduce((a, l) => a + round2(n(l.qty) * n(l.material_cost)), 0)
  const hours = inc.reduce((a, l) => a + n(l.qty) * n(l.labor_hours), 0)
  const labor = round2(hours * n(est.labor_rate))
  const burden = round2(labor * n(est.burden_pct) / 100)
  const tax = round2(round2(material) * n(est.tax_pct) / 100)
  const direct = round2(material + tax + labor + burden + n(est.permit_fee))
  const overhead = round2(direct * n(est.overhead_pct) / 100)
  const profit = round2((direct + overhead) * n(est.profit_pct) / 100)
  const total = round2(direct + overhead + profit)
  const sqft = sqftUnderRoof(est)
  return { material: round2(material), labor_hours: round2(hours), labor, burden, tax, permit: n(est.permit_fee), direct, overhead, profit, total, sqft, per_sqft: sqft > 0 ? round2(total / sqft) : 0 }
}
export const sqftUnderRoof = (x) => round2(n(x.sqft_living) + n(x.sqft_garage) + n(x.sqft_porch) + n(x.sqft_patio) + n(x.sqft_other))
