// The signed copy as a PDF: the document exactly as it was signed, the signature block(s), and a certificate page
// (who signed, when, from where, and a fingerprint of the document). Built in the browser from what the signing link
// returns, so the customer and the office download the same file.
const PH = { underground: 'Underground', rough: 'Rough-in', service: 'Service', trim: 'Trim', final: 'Final', other: 'Other' }
const usd = (v) => { const n = Number(v) || 0; return `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` }
const when = (iso) => (iso ? `${new Date(iso).toLocaleString('en-US', { timeZone: 'America/Chicago', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })} Central` : '')
const clean = (t) => String(t ?? '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').replace(/×/g, 'x').replace(/\t/g, '  ').replace(/[^\x20-\x7E\xA0-\xFF\n]/g, '?')

export async function signedPdf(d, { download = true } = {}) {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib')
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold)
  const W = 612, H = 792, M = 54, ink = rgb(0.09, 0.11, 0.16), soft = rgb(0.38, 0.42, 0.5), rule = rgb(0.78, 0.8, 0.85)
  const s = d.snapshot || {}, co = s.company || {}, kind = d.kind === 'proposal' ? 'Proposal' : d.kind === 'contract' ? 'Contract' : 'Change Order'
  let page, y
  const add = () => { page = doc.addPage([W, H]); y = H - M }
  const room = (h) => { if (y - h < M + 22) add() }
  const wrap = (text, f, size, width) => clean(text).split('\n').flatMap((para) => { const out = []; let line = ''; for (const word of para.split(' ')) { const next = line ? `${line} ${word}` : word; if (f.widthOfTextAtSize(next, size) <= width || !line) line = next; else { out.push(line); line = word } } out.push(line); return out })
  const text = (t, { f = font, size = 10.5, color = ink, x = M, width = W - 2 * M, gap = 4, lead = 1.35 } = {}) => { for (const line of wrap(t, f, size, width)) { room(size * lead); page.drawText(line, { x, y: y - size, size, font: f, color }); y -= size * lead } y -= gap }
  const hr = () => { room(10); page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.6, color: rule }); y -= 10 }
  const pair = (label, value, opts = {}) => { if (value == null || value === '') return; room(16); page.drawText(clean(label), { x: M, y: y - 10, size: 10, font: bold, color: ink }); const lines = wrap(value, font, 10, W - 2 * M - 150); lines.forEach((l, i) => { if (i) room(14); page.drawText(l, { x: M + 150, y: y - 10, size: 10, font, color: opts.color || ink }); y -= 14 }); y -= 2 }
  const amountRow = (label, amount, big) => { room(big ? 26 : 16); const size = big ? 13 : 10.5, f = big ? bold : font, v = usd(amount); page.drawText(clean(label), { x: M, y: y - size, size, font: f, color: ink }); page.drawText(v, { x: W - M - f.widthOfTextAtSize(v, size), y: y - size, size, font: f, color: ink }); y -= size + (big ? 10 : 6) }
  const sigBlock = async (who, png, name, title, at, note) => {
    room(120); text(who, { f: bold, size: 10, gap: 2 })
    if (png) { try { const img = await doc.embedPng(png); const sc = Math.min(200 / img.width, 54 / img.height, 1); page.drawImage(img, { x: M, y: y - img.height * sc, width: img.width * sc, height: img.height * sc }); y -= img.height * sc + 4 } catch { y -= 30 } } else y -= 30
    page.drawLine({ start: { x: M, y }, end: { x: M + 250, y }, thickness: 0.8, color: ink }); y -= 4
    text(`${name}${title ? `, ${title}` : ''}`, { f: bold, size: 10.5, gap: 0 }); text(note || `Signed electronically ${when(at)}`, { size: 9, color: soft, gap: 12 })
  }

  // ---- the document ----
  add()
  text(co.name || '', { f: bold, size: 15, gap: 0 }); text([co.address, co.phone, co.email, co.license_no && `License ${co.license_no}`].filter(Boolean).join('  |  '), { size: 9, color: soft, gap: 6 }); hr()
  if (d.kind === 'proposal') {
    text(`Proposal: ${s.title || ''}`, { f: bold, size: 16, gap: 2 }); text([[s.address, s.city].filter(Boolean).join(', '), s.plan_name && `Plan: ${s.plan_name}`, s.customer?.name && `For ${s.customer.name}`].filter(Boolean).join('  |  '), { size: 10, color: soft, gap: 10 })
    text('Scope of work', { f: bold, size: 11.5, gap: 2 })
    for (const l of (s.lines || []).filter((x) => x.kind !== 'alternate' || x.included)) text(`-  ${l.description}${l.kind === 'allowance' ? ' (allowance)' : ''}   [${PH[l.phase] || l.phase || ''}; ${Number(l.qty).toLocaleString()} ${l.unit || ''}]`, { size: 10, gap: 1, x: M + 6, width: W - 2 * M - 6 })
    const alts = (s.lines || []).filter((x) => x.kind === 'alternate' && !x.included)
    if (alts.length) { y -= 6; text('Alternates not included in the price', { f: bold, size: 11.5, gap: 2 }); for (const l of alts) text(`-  ${l.description}`, { size: 10, gap: 1, x: M + 6 }) }
    y -= 8; hr(); amountRow('Price', s.total, true)
    if (Number(s.sqft_under_roof) > 0) text(`${Number(s.sqft_under_roof).toLocaleString()} square feet under roof.`, { size: 9.5, color: soft })
    for (const [h, body] of [['Included', s.inclusions], ['Not included', s.exclusions], ['Terms', s.terms]]) if (body) { text(h, { f: bold, size: 11.5, gap: 2 }); text(body, { size: 10, gap: 8 }) }
  } else if (d.kind === 'contract') {
    text(s.title || 'Contract', { f: bold, size: 16, gap: 2 }); text([s.customer, s.job, s.address].filter(Boolean).join('  |  '), { size: 10, color: soft, gap: 10 })
    for (const line of String(s.body || '').split('\n')) { if (/^#\s+/.test(line)) { y -= 4; text(line.replace(/^#\s+/, ''), { f: bold, size: 12, gap: 3 }) } else if (!line.trim()) y -= 6; else text(line, { size: 10.5, gap: 3 }) }
    y -= 4; text(`Sent by ${s.sent_by || ''} for ${co.name || ''} on ${when(s.sent_at)}.`, { size: 9, color: soft })
  } else {
    text(s.title || 'Change order', { f: bold, size: 16, gap: 2 }); text([s.job, s.address].filter(Boolean).join('  |  '), { size: 10, color: soft, gap: 10 })
    if (s.description) text(s.description, { size: 10.5, gap: 8 })
    ;(s.lines || []).forEach((l, i) => { amountRow(`${i + 1}. ${clean(l.description).slice(0, 70)}${Number(l.qty) > 1 ? ` x ${Number(l.qty)}` : ''}`, l.amount); const sub = [l.location, l.note, Number(l.qty) > 1 && `${usd(l.unit_price)} each`].filter(Boolean).join('  |  '); if (sub) text(sub, { size: 9, color: soft, x: M + 14, width: W - 2 * M - 14, gap: 3 }) })
    y -= 4; hr(); amountRow(Number(s.amount) < 0 ? 'Credit' : 'Added to the contract', s.amount, true)
    text(`Contract before this change: ${usd(s.contract_amount)}. After: ${usd(Number(s.contract_amount) + Number(s.amount))}.`, { size: 9.5, color: soft })
  }
  // ---- signatures ----
  y -= 10; hr(); text('Signatures', { f: bold, size: 12, gap: 6 })
  await sigBlock(d.kind === 'contract' ? 'Customer' : 'Accepted by', d.signature, d.signer_name || '', d.signer_title, d.signed_at)
  for (const c of d.cosigners || []) if (c.signature) await sigBlock(c.label || 'Customer', c.signature, c.name || '', c.title, c.at)
  if (d.kind === 'contract' && d.waiting > 0) text(`${d.waiting} other signer${d.waiting === 1 ? ' has' : 's have'} not signed yet; the contract is not complete.`, { size: 10, color: rgb(0.7, 0.33, 0.04) })
  if (d.kind === 'contract') { if (d.countersign) await sigBlock(`For ${co.name || 'the contractor'}`, d.countersign.signature, d.countersign.name, d.countersign.title, d.countersign.at); else text(`Not yet countersigned by ${co.name || 'the contractor'} when this copy was made.`, { size: 10, color: rgb(0.7, 0.33, 0.04) }) }

  // ---- certificate ----
  const r = d.record || {}
  add(); text('Signature Certificate', { f: bold, size: 16, gap: 2 }); text(`${kind}: ${s.title || s.name || ''}`, { size: 11, color: soft, gap: 10 }); hr()
  pair('Document', `${kind}: ${s.title || ''}`); pair('Sent by', co.name); pair('Reference', r.reference); pair('Document fingerprint', r.fingerprint ? `SHA-256 ${r.fingerprint}` : ''); y -= 6; hr()
  text('Signer', { f: bold, size: 12, gap: 6 })
  pair('Name', d.signer_name); pair('Title', d.signer_title); pair('Link sent to', r.sent_to); pair('Link created', when(r.created_at)); pair('First opened', when(r.viewed_at))
  pair('Agreed to sign electronically', d.consent_at ? when(d.consent_at) : 'Signed before the consent step was added'); pair('Signed', when(d.signed_at)); pair('Network address', r.ip); pair('Browser', r.browser)
  if (d.kind === 'contract') { y -= 6; hr(); text('Countersigner', { f: bold, size: 12, gap: 6 }); if (d.countersign) { pair('Name', d.countersign.name); pair('Title', d.countersign.title); pair('Company', co.name); pair('Signed', when(d.countersign.at)) } else text('Not yet countersigned.', { size: 10, color: soft }) }
  y -= 8; hr()
  text('Each signer typed their name and drew their signature on the page that showed this document. The document was frozen when the link was made; the fingerprint above is computed from that frozen copy, so any later change to it would produce a different fingerprint. Times are US Central.', { size: 9, color: soft })

  const pages = doc.getPages(), ref = r.reference ? `Ref ${r.reference}` : ''
  pages.forEach((p, i) => { p.drawLine({ start: { x: M, y: M - 8 }, end: { x: W - M, y: M - 8 }, thickness: 0.5, color: rule }); p.drawText(clean(`${co.name || ''}  |  ${kind}  |  ${ref}`), { x: M, y: M - 22, size: 8, font, color: soft }); const t = `Page ${i + 1} of ${pages.length}`; p.drawText(t, { x: W - M - font.widthOfTextAtSize(t, 8), y: M - 22, size: 8, font, color: soft }) })
  doc.setTitle(clean(`${kind}: ${s.title || ''} (signed)`)); doc.setAuthor(clean(co.name || 'CircuitIQ')); doc.setCreator('CircuitIQ')
  const bytes = await doc.save()
  if (download) { const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })); const a = document.createElement('a'); a.href = url; a.download = `${clean(`${co.name || ''} ${kind} ${s.title || ''} signed`).replace(/[^A-Za-z0-9 ._-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100)}.pdf`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000) }
  return bytes
}
