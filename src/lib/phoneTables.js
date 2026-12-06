// On a phone every table becomes a stack of cards (styles.css, ".tbl" under 700px). For that each cell needs to know
// its column's heading, so this copies the heading text onto the cells as data-label whenever the page changes.
// One observer for the whole app, so no screen has to do anything to be phone-friendly.
function label() {
  for (const t of document.querySelectorAll('table.tbl')) {
    const heads = []
    for (const th of t.querySelectorAll('thead th')) { heads.push(th.textContent.trim()); for (let i = 1; i < (th.colSpan || 1); i++) heads.push('') }
    for (const tr of t.querySelectorAll('tbody tr, tfoot tr')) {
      let i = 0
      for (const td of tr.children) { const l = heads[i] || ''; if (td.dataset.label !== l) td.dataset.label = l; i += td.colSpan || 1 }
    }
  }
}
export function watchTables() {
  if (typeof MutationObserver === 'undefined') return
  let due = 0
  new MutationObserver(() => { if (!due) due = setTimeout(() => { due = 0; label() }, 30) }).observe(document.body, { childList: true, subtree: true })
  label()
}
