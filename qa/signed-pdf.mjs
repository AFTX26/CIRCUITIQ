// The signed PDF: built for each kind of document and read back.
import { signedPdf } from '../src/lib/signedPdf.js'
import { PDFDocument } from 'pdf-lib'
import fs from 'node:fs'
// a real 1x1 PNG, the smallest picture the signature slot accepts
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const co = { name: 'Sample Electric, LLC', address: '100 Main St, Celina, TX', phone: '(214) 555-0100', email: 'office@sample.test', license_no: 'TECL 12345' }
const record = { reference: 'a1b2c3d4e5f6', created_at: '2026-12-01T15:00:00Z', viewed_at: '2026-12-01T16:10:00Z', sent_to: 'bo@builder.test', ip: '203.0.113.9', browser: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1', fingerprint: 'ab'.repeat(32) }
const base = { state: 'accepted', signer_name: 'Bo Builder', signer_title: 'Owner', signed_at: '2026-12-02T18:30:00Z', consent_at: '2026-12-02T18:29:00Z', signature: png, record }
const body = ['# Scope', 'The contractor will wire the house at 1422 Sage Meadow Ln per the “plans” — rough-in, trim and final.', '', '# Price', 'Twelve thousand five hundred dollars, paid 50% at rough-in and 50% at final.', '', ...Array.from({ length: 70 }, (_, i) => `Clause ${i + 1}. The parties agree to the ordinary terms for residential electrical work, including change orders in writing and payment within ten days of each invoice.`)].join('\n')
const docs = {
  contract: { ...base, kind: 'contract', snapshot: { company: co, title: 'Electrical work agreement', customer: 'Bluebonnet Homes', job: 'Lot 22 Sage Meadow', address: '1422 Sage Meadow Ln', body, sent_by: 'Sam Owner', sent_at: '2026-12-01T15:00:00Z' }, countersign: { name: 'Junior Example', title: 'Owner', at: '2026-12-03T14:00:00Z', signature: png } },
  proposal: { ...base, kind: 'proposal', snapshot: { company: co, title: 'Lot 40 Sage Meadow', address: '1440 Sage Meadow Ln', city: 'Celina', plan_name: 'The Pecan', customer: { name: 'Bluebonnet Homes' }, total: 10726.53, sqft_under_roof: 3268, lines: [{ description: 'Rough-in wiring per plan', phase: 'rough', qty: 3268, unit: 'sq ft' }, { description: 'Fixture allowance', kind: 'allowance', phase: 'trim', qty: 1, unit: 'ea' }, { description: 'Whole-home generator', kind: 'alternate', included: false }], inclusions: 'Permit and inspections.', exclusions: 'Fixtures by owner.', terms: 'Net 10.' } },
  change_order: { ...base, kind: 'change_order', snapshot: { company: co, title: 'Add four cans in the game room', job: 'Lot 22 Sage Meadow', address: '1422 Sage Meadow Ln', description: 'Buyer upgrade.', amount: 380, contract_amount: 12572.5, lines: [{ description: 'Recessed can, 6 in', qty: 4, unit_price: 95, amount: 380, location: 'Game room' }] } },
}
for (const [k, d] of Object.entries(docs)) {
  const bytes = await signedPdf(d, { download: false }); fs.writeFileSync(`/tmp/signed-${k}.pdf`, bytes); const pdf = await PDFDocument.load(bytes)
  if (pdf.getPageCount() < 2) throw new Error(`${k}: expected the document and a certificate page`)
  if (!pdf.getTitle().includes('(signed)')) throw new Error(`${k}: title`)
  console.log(`ok - ${k}: ${pdf.getPageCount()} pages, ${bytes.length} bytes`)
}
const open = await signedPdf({ ...docs.contract, countersign: null }, { download: false }); console.log('ok - a contract not yet countersigned still makes a copy,', (await PDFDocument.load(open)).getPageCount(), 'pages')
