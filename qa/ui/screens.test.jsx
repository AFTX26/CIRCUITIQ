// Every screen, rendered for each role against the database left by qa/sql/10_one_house.sql (one house taken from
// lead to payment). A screen passes when it finishes loading with no React error and no load error, shows what
// that role should see, and doesn't show what it shouldn't.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('../../src/lib/supabase', async () => await import('./fakeSupabase.js'))
import App from '../../src/App'
import { SessionProvider } from '../../src/lib/session'
import { ToastProvider } from '../../src/components/ui'
import { admin, pool, signInAs, supabase } from './fakeSupabase.js'

const U = {}; const ID = {}
beforeAll(async () => {
  for (const r of await admin('select id, email from auth.users')) U[r.email.split('@')[0] + (r.email.includes('b.test') ? '_b' : '')] = r
  const one = async (sql) => (await admin(sql))[0]?.id
  ID.job = await one('select id from jobs order by created_at limit 1')
  ID.wo = await one("select id from work_orders where phase = 'rough'"); ID.wo2 = await one("select id from work_orders where phase = 'trim'")
  ID.crew1 = await one("select id from crews where name = 'Rough Riders'"); ID.est = await one("select id from estimates where status = 'accepted'")
  ID.pa = await one('select id from pay_apps order by number limit 1'); ID.token = (await admin("select token from sign_links where kind = 'proposal' order by created_at limit 1"))[0].token
  if (!ID.job || !ID.wo || !U.owner) throw new Error('Run qa/run.sh first: the test database has no scenario in it.')
})
afterEach(cleanup)
if (!URL.revokeObjectURL) URL.revokeObjectURL = () => {}   // jsdom has none; a file save calls it a few seconds later
if (!URL.createObjectURL) URL.createObjectURL = () => 'blob:none'
afterAll(() => pool.end())

const settled = (c) => waitFor(() => { const t = c.textContent; if (!t.trim() || /Loading…/.test(t)) throw new Error(`still loading: ${t.slice(0, 80)}`) }, { timeout: 15000, interval: 40 })
const LOAD_ERRORS = /permission denied|does not exist|Couldn’t load|violates|syntax error|invalid input|is not a function|Cannot read|undefined/i

async function open(who, route) {
  signInAs(who ? U[who] : null)
  const errors = []
  const spy = vi.spyOn(console, 'error').mockImplementation((...a) => { const m = a.map(String).join(' '); if (!/not wrapped in act|inside a test was not wrapped/.test(m)) errors.push(m.slice(0, 300)) })
  const view = render(<MemoryRouter initialEntries={[route]}><ToastProvider><SessionProvider><App /></SessionProvider></ToastProvider></MemoryRouter>)
  const check = async (has = [], hasNot = []) => {
    await settled(view.container); await new Promise((r) => setTimeout(r, 60)); await settled(view.container)
    const text = view.container.textContent
    expect(errors, `console errors on ${route} as ${who}`).toEqual([])
    const bad = [...view.container.querySelectorAll('.callout.bad, .toast.bad')].map((e) => e.textContent).filter((t) => LOAD_ERRORS.test(t))
    expect(bad, `load errors on ${route} as ${who}`).toEqual([])
    for (const t of has) expect(text, `${route} as ${who}`).toContain(t)
    for (const t of hasNot) expect(text, `${route} as ${who}`).not.toContain(t)
    return text
  }
  const tab = async (label, has = [], hasNot = []) => {
    const b = [...view.container.querySelectorAll('.tabs button, .seg button')].find((x) => x.textContent === label)
    expect(b, `tab "${label}" on ${route}`).toBeTruthy()
    fireEvent.click(b); await new Promise((r) => setTimeout(r, 30))
    return check(has, hasNot)
  }
  return { ...view, check, tab, done: () => spy.mockRestore() }
}
const see = async (who, route, has, hasNot) => { const v = await open(who, route); await v.check(has, hasNot); v.done() }

describe('owner', () => {
  it('dashboard', () => see('owner', '/', ['Billed this month', 'Collected', 'Receivables', 'Gross profit this month', 'Left to bill', 'Action Center', 'Command Center', 'Active projects', 'From the field', 'Sales pipeline', 'By customer', 'Money snapshot', 'Over budget', 'Bluebonnet Homes']))
  it('sales', async () => {
    const lv = await open('owner', '/leads'); await lv.check(['Open leads', 'Pipeline value', 'Follow-ups due', 'Proposals out', 'By customer', 'Bluebonnet Homes', 'J-1 Lot 14 Sage Meadow', 'Active job'])   // a won lead shows as the job it became
    fireEvent.click([...lv.container.querySelectorAll('.seg button')].find((b) => b.textContent === 'Board')); await lv.check(['Open leads'], ['Lot 14 Sage Meadow'])   // on the board, won leads are tucked away until asked for
    fireEvent.click(lv.container.querySelector('.filters input[type=checkbox]')); await lv.check(['Lot 14 Sage Meadow', 'Won'])
    fireEvent.click([...lv.container.querySelectorAll('.seg button')].find((b) => b.textContent === 'List')); await lv.check(['Lot 14 Sage Meadow', 'Stage', 'Follow up']); lv.done(); cleanup()
    await see('owner', '/customers', ['Bluebonnet Homes'])
    await see('owner', '/estimates', ['Lot 14 Sage Meadow', '$2,216.94', 'Accepted'])
    const v = await open('owner', `/estimates/${ID.est}`)
    await v.check(['$2,216.94', 'Accepted by Bo Builder', '2,550', 'Open job', '$1,832.18', '$0.87'])
    const lines = [...v.container.querySelectorAll('input[aria-label="Description"]')]      // typed values live in the inputs, not in the page text
    expect(lines.map((i) => i.value)).toEqual(['Duplex receptacle, rough', 'Device and plate, trim', 'Under-cabinet lighting (alternate)'])
    expect(lines.every((i) => i.disabled), 'a sent estimate is read-only').toBe(true)
    v.done()
  })
  it('job, every tab', async () => {
    await see('owner', '/jobs', ['J-1', 'Lot 14 Sage Meadow', '2,650'])
    const v = await open('owner', `/jobs/${ID.job}`)
    await v.check(['J-1 Lot 14 Sage Meadow', 'Final', '$3,486.94', 'Locked', 'WO-1 · Rough Riders', 'WO-2 · Trim Team', 'Ready since'])
    await v.tab('Costs', ['Cost per sq ft', 'Budget by kind of cost', 'Forecast cost', 'Projected profit', 'Projected margin', 'Estimate to complete', 'Labor', 'Materials', 'By phase', '$340.00', '$1,300.00', '$795.00', '$2,835.00', '$400.00', 'This job’s cost has passed its budget', 'Wire and boxes'])
    await v.tab('Permits and inspections', ['Inspections', 'Passed', 'WO-2 Trim'])
    await v.tab('Change orders', ['Add EV charger circuit', '$500.00', 'Approved', 'Bo Builder'])
    await v.tab('Billing', ['Application for payment no. 1', '$900.00', 'Schedule of values', 'Rough-in', 'CO 1: Add EV charger circuit'])
    await v.tab('Files and field', ['Set meter can and ground rods.', '2 ground rods'])
    await v.tab('History', ['Square footage revised', 'Change order approved'])
    v.done()
  })
  it('crew board and work orders', async () => {
    await see('owner', '/board', ['Rough Riders', 'Trim Team', 'Ready, no work order'])
    await see('owner', '/work-orders?status=all', ['WO-1', 'WO-2', 'Rough Riders', '$1,300.00', '$795.00'])
    await see('owner', `/work-orders/${ID.wo}`, ['WO-1 Rough-in', 'rev 2', '2,650 sq ft under roof × $0.50 per sq ft', '$1,325.00', 'Extra can light × 5', 'Backcharge: Patch drywall', '$1,300.00', 'Paid', 'Boxes set to plan and at height', 'Revised for new square footage'])
    await see('owner', `/work-orders/${ID.wo2}`, ['WO-2 Trim', '$795.00', 'Holdback', '$79.50', 'Holdback invoice'])
  })
  it('crews', async () => {
    await see('owner', '/crews', ['Rough Riders', 'Compliant', '100%'])
    await see('owner', `/crews/${ID.crew1}`, ['Compliant: W-9, agreement, insurance and licenses are all current.', 'Signed by Lou Lead', 'Lou Lead', 'J-1001', '$0.50', '$0.60', 'not yet', 'Insurance certificate: coi.pdf'])
  })
  it('crew pay, every tab', async () => {
    const v = await open('owner', '/payables')
    await v.check(['Confirmed, ready to pay', '$715.50', 'Signed by Lee Lead'])
    await v.tab('Payment runs', ['Run 1', 'ACH · Batch 0042', '$1,300.00'])
    await v.tab('1099 totals', ['Rough Riders LLC', '$1,300.00', 'Under threshold'])
    v.done()
  })
  it('billing and pay application', async () => {
    await see('owner', '/billing', ['INV-2', 'Application for payment no. 2', '$225.00'])
    await see('owner', `/pay-apps/${ID.pa}`, ['Application for payment no. 1', 'Original contract sum', '$2,216.94', 'Net change by change orders', '$500.00', 'Contract sum to date', '$2,716.94',
      'Total completed and stored to date (column G)', '$1,000.00', 'Retainage (10%)', '$100.00', 'Less previous payments', 'Current payment due', '$900.00', 'Balance to finish', '$1,816.94'])
  })
  it('employees and settings, every tab', async () => {
    const t = await open('owner', '/time'); await t.check(['Manny Employee', '8.00 hours', 'Approved']); await t.tab('Schedule', ['Set meter can', 'Done']); t.done()
    const v = await open('owner', '/settings')
    await v.check(['Company name', 'Terms printed on every proposal'])
    await v.tab('Crew work orders and pay', ['What counts as square feet under roof', 'Holdback %', 'Master subcontract agreement'])
    await v.tab('People', ['Olive Owner', 'Crew lead (subcontractor)', 'Rough Riders', 'Invitations'])
    await v.tab('Lists', ['Extra can light', '$12.00'])
    for (const l of ['Assemblies', 'Checklists', 'Cost codes', 'Lead stages', 'Inclusions and exclusions']) await v.tab(l)
    v.done()
  })
  it('adds a customer through the form', async () => {
    const v = await open('owner', '/customers'); await v.check(['Bluebonnet Homes'])
    fireEvent.click([...v.container.querySelectorAll('button')].find((b) => b.textContent.includes('Add customer')))
    const dlg = await waitFor(() => { const d = document.querySelector('[role=dialog]'); if (!d) throw new Error('no dialog'); return d })
    fireEvent.change(dlg.querySelector('input'), { target: { value: 'Lone Star Builders' } })
    fireEvent.click([...dlg.querySelectorAll('button')].find((b) => b.textContent === 'Add customer'))
    await waitFor(() => expect(v.container.querySelector('h1')?.textContent).toBe('Lone Star Builders'), { timeout: 8000 })   // lands on the new customer's own page
    await v.check(['Active jobs', 'Nothing for this customer yet', 'Contacts']); v.done()
    await admin("delete from customers where name = 'Lone Star Builders'")
  })
})

describe('other office roles see less', () => {
  it('scheduler: work orders and what they pay, but no contract amounts, crew invoices or rates', async () => {
    await see('sched', '/', ['Action Center', 'Command Center', 'Active projects', 'From the field'], ['Left to bill', 'Billed this month', 'Money snapshot', 'Crew pay due', 'Receivables'])
    await see('sched', `/jobs/${ID.job}`, ['J-1 Lot 14 Sage Meadow', 'WO-1 · Rough Riders', 'House is ready for rough-in'], ['$3,486.94', 'Contract', 'Costs', 'Billing'])
    await see('sched', `/work-orders/${ID.wo}`, ['WO-1 Rough-in', '$1,300.00'], ['Crew invoice', 'Adder', 'Backcharge$'])
    await see('sched', '/work-orders?status=all', ['WO-1', '$1,300.00'])
    await see('sched', `/crews/${ID.crew1}`, ['Lou Lead'], ['Rates per square foot', '$0.50'])
    await see('sched', '/payables', ['Not available'])
    await see('sched', '/settings', ['Not available'])
  })
  it('estimator: sales only', async () => {
    await see('est', '/', ['Sales pipeline', 'New leads, 30 days', 'Win rate this year'], ['Billed this month', 'Money snapshot', 'Receivables', 'Crew pay due', 'waiting for your approval', 'WO-'])
    await see('est', `/estimates/${ID.est}`, ['$2,216.94'])
    await see('est', '/work-orders', ['Not available'])
    await see('est', '/payables', ['Not available'])
    await see('est', `/jobs/${ID.job}`, ['J-1 Lot 14 Sage Meadow', '$3,486.94'], ['WO-1 · Rough Riders', 'Costs', '$1,300.00'])
  })
  it('accounting and project manager', async () => {
    await see('acct', '/payables', ['$715.50', 'Payment runs'])
    await see('acct', '/billing', ['INV-2'])
    await see('pm', `/work-orders/${ID.wo2}`, ['WO-2 Trim', '$795.00'])
    await see('pm', '/payables', ['$715.50'], ['Payment runs', '1099 totals'])
  })
})

describe('crew lead', () => {
  it('sees only their own crew', async () => {
    await see('lead1', '/crew', ['Rough Riders', 'Rough-in · 14 Sage Meadow Ln', '$1,300.00'], ['Trim Team', '$795.00', 'Backlog'])
    await see('lead1', `/crew/work-orders/${ID.wo}`, ['Rough-in', 'Bluebonnet Homes', '$1,300.00', '2,650 sq ft under roof', 'Approved and paid'], ['$3,486.94'])
    await see('lead1', `/crew/work-orders/${ID.wo2}`, ['This work order isn’t yours anymore'], ['$795.00'])
    await see('lead1', '/crew/pay', ['Paid this year', '$1,300.00', 'Invoice 1', 'Crew Payments', 'Balance ready to pay', 'Schedule and pay', 'All your work', 'WO-1', 'Work scheduled ahead', 'paid the Friday of the next week'], ['$715.50', '$79.50'])
    const { payDate } = await import('../../src/pages/crew/CrewPortal.jsx'); const day = (x) => payDate(x).toDateString()
    expect([day('2026-12-07T15:00:00'), day('2026-12-09T15:00:00'), day('2026-12-10T15:00:00')]).toEqual(['Fri Dec 18 2026', 'Fri Dec 18 2026', 'Fri Dec 25 2026'])   // Mon and Wed: next week's Friday; Thu rolls a week
    await see('lead1', '/crew/compliance', ['Everything is current', 'Signed by Lou Lead', 'W-9: w9.pdf', 'J-1001'])
    await see('lead1', '/work-orders', ['Rough Riders'], ['WO-2'])      // office routes don't exist for a crew lead: lands on the crew home
    await see('lead1', '/settings', ['Rough Riders'], ['Company name'])
  })
  it('the other crew sees its own', async () => {
    await see('lead2', '/crew/pay', ['$715.50', '$79.50', 'Confirm below to get paid'], ['$1,300.00'])
    await see('lead2', `/crew/work-orders/${ID.wo}`, ['This work order isn’t yours anymore'], ['$1,300.00'])
  })
})

describe('field employee', () => {
  it('schedule, time and job, with no money anywhere', async () => {
    await see('emp', '/field', ['Manny', 'Here’s your day', 'Not clocked in', 'Clock in', 'J-1 Lot 14 Sage Meadow', 'Set meter can'], ['$'])
    await see('emp', '/field/time', ['Time Clock', 'Not clocked in', 'Today’s timesheet', 'Weekly timesheet', 'Total hours', 'Regular hours', 'Overtime hours', '1.00 h', 'Approved'], ['$'])
    await see('emp', `/field/jobs/${ID.job}`, ['J-1 Lot 14 Sage Meadow', 'Set meter can and ground rods.', '2 ground rods'], ['$'])
    await see('emp', '/payables', ['Here’s your day'], ['Crew pay'])
  })
})

describe('no account', () => {
  it('customer opens the signed proposal', () => see(null, `/sign/${ID.token}`, ['Acme Electric', 'Proposal: Lot 14 Sage Meadow', '$2,216.94', 'Accepted and signed by Bo Builder', 'Net 10.'], ['Material each', '$4.00']))
  it('a bad link says so', () => see(null, '/sign/nope', ['This link isn’t valid']))
  it('another company sees none of it', async () => {
    await see('owner_b', '/jobs', ['No jobs yet'], ['Lot 14 Sage Meadow'])
    await see('owner_b', `/jobs/${ID.job}`, ['Job not found'])
    await see('owner_b', `/work-orders/${ID.wo}`, ['Work order not found'])
    await see('owner_b', '/crews', ['No crews yet'], ['Rough Riders'])
  })
})

// A second house taken through the crew flow by clicking the real screens: the crew lead accepts, works the
// checklist and marks it complete; the project manager approves; the crew lead confirms the invoice and signs.
describe('sample data, clicked through', () => {
  const click = (root, label) => { const b = [...root.querySelectorAll('button')].find((x) => x.textContent.trim().startsWith(label)); expect(b, `button "${label}"`).toBeTruthy(); expect(b.disabled, `"${label}" is enabled`).toBe(false); fireEvent.click(b) }
  const dialog = () => waitFor(() => { const d = [...document.querySelectorAll('[role=dialog]')].pop(); if (!d) throw new Error('no dialog'); return d })
  const shows = (v, text) => waitFor(() => expect(v.container.textContent).toContain(text), { timeout: 20000 })
  it('the owner loads it, every screen fills in, and it comes back out', async () => {
    let v = await open('sampleowner', '/settings?tab=sample')
    await v.check(['Load two builders, four crews and eight houses'])
    click(v.container, 'Load sample data')
    await shows(v, 'Sample data is loaded:')
    await v.check(['8 houses and 4 crews', 'Remove sample data']); v.done(); cleanup()

    await see('sampleowner', '/', ['You’re looking at sample data', 'Left to bill', 'Billed this month', 'Work complete, waiting for your approval', 'Crew pay confirmed and ready to pay', 'Bluebonnet Homes', 'Lone Star Custom Builders', 'Lot 31 Sage Meadow', 'Ready, no work order', 'Rough-in: Date proposed'])
    // a customer's own page lists every one of their jobs, and the lists filter by customer
    const [bb] = await admin("select c.id from customers c where c.name = 'Bluebonnet Homes' and c.company_id = (select company_id from profiles where email = 'sampleowner@sample.test') and exists (select 1 from jobs j where j.customer_id = c.id and j.name = 'Lot 9 Cedar Ridge')")
    const cv = await open('sampleowner', `/customers/${bb.id}`)
    await cv.check(['Bluebonnet Homes', 'Production builder. Pays net 10 from invoice.', 'Lot 14 Sage Meadow', 'Lot 9 Cedar Ridge', '709 Cedar Ridge Ct, Prosper', 'Bo Builder', 'Active jobs', 'Closed out', 'Billed to date', 'Billed on active jobs', 'Left to bill, active jobs', 'Proposals pending', 'Open leads', 'Where the work is', 'Leads, estimates and jobs'], ['Harlan Ranch custom', 'Lot 3 Preston Trails'])
    expect(cv.container.querySelectorAll('.jobcard').length).toBe(0)   // one list to open anything from, not tiles; contacts come first
    expect(cv.container.textContent.indexOf('Bo Builder')).toBeLessThan(cv.container.textContent.indexOf('Active jobs'))
    const jobRows = [...cv.container.querySelectorAll('tr.click')].filter((r) => r.textContent.startsWith('Job')); expect(jobRows.length).toBe(6); expect(jobRows[0].querySelector('a').getAttribute('href')).toMatch(/^\/jobs\//)
    await cv.tab('Estimates 0'.replace('0', String([...cv.container.querySelectorAll('.seg button')].find((x) => x.textContent.startsWith('Estimates')).textContent.split(' ')[1])), [], ['709 Cedar Ridge Ct']); cv.done(); cleanup()
    const jv = await open('sampleowner', `/jobs?customer=${bb.id}`); await jv.check(['Lot 9 Cedar Ridge', 'All subdivisions'], ['Harlan Ranch custom'])
    fireEvent.change(jv.container.querySelector('.filters input[type=search]'), { target: { value: 'cedar' } }); await jv.check(['Lot 7 Cedar Ridge', 'Lot 9 Cedar Ridge', '2 of '], ['Lot 14 Sage Meadow']); jv.done(); cleanup()
    const ev = await open('sampleowner', '/estimates'); await ev.check(['Lot 40 Sage Meadow', 'Harlan Ranch custom', 'All plans'])
    fireEvent.change(ev.container.querySelector('select[aria-label=Status]'), { target: { value: 'sent' } }); await ev.check(['Lot 12 Preston Trails', '1 showing'], ['Lot 40 Sage Meadow', 'Harlan Ranch custom']); ev.done(); cleanup()
    await see('sampleowner', '/leads', ['Whitfield kitchen remodel and panel upgrade', 'Lot 12 Preston Trails'])
    await see('sampleowner', '/estimates', ['Lot 40 Sage Meadow', 'Draft', 'Sent', 'Accepted'])
    await see('sampleowner', '/jobs', ['Lot 14 Sage Meadow', 'Harlan Ranch custom', 'Lot 31 Sage Meadow', '4,590'])
    await see('sampleowner', '/board', ['Lot 31 Sage Meadow', 'Rough Riders Electric', 'Lone Star Trim'])
    await see('sampleowner', '/work-orders', ['709 Cedar Ridge Ct', 'Trinity Rough-In', 'Date proposed', 'Approved, invoiced', '$4,222.80'])
    await see('sampleowner', '/crews', ['Rough Riders Electric', 'Hill Country Electric', '2 missing', 'Compliant', '$2,168'])
    await see('sampleowner', '/billing', ['Rough-in draw (50%)', 'Lone Star Custom Builders', '$13,699.66', 'Record payment'])
    await see('sampleowner', '/billing?tab=unbilled', ['Ready to bill now', 'Left to bill, all open jobs', 'Final draw (50%)', 'Next payment'])
    v = await open('sampleowner', '/payables')
    await v.check(['Confirmed, ready to pay', '$3,496.00', 'Signed by Lou Medina', '$1,836.80'])
    await v.tab('Payment runs', ['Run 1', 'ACH · Sample batch 1001', '$5,873.40'])
    await v.tab('1099 totals', ['Rough Riders Electric LLC', 'Lone Star Trim Co.', '$2,558.40']); v.done(); cleanup()

    const [job] = await admin("select id, number from jobs where name = 'Lot 14 Sage Meadow' and company_id = (select company_id from profiles where email = 'sampleowner@sample.test')")
    v = await open('sampleowner', `/jobs/${job.id}`)
    await v.check([`J-${job.number} Lot 14 Sage Meadow`, 'Rough Riders Electric', 'Lone Star Trim', 'Bluebonnet Homes'])
    await v.tab('Costs', ['Cost per sq ft', 'Forecast final', '$2,167.50', '$1,147.50', 'Elliott Electric Supply'])   // 2,550 sq ft x $0.85 rough and x $0.45 trim
    await v.tab('Permits and inspections', ['Passed', 'City of Celina'])
    await v.tab('Billing', ['Rough-in draw (50%)', 'Paid']); v.done(); cleanup()

    const [wo] = await admin("select w.id from work_orders w join jobs j on j.id = w.job_id where j.name = 'Lot 7 Cedar Ridge'")
    await see('sampleowner', `/work-orders/${wo.id}`, ['Payment requested', 'Photos with the request', 'Extra recessed can', 'Buyer added four cans in the game room.', '$1,904.00'])
    await see('samplepm', '/', ['You’re looking at sample data', 'The owner can remove it under Settings.'])

    v = await open('sampleowner', '/settings?tab=sample')
    await v.check(['Sample data is loaded:'])
    click(v.container, 'Remove sample data'); click(await dialog(), 'Remove sample data')
    await shows(v, 'Load two builders, four crews and eight houses')
    await v.check(); v.done()
    const [left] = await admin("select (select count(*) from work_orders where company_id = c.id)::int wo, (select count(*) from jobs where company_id = c.id)::int jobs, (select count(*) from demo_rows where company_id = c.id)::int marks from companies c where name = 'Sample Electric'")
    expect(left).toEqual({ wo: 0, jobs: 1, marks: 0 })
  }, 120000)
})

describe('email and text', () => {
  const click = (root, label) => { const b = [...root.querySelectorAll('button')].find((x) => x.textContent.trim().startsWith(label)); expect(b, `button "${label}"`).toBeTruthy(); fireEvent.click(b) }
  const dialog = () => waitFor(() => { const d = [...document.querySelectorAll('[role=dialog]')].pop(); if (!d) throw new Error('no dialog'); return d })
  const shows = (v, text) => waitFor(() => expect(v.container.textContent).toContain(text), { timeout: 8000 })
  it('the owner tests email, sees the log, and re-sends an invitation', async () => {
    await admin('delete from outbox')
    let v = await open('owner', '/settings?tab=delivery')
    await v.check(['Email', 'Text messages', 'Not tried yet', 'Nothing has been sent yet.', 'RESEND_API_KEY', 'TWILIO_FROM'])
    click(v.container, 'Email me a test')
    await shows(v, 'Test from CircuitIQ')
    await v.check(['owner@a.test', 'Waiting']); v.done(); cleanup()
    // the sender ran with no email provider connected
    const [row] = await admin("select id from outbox_claim(5)")
    await admin("select outbox_done($1, 'skipped', 'Email isn''t connected yet. Add RESEND_API_KEY and MAIL_FROM to the send-outbox function''s secrets.')", [row.id])
    await see('owner', '/settings?tab=delivery', ['Not connected', 'Not sent', 'Email isn’t connected yet.'.replace('’', "'")])
    v = await open('owner', '/settings?tab=people')
    await v.check(['Nina Newhire', 'newhire@a.test', 'Each invitation is emailed to the person.', 'Email isn’t connected yet, so invitations are not being emailed', 'The person can still join now'])   // the last email was skipped: say so where invitations are made
    click(v.container, 'Email again')
    await waitFor(async () => expect((await admin("select count(*)::int n from outbox where to_addr = 'newhire@a.test'"))[0].n).toBe(1))
    v.done()
  })
  it('a crew lead turns on texts from the prompt on their home screen', async () => {
    await see('lead1', '/crew', ['Rough Riders'], ['Turn on text messages'])          // already opted in (qa/sql/13_outbox.sql)
    const v = await open('lead2', '/crew')
    await v.check(['Want new work orders by text?'])
    click(v.container, 'Turn on text messages')
    const d = await dialog()
    expect(d.textContent).toContain('Email me at lead2@crew.test')
    const boxes = d.querySelectorAll('input[type=checkbox]'); expect(boxes.length).toBe(2); expect(boxes[0].checked).toBe(true); expect(boxes[1].checked).toBe(false)
    fireEvent.click(boxes[1]); click(d, 'Save')
    await waitFor(() => expect(document.body.textContent).toContain('Enter a mobile number with its area code to get texts.'))
    fireEvent.change(d.querySelector('input[type=tel]'), { target: { value: '214-555-0122' } }); click(d, 'Save')
    await waitFor(() => expect(v.container.textContent).not.toContain('Want new work orders by text?'), { timeout: 8000 })
    v.done()
    expect((await admin("select notify_email, notify_sms, phone from profiles where email = 'lead2@crew.test'"))[0]).toEqual({ notify_email: true, notify_sms: true, phone: '214-555-0122' })
    // and the next notification to that crew lead is queued both ways
    await admin("select _notify((select id from profiles where email = 'lead2@crew.test'), 'Scheduled: WO-2', 'Start Monday.', '/crew')")
    expect((await admin("select channel, to_addr from outbox where subject = 'Scheduled: WO-2' order by channel"))).toEqual([{ channel: 'email', to_addr: 'lead2@crew.test' }, { channel: 'sms', to_addr: '+12145550122' }])
  })
})

describe('walkthrough and change orders from the field', () => {
  const click = (root, label) => { const b = [...root.querySelectorAll('button')].find((x) => x.textContent.trim().startsWith(label)); expect(b, `button "${label}"`).toBeTruthy(); fireEvent.click(b) }
  const dialog = () => waitFor(() => { const d = [...document.querySelectorAll('[role=dialog]')].pop(); if (!d) throw new Error('no dialog'); return d })
  const shows = (v, text) => waitFor(() => expect(v.container.textContent).toContain(text), { timeout: 8000 })
  it('the customer’s signing page shows each line with its photo, place and price', async () => {
    const [{ token }] = await admin("select token from sign_links where kind = 'change_order' and ref_id = (select id from change_orders where title = 'Walkthrough extras') order by created_at desc limit 1")
    // jsdom has no canvas; the signature pad only needs something to draw on
    HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: () => () => {}, set: () => true })
    const v = await open(null, `/sign/${token}`)
    await v.check(['Walkthrough extras', '1. Add 3-way switch × 2', 'Kitchen island', 'Buyer wants the island switched from both ends.', '$165.00 each', '$330.00', '2. Add recessed can × 4', 'Game room', '$440.00', 'Added to the contract', '$770.00', 'Accepted and signed by Bo Builder'])
    expect(v.container.querySelectorAll('.coline').length).toBe(2); expect(v.container.querySelector('.coline img').getAttribute('src')).toMatch(/^data:image\/jpeg/); v.done()
  })
  it('the office sees the same lines on the job, and the price list in Settings', async () => {
    const [j] = await admin("select job_id id from change_orders where title = 'Walkthrough extras'")
    await see('owner', `/jobs/${j.id}?tab=changes`, ['Walkthrough extras', 'Add 3-way switch × 2', 'Kitchen island', '$330.00', '$440.00', '2 of 2 finished', 'Finished photo by Lou Lead', 'Both ends wired and trimmed.',
      'CO 1: Add EV charger circuit', '0 of 1 finished', 'Add the finished photo', 'Each item needs a photo of it finished'])
    const v = await open('owner', '/settings?tab=lists')
    await v.check(['Adders']); click(v.container, 'Walkthrough and change-order prices'); await shows(v, 'Add duplex receptacle')
    await v.check(['Add 3-way switch', '$165.00', 'Low voltage', 'Add EV charger circuit', '$950.00']); v.done()
  })
  it('an item added in the field, with no plan, becomes a change order', async () => {
    const [j] = await admin("insert into jobs (company_id, name, address) select company_id, 'Field walk job', '22 Test Ln' from profiles where email = 'owner@a.test' returning id")
    const v = await open('owner', `/jobs/${j.id}?tab=walk`)
    await v.check(['No plan here yet', 'Upload the plan', 'Change items (0)', 'duplex receptacle', '3-way switch'])
    click(v.container, 'Add without the plan')
    const d = await dialog()
    expect(d.querySelector('.kinds button.on').textContent).toContain('Change item')
    const sel = d.querySelector('select'); const opt = [...sel.options].find((o) => o.textContent.startsWith('Add GFCI receptacle')); expect(opt.textContent).toContain('$135.00')
    fireEvent.change(sel, { target: { value: opt.value } })
    fireEvent.change(d.querySelector('input[placeholder="Kitchen, north wall"]'), { target: { value: 'Back patio, by the door' } })
    fireEvent.change(d.querySelector('input[type=number]'), { target: { value: '3' } })
    click(d, 'Save')
    await shows(v, 'Add GFCI receptacle × 3'); await v.check(['Back patio, by the door', '$405.00', 'Change items (1)', '1 item'])
    click(v.container, 'Create change order'); click(await dialog(), 'Create change order')
    await shows(v, 'on change order'); v.done()
    const [co] = await admin('select amount::float amount, status, (select count(*)::int from change_order_lines l where l.change_order_id = c.id) lines from change_orders c where job_id = $1 order by number desc limit 1', [j.id])
    expect(co).toEqual({ amount: 405, status: 'draft', lines: 1 })
  })
  it('closing out: the crew sees what needs a finished photo, the office marks it complete and gets the before-and-after report', async () => {
    const [j] = await admin("select job_id id from change_orders where title = 'Walkthrough extras'")
    const [w] = await admin("select w.id from work_orders w join profiles p on p.crew_id = w.crew_id where p.email = 'lead1@crew.test' and w.job_id = $1 and w.status not in ('draft','void') limit 1", [j.id])
    await admin("delete from job_files where job_id = $1 and kind = 'plan'", [j.id])   // jsdom can't draw a PDF; the photo list works without the plan
    // the crew lead: both open change orders, item by item, no prices, and nothing to mark complete while a photo is missing
    let v = await open('lead1', `/crew/work-orders/${w.id}/walk`)
    await v.check(['Close out (1)', 'CO 1: Add EV charger circuit', '0 of 1 finished', 'Needs its finished photo', 'CO 2: Walkthrough extras', '2 of 2 finished', 'Finished photo by Lou Lead', 'Mark change order 2 complete'], ['$', 'Reopen', 'Mark change order 1 complete'])
    expect(v.container.querySelectorAll('.pair .ph.todo').length).toBe(1)
    fireEvent.click([...v.container.querySelectorAll('.pairrow')].find((r) => r.textContent.includes('Add EV charger circuit')))
    let d = await dialog()
    expect(d.textContent).toContain('Take the finished photo'); expect(d.textContent).toContain('Not taken yet'); expect([...d.querySelectorAll('button')].find((b) => b.textContent === 'Save').disabled).toBe(true)
    v.done(); cleanup()
    // the office closes it out on the job and makes the report link
    v = await open('owner', `/jobs/${j.id}?tab=changes`)
    await shows(v, '2 of 2 finished')
    const marks = [...v.container.querySelectorAll('button')].filter((b) => b.textContent === 'Mark complete'); expect(marks.map((b) => b.disabled)).toEqual([true, false])
    fireEvent.click(marks[1]); await shows(v, 'Closed out')
    await v.check(['Complete', 'Completion report', 'Reopen'])
    click(v.container, 'Completion report'); await waitFor(() => expect(v.container.querySelector('input[aria-label="Completion report link"]')).toBeTruthy())
    const token = v.container.querySelector('input[aria-label="Completion report link"]').value.split('/sign/')[1]
    v.done(); cleanup()
    v = await open(null, `/sign/${token}`)
    await v.check(['Completion report', 'Change order 2: Walkthrough extras', 'Completed', 'Approved by Bo Builder', '1. Add 3-way switch × 2', 'Kitchen island', 'Before', 'Finished', 'Lou Lead', 'Both ends wired and trimmed.', '2. Add recessed can × 4', '$440.00', 'Change order total', '$770.00'],
      ['Accept and sign', 'Decline', 'Draw your signature'])
    expect(v.container.querySelectorAll('.rline').length).toBe(2); expect(v.container.querySelectorAll('.ba img').length).toBe(3); expect(v.container.textContent).toContain('No photo was taken'); v.done(); cleanup()
    // the crew lead now sees it complete, and can't reopen it
    v = await open('lead1', `/crew/work-orders/${w.id}/walk`)
    await v.check(['Close out (1)', 'Closed out'], ['Reopen', 'Mark change order 2 complete']); v.done()
    const [co] = await admin("select status, completed_at is not null done, (select count(*)::int from sign_links l where l.kind = 'co_report' and l.ref_id = c.id and l.revoked_at is null) links from change_orders c where title = 'Walkthrough extras'")
    expect(co).toEqual({ status: 'approved', done: true, links: 1 })
  })
  it('the crew and field apps: a way in, and no prices', async () => {
    const [w] = await admin("select w.id from work_orders w join profiles p on p.crew_id = w.crew_id where p.email = 'lead1@crew.test' and w.status in ('scheduled','complete','rework','invoiced','paid') order by w.created_at limit 1")
    await see('lead1', `/crew/work-orders/${w.id}`, ['Photos and the plan', 'Arrival photo', 'End-of-day photo', 'Open the plan, walkthrough and change orders', 'Approved change orders are closed out there too'])
    const [j] = await admin("select id from jobs where name = 'Field walk job'")
    await see('emp', `/field/jobs/${j.id}`, ['Plan, photos and walkthrough'])
    await see('emp', `/field/jobs/${j.id}/walk`, ['No plan here yet', 'Add GFCI receptacle × 3', 'Back patio, by the door', 'on change order 1 (draft)'], ['$', 'Create change order'])
  })
})

describe('projects: a lead worked as a project, and the job tabs', () => {
  const click = (root, label) => { const b = [...root.querySelectorAll('button')].find((x) => x.textContent.trim().startsWith(label)); expect(b, `button "${label}"`).toBeTruthy(); fireEvent.click(b) }
  const dialog = () => waitFor(() => { const d = [...document.querySelectorAll('[role=dialog]')].pop(); if (!d) throw new Error('no dialog'); return d })
  const shows = (v, text) => waitFor(() => expect(v.container.textContent).toContain(text), { timeout: 8000 })
  it('a new lead opens as a project: contact, a site visit, the log, an estimate and a contract, then a job', async () => {
    const [c] = await admin("select c.id from customers c join profiles p on p.company_id = c.company_id where p.email = 'owner@a.test' and c.name = 'Bluebonnet Homes'")
    const [st] = await admin("select s.id from lead_stages s join profiles p on p.company_id = s.company_id where p.email = 'owner@a.test' and not s.is_won and not s.is_lost order by position limit 1")
    const [l] = await admin("insert into leads (company_id, customer_id, stage_id, title, address, city, plan_name, est_value) select company_id, $1, $2, '30 Wren Ct', '30 Wren Ct', 'Celina', 'The Ash', 5200 from profiles where email = 'owner@a.test' returning id", [c.id, st.id])
    await see('owner', '/leads', ['Bluebonnet Homes', '30 Wren Ct', 'The Ash', '$5,200'])
    let v = await open('owner', `/leads/${l.id}`)
    await v.check(['30 Wren Ct', 'Bluebonnet Homes', 'Project', 'Contact', 'Site visits and walkthroughs', 'Nothing scheduled', 'Notes, calls and emails', 'Convert to a job', 'Plans and files (0)', 'Estimates and proposals (0)', 'Contracts'])
    click(v.container, 'Plan walkthrough'); await shows(v, 'No plan here yet'); await v.check(['30 Wren Ct', 'Upload the plan', 'duplex receptacle', 'Change items (0)'], ['J-', 'Create change order']); click(v.container, 'Overview'); await shows(v, 'Site visits and walkthroughs')
    click(v.container, 'Schedule'); let d = await dialog(); expect(d.querySelector('select').value).toBe('site_visit'); click(d, 'Schedule'); await shows(v, 'Site visit ·')
    click(v.container, 'Call'); fireEvent.change(v.container.querySelector('textarea[aria-label="What happened"]'), { target: { value: 'Bo says plans are final Friday.' } }); click(v.container, 'Add to the log')
    await shows(v, 'Bo says plans are final Friday.'); await v.check(['Call'])
    click(v.container, 'Contracts'); await shows(v, 'No contracts yet'); click(v.container, 'New contract'); d = await dialog()
    click(d, 'Create draft'); await waitFor(() => expect([...document.querySelectorAll('[role=dialog] textarea')].length).toBe(1))
    d = await dialog(); fireEvent.change(d.querySelector('textarea'), { target: { value: 'Agreement between Acme Electric and Bluebonnet Homes for 30 Wren Ct, on the terms of the signed proposal.' } }); click(d, 'Save')
    await waitFor(() => expect(document.querySelector('[role=dialog]')).toBeNull()); await waitFor(async () => expect((await admin("select count(*)::int n from contracts where body like '%on the terms of the signed proposal%'"))[0].n).toBe(1), { timeout: 8000 })   // the edit has to be saved before it is sent
    await shows(v, 'Read it through, then send it for signature.'); click(v.container, 'Send for signature'); await shows(v, 'Sent; not opened yet.')
    const token = v.container.querySelector('input[aria-label="Contract link"]').value.split('/sign/')[1]
    v.done(); cleanup()
    HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: () => () => {}, set: () => true })
    v = await open(null, `/sign/${token}`)
    await v.check(['Electrical work agreement', 'Bluebonnet Homes', '30 Wren Ct', 'on the terms of the signed proposal', 'Sent by', 'Accept and sign', 'you agree to this contract']); v.done(); cleanup()
    v = await open('owner', `/leads/${l.id}`)
    await shows(v, 'Convert to a job'); click(v.container, 'Convert to a job'); click(await dialog(), 'Create the job'); await shows(v, 'Plans and walkthrough')
    await v.check(['30 Wren Ct', 'Bluebonnet Homes', 'Estimate', 'Contracts', 'Schedule'])
    click(v.container, 'Contracts'); await shows(v, '1. Electrical work agreement'); await v.check(['Sent for signature'])
    click(v.container, 'Estimate'); await shows(v, 'No estimate on this job yet'); await v.check(['Start the estimate'])
    click(v.container, 'Schedule'); await shows(v, 'In-house crew days'); await v.check(['Rough-in', 'Trim', 'Inspections', 'No work order yet.']); v.done()
  })
  it('a post-work inspection is scheduled on the work order and shows up for the person assigned', async () => {
    let v = await open('owner', `/work-orders/${ID.wo}`)
    await shows(v, 'Post-work inspection'); await v.check(['Assign someone to walk the finished work'])
    click(v.container, 'Schedule'); const d = await dialog()
    const sel = d.querySelector('select'); fireEvent.change(sel, { target: { value: [...sel.options].find((o) => o.textContent.includes('Lee Lead')).value } }); expect(d.textContent).toContain('$150.00 for a crew')
    click(d, 'Schedule'); await shows(v, 'Lee Lead ·'); await v.check(['Scheduled', 'Inspection fee $150.00', 'Cancel']); v.done(); cleanup()
    const [i] = await admin("select i.id, p.email from work_inspections i join profiles p on p.id = i.assigned_to where i.status = 'scheduled'")
    expect(i.email).toBe('lead2@crew.test')
    await see('lead1', '/crew', [], ['Inspections assigned to you'])
    await admin("update work_inspections set assigned_to = (select id from profiles where email = 'lead1@crew.test') where id = $1", [i.id])
    v = await open('lead1', '/crew'); await shows(v, 'Inspections assigned to you'); await v.check(['Post-work inspection: Lot 14 Sage Meadow', 'pays $150.00', 'Walk it and sign off'])
    click(v.container, 'Walk it and sign off'); const m = await dialog(); expect(m.textContent).toContain('Signing off releases this work to be paid'); expect([...m.querySelectorAll('button')].find((b) => b.textContent === 'Sign off').disabled).toBe(true); v.done()
    await admin('delete from work_inspections where id = $1', [i.id])
  })
  it('open work order: the office offers it from the job, two crews answer, the office awards one', async () => {
    let v = await open('owner', `/jobs/${ID.job}?tab=schedule`); await shows(v, 'Open work orders')
    click(v.container, 'Offer work'); let d = await dialog(); expect(d.textContent).toContain('The customer and address carry over')
    expect([...d.querySelectorAll('button')].find((b) => b.textContent === 'Send the offer').disabled).toBe(true)
    fireEvent.change(d.querySelector('input[placeholder="0.00"]'), { target: { value: '450' } }); fireEvent.change(d.querySelector('input[placeholder="Hang 6 ceiling fans"]'), { target: { value: 'Hang 2 fans' } })
    click(d, 'Send the offer'); await shows(v, 'Hang 2 fans'); await v.check(['Flat $450.00', 'No answer yet', 'Stays open until you award or withdraw it'], ['Award']); v.done(); cleanup()
    for (const who of ['lead1', 'lead2']) {
      v = await open(who, '/crew'); await shows(v, 'Open work you can take'); await v.check(['Hang 2 fans', '$450.00', 'Flat amount'])
      click(v.container, 'Accept'); d = await dialog(); expect(d.textContent).toContain('Accepting doesn’t make it yours yet')
      fireEvent.change(d.querySelector('input[type="datetime-local"]'), { target: { value: '2030-03-04T07:30' } }); click(d, 'Accept for $450.00')
      await shows(v, 'You accepted, starting'); await v.check(['Take it back', 'Change my start']); v.done(); cleanup()
    }
    v = await open('owner', `/jobs/${ID.job}?tab=schedule`); await shows(v, '2 accepted. Award it to one of them')
    const row = [...v.container.querySelectorAll('.offer tr')].find((r) => r.textContent.includes('Rough Riders')); click(row, 'Award')
    d = await dialog(); expect(d.textContent).toContain('anyone else who accepted is told it went to someone else'); click(d, 'Award')
    await shows(v, 'Open the work order'); await v.check(['Awarded', 'Other work'], ['Withdraw']); v.done(); cleanup()
    const [w] = await admin("select w.id, w.status, w.total_amount::float as pay, c.name from work_orders w join crews c on c.id = w.crew_id where w.phase = 'other'")
    expect({ status: w.status, pay: w.pay, name: w.name }).toEqual({ status: 'scheduled', pay: 450, name: 'Rough Riders' })
    await see('lead1', `/crew/work-orders/${w.id}`, ['Other work', 'Hang 2 fans', '$450.00'])
    await see('owner', `/work-orders/${w.id}`, ['Other work', 'Flat amount for this work', '$450.00'])
    await see('lead2', '/crew', [], ['Open work you can take'])
    await admin('delete from wo_offers'); await admin('delete from work_orders where id = $1', [w.id])
  })
  it('a pre-work walk is scheduled on a work order that hasn’t started', async () => {
    const [w] = await admin("select id, status from work_orders where id = $1", [ID.wo2]); await admin("update work_orders set status = 'scheduled' where id = $1", [ID.wo2])
    const v = await open('owner', `/work-orders/${ID.wo2}`); await shows(v, 'Pre-work walk'); await v.check(['mark the rooms, take the before photos'], ['Photos with the request'])
    click(v.container, 'Schedule the pre-work walk'); const d = await dialog(); const sel = d.querySelector('select'); fireEvent.change(sel, { target: { value: [...sel.options].find((o) => o.textContent.includes('Lee Lead')).value } })
    click(d, 'Schedule'); await shows(v, 'Pre-work inspection · Lee Lead'); await v.check(['Inspection fee $150.00'], ['Schedule the pre-work walk']); v.done()
    await admin("delete from work_inspections where kind = 'pre'"); await admin('update work_orders set status = $2 where id = $1', [ID.wo2, w.status])
  })
  it('material order sheet: counted from the plan, split rough-in and trim-out, finished by the pre-work walker', async () => {
    await admin("delete from walk_marks where job_id = $1 and kind = 'device'", [ID.job])
    let v = await open('owner', `/jobs/${ID.job}?tab=materials`); await shows(v, 'Material order sheet'); await v.check(['Rough-in materials', 'Trim-out materials', 'Not started', 'Whoever is assigned the pre-work walk is responsible', 'No symbols are on the plan yet'])
    await admin("insert into walk_marks (company_id, job_id, page, x, y, kind, item_id, symbol, qty, created_name) select j.company_id, j.id, 1, 0.2, 0.2, 'device', (select id from walk_items i where i.company_id = j.company_id and i.name = 'Add recessed can'), 'diamond:C', 6, 'T' from jobs j where j.id = $1", [ID.job])
    click(v.container, 'Count from the plan'); await shows(v, 'Box or housing: recessed can'); await v.check(['Fixture or trim: recessed can', 'In progress'])
    expect(v.container.querySelector('input[aria-label="Quantity of Box or housing: recessed can"]').value).toBe('6')
    const part = [...v.container.querySelectorAll('.matpart')].find((x) => x.textContent.startsWith('Trim-out')); const [m, qy] = part.querySelectorAll('form input')
    fireEvent.change(m, { target: { value: 'LED bulbs' } }); fireEvent.change(qy, { target: { value: '12' } }); click(part, 'Add'); await shows(v, 'LED bulbs'); await v.check(['added by Olive Owner']); v.done(); cleanup()
    // the pre-work walker (the other crew's lead) finishes the rough-in part from the walk itself
    await admin("insert into work_inspections (company_id, job_id, work_order_id, kind, assigned_to, scheduled_for, fee) select w.company_id, w.job_id, w.id, 'pre', (select id from profiles where email = 'lead2@crew.test'), now(), 150 from work_orders w where w.id = $1", [ID.wo])
    v = await open('lead2', '/crew'); await shows(v, 'Pre-work inspection: Lot 14 Sage Meadow'); click(v.container, 'Walk it and sign off'); const d = await dialog()
    await waitFor(() => expect(d.textContent).toContain('Box or housing: recessed can')); expect(d.textContent).toContain('The takeoff and the material order sheet are yours to finish'); expect(d.textContent).toContain('Lee Lead does the pre-work walk')
    const rough = [...d.querySelectorAll('.matpart')].find((x) => x.textContent.startsWith('Rough-in')); click(rough, 'Mark complete'); const c = await dialog(); click(c, 'Mark complete')
    await waitFor(() => expect(rough.isConnected ? d.textContent : '').toContain('Completed by Lee Lead')); v.done(); cleanup()
    // the crew doing the rough-in sees its list, read-only
    v = await open('lead1', `/crew/work-orders/${ID.wo}`); await shows(v, 'Materials: Rough-in'); await v.check(['Box or housing: recessed can', 'Complete'], ['LED bulbs', 'Mark complete', 'Count from the plan']); v.done(); cleanup()
    await see('owner', '/settings?tab=lists', [])
    await admin('delete from work_inspections where kind = $1', ['pre']); await admin('delete from material_lines'); await admin('delete from material_sheets'); await admin("delete from walk_marks where job_id = $1 and kind = 'device' and created_name = 'T'", [ID.job])
  })
  it('takeoff workspace: items and totals for the office, a new item, view-only for the crew, the pre-work walker can measure', async () => {
    await admin("delete from job_files where job_id = $1 and kind = 'plan'", [ID.job])
    await see('owner', `/takeoff/${ID.job}`, ['No plan to measure yet', 'Upload the plan as a PDF'])
    await admin("insert into job_files (company_id, job_id, kind, name, path) select company_id, id, 'plan', 'Plan.pdf', company_id || '/jobs/' || id || '/tk.pdf' from jobs where id = $1", [ID.job])
    let v = await open('owner', `/takeoff/${ID.job}`); await shows(v, 'Not measured yet')   // jsdom can't draw the PDF; the lists and tools still load
    await v.check(['Count', 'Area', 'Distance', 'Perimeter', 'Living area', 'Receptacles', 'Home runs', '+10% waste', 'Exterior walls', '× 9\' high', 'Under roof', '0 sq ft', 'Trace the living area', 'New item', 'Download the spreadsheet', 'Close'])
    click(v.container, 'New item'); const d = await dialog(); fireEvent.change(d.querySelector('input'), { target: { value: 'Panels' } })
    expect(d.textContent).toContain('Extra %'); expect(d.textContent).toContain('On the material order sheet'); click(d, 'Add item'); await shows(v, 'Panels'); v.done(); cleanup()
    // something measured (as the database test does it) shows in the totals
    await admin("insert into takeoff_sheets (company_id, job_id, file_path, page, sheet_no, title, scale, scale_label) select company_id, id, company_id || '/jobs/' || id || '/tk.pdf', 1, 'E1', 'Electrical plan', 1.0/18, '1/4\" = 1''-0\"' from jobs where id = $1", [ID.job])
    await admin("insert into takeoff_marks (company_id, sheet_id, item_id, kind, points) select s.company_id, s.id, i.id, i.kind, case i.kind when 'area' then '[[0,0],[720,0],[720,360],[0,360]]'::jsonb else '[[5,5],[9,9],[12,12]]'::jsonb end from takeoff_sheets s join takeoff_items i on i.company_id = s.company_id and i.name in ('Living area', 'Receptacles') where s.job_id = $1", [ID.job])
    await admin("insert into takeoff_marks (company_id, sheet_id, item_id, kind, points, status, confidence) select s.company_id, s.id, i.id, 'count', '[[40,40]]', 'suggested', 0.87 from takeoff_sheets s join takeoff_items i on i.company_id = s.company_id and i.name = 'Receptacles' where s.job_id = $1", [ID.job])
    v = await open('sched', `/takeoff/${ID.job}`); await shows(v, '800 SF'); await v.check(['3 EA', 'Under roof', '800 sq ft', 'Living area: 800', 'Not measured yet', 'Suggestions to review', '87% sure', 'Accept all 1', 'Marked-up plans (PDF)'], ['Put these on the job', 'New item', '4 EA'])
    click(v.container, 'Accept all 1'); await shows(v, '4 EA'); await v.check([], ['Suggestions to review']); v.done(); cleanup()
    v = await open('owner', `/takeoff/${ID.job}`); await shows(v, 'square feet are locked because a work order was issued'); await v.check(['On the job now: 2,650 sq ft'], ['Put these on the job']); v.done(); cleanup()
    v = await open('lead1', `/crew/takeoff/${ID.job}`); await shows(v, 'You can look at this takeoff'); await v.check(['800 SF', '4 EA'], ['New item', 'Put these on the job', 'Undo']); v.done(); cleanup()
    await admin("insert into work_inspections (company_id, job_id, work_order_id, kind, assigned_to, scheduled_for) select w.company_id, w.job_id, w.id, 'pre', (select id from profiles where email = 'lead1@crew.test'), now() from work_orders w where w.id = $1", [ID.wo])
    v = await open('lead1', `/crew/takeoff/${ID.job}`); await shows(v, 'Undo'); await v.check(['Count', 'Perimeter'], ['You can look at this takeoff', 'New item']); v.done(); cleanup()
    await admin("delete from work_inspections where kind = 'pre'"); await admin('delete from takeoff_sheets where job_id = $1', [ID.job]); await admin("delete from takeoff_items where name = 'Panels'"); await admin("delete from job_files where path like '%/tk.pdf'")
  })
  it('inspection fees: the office sees what is owed and marks it paid; the crew sees it on their pay screen', async () => {
    await admin("insert into work_inspections (company_id, job_id, work_order_id, kind, assigned_to, scheduled_for, fee, status, signed_name, signed_at, photos) select w.company_id, w.job_id, w.id, 'post', (select id from profiles where email = 'lead2@crew.test'), now(), 150, 'done', 'Lee Lead', now(), '[]' from work_orders w where w.id = $1", [ID.wo])
    let v = await open('owner', '/payables'); await shows(v, 'Inspection fees (1)'); await v.tab('Inspection fees (1)', ['Signed off, fee not paid', '$150.00', 'Lee Lead', 'Post-work', 'to pay', 'Lot 14 Sage Meadow']); v.done(); cleanup()
    await admin("insert into payment_runs (company_id, number, pay_date, total) select company_id, 9001, current_date, 150 from profiles where email = 'owner@a.test'")   // the fee in an open payment run
    await admin("update work_inspections set payment_run_id = (select id from payment_runs where number = 9001) where fee = 150 and signed_name = 'Lee Lead'")
    v = await open('owner', '/payables'); await shows(v, 'Inspection fees (1)'); await v.tab('Inspection fees (1)', ['In payment run 9001'], ['Mark paid'])
    await v.tab('Payment runs', ['Run 9001']); fireEvent.click([...v.container.querySelectorAll('tr.click')].find((r) => r.textContent.includes('Run 9001')))
    const rd = await waitFor(() => { const d = [...document.querySelectorAll('[role=dialog]')].pop(); if (!d || !d.textContent.includes('Post-work inspection fee')) throw new Error('no run dialog'); return d })
    expect(rd.textContent).toContain('Lee Lead'); expect(rd.textContent).toContain('Mark the run paid'); click(rd, 'Take out')
    await waitFor(async () => expect((await admin("select payment_run_id from work_inspections where fee = 150 and signed_name = 'Lee Lead'"))[0].payment_run_id).toBeNull())
    await admin('delete from payment_runs where number = 9001'); v.done(); cleanup()
    v = await open('owner', '/payables'); await shows(v, 'Inspection fees (1)'); await v.tab('Inspection fees (1)', ['to pay'])
    click(v.container, 'Mark paid'); await shows(v, 'Paid '); await v.check([], ['Mark paid']); v.done(); cleanup()
    await see('pm', '/payables', ['Inspection fees'], ['Mark paid'])
    v = await open('lead2', '/crew/pay'); await shows(v, 'Inspection fees'); await v.check(['Post-work inspection', '$150.00 paid', 'Lot 14 Sage Meadow']); v.done(); cleanup()
    await see('lead1', '/crew/pay', [], ['Inspection fees'])
    await admin("delete from work_inspections where kind = 'post' and fee = 150 and signed_name = 'Lee Lead'")
  })
  it('financials: a bill split between a job and overhead, paid, and showing on the job; vendors and the chart of accounts', async () => {
    let v = await open('owner', '/financials?tab=bills'); await shows(v, 'No bills yet'); await v.check(['Financial Command Center', 'accrual method', 'Open bills', 'Past due', 'Add a bill', 'Add a receipt'])
    await v.tab('Chart of accounts', ['1000', 'Operating checking', 'Accounts payable', 'Materials', 'Job cost', 'Overhead expense', 'the system posts here'])
    await v.tab('Vendors', ['Add the supply houses']); v.done(); cleanup()
    await admin("insert into vendors (company_id, name, terms_days, default_account_id) select a.company_id, 'Elliott Electric Supply', 15, a.id from fin_accounts a join profiles p on p.company_id = a.company_id where p.email = 'owner@a.test' and a.sys = 'materials'")
    v = await open('owner', '/financials?tab=bills'); await shows(v, 'No bills yet'); click(v.container, 'Add a bill'); let d = await dialog()
    const sel = (label) => d.querySelector(`select[aria-label="${label}"]`); const opt = (el, text) => [...el.options].find((o) => o.textContent.includes(text)).value
    const vend = d.querySelector('select'); fireEvent.change(vend, { target: { value: opt(vend, 'Elliott') } })
    await waitFor(() => expect(sel('Line 1 account').selectedOptions[0].textContent).toContain('Materials'))   // the vendor's usual account fills in
    fireEvent.change(sel('Line 1 job'), { target: { value: opt(sel('Line 1 job'), 'Lot 14 Sage Meadow') } }); fireEvent.change(sel('Line 1 phase'), { target: { value: 'rough' } })
    fireEvent.change(d.querySelector('input[aria-label="Line 1 amount"]'), { target: { value: '812.40' } })
    click(d, 'Add a line'); fireEvent.change(sel('Line 2 account'), { target: { value: opt(sel('Line 2 account'), 'Vehicle and fuel') } }); fireEvent.change(sel('Line 2 job'), { target: { value: '' } })
    fireEvent.change(d.querySelector('input[aria-label="Line 2 amount"]'), { target: { value: '60' } }); expect(d.textContent).toContain('Total $872.40')
    click(d, 'Save'); await shows(v, 'Elliott Electric Supply'); await v.check(['$872.40', 'J-1 Lot 14 Sage Meadow', 'Due ', '1 to pay'])
    fireEvent.click(v.container.querySelector('tr.click')); d = await dialog(); click(d, 'Mark paid'); fireEvent.change(d.querySelector('input[aria-label="Check or reference"]'), { target: { value: 'Check 1042' } }); click(d, 'Record the payment')
    await shows(v, 'Nothing matches'); fireEvent.change(v.container.querySelector('select[aria-label="Status"]'), { target: { value: 'paid' } }); await shows(v, 'Paid '); v.done(); cleanup()
    await see('owner', `/jobs/${ID.job}?tab=costs`, ['Elliott Electric Supply', '$812.40'])
    await see('pm', '/financials?tab=bills', ['Open bills'], ['Add a bill'])
    await see('sched', '/financials', ['Not available'])
    await admin('delete from bills'); await admin("delete from vendors where name = 'Elliott Electric Supply'")
  })
  it('bank statements: an OFX file is imported, one line matches by itself, one is matched to an open bill, one is entered as a cost', async () => {
    await see('owner', '/financials?tab=bank', ['Import this account’s statement', 'Operating checking', 'Import a statement', 'Nothing imported for this account yet'])
    const one = async (sql) => (await admin(sql))[0]
    const { co } = await one("select company_id as co from profiles where email = 'owner@a.test'")
    await admin("insert into vendors (company_id, name, default_account_id) select $1, 'Elliott Electric Supply', id from fin_accounts where company_id = $1 and sys = 'materials'", [co])
    await admin("insert into bills (company_id, vendor_id, number, bill_date, due_date, total, status, paid_on, paid_account_id) select $1, v.id, x.n, '2026-11-20', '2026-12-20', x.t, x.s, x.p, case when x.p is not null then (select id from fin_accounts where company_id = $1 and code = '1000') end from vendors v, (values ('A1', 500, 'paid', date '2026-12-01'), ('A2', 310.55, 'open', null)) x(n, t, s, p) where v.company_id = $1 and v.name = 'Elliott Electric Supply'", [co])
    await admin("insert into bill_lines (company_id, bill_id, account_id, amount) select b.company_id, b.id, (select id from fin_accounts where company_id = b.company_id and sys = 'materials'), b.total from bills b where b.company_id = $1", [co])
    const ofx = '<OFX><STMTTRN><TRNTYPE>CHECK<DTPOSTED>20261202<TRNAMT>-500.00<FITID>F1<CHECKNUM>1042<NAME>CHECK 1042</STMTTRN><STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261203<TRNAMT>-310.55<FITID>F2<NAME>ELLIOTT ELECTRIC</STMTTRN><STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261203<TRNAMT>-64.20<FITID>F3<NAME>QT 4412 FUEL</STMTTRN></OFX>'
    let v = await open('owner', '/financials?tab=bank'); await shows(v, 'Import a statement')
    const file = new File([ofx], 'december.qfx', { type: 'application/x-ofx' }); file.text = async () => ofx
    fireEvent.change(v.container.querySelector('input[type=file]'), { target: { files: [file] } })
    let d = await dialog(); await waitFor(() => expect(d.textContent).toContain('Import 3 lines')); expect(d.textContent).toContain('$874.75 out in 3'); expect(d.textContent).toContain('QT 4412 FUEL')
    click(d, 'Import 3 lines'); await shows(v, 'Bill: Elliott Electric Supply A2')
    await v.check(['To review', 'not paid yet; matching marks it paid', 'Nothing in the books for this amount', 'Enter what it was for', 'Set aside', '1 by themselves'], ['CHECK 1042'])   // the check matched by itself, so it isn't waiting
    click(v.container, 'Match'); await waitFor(() => expect(v.container.textContent).not.toContain('Bill: Elliott Electric Supply A2'))
    click(v.container, 'Enter what it was for'); d = await dialog(); expect(d.textContent).toContain('$64.20 out')
    const acct = d.querySelector('select'); fireEvent.change(acct, { target: { value: [...acct.options].find((o) => o.textContent.includes('Vehicle and fuel')).value } })
    await waitFor(() => expect(d.textContent).toContain('New vendor’s name')); fireEvent.change(d.querySelector('input[placeholder="QuikTrip"]'), { target: { value: 'QuikTrip' } }); click(d, 'Save')
    await shows(v, 'Nothing left to review'); fireEvent.change(v.container.querySelector('select[aria-label="Show"]'), { target: { value: 'matched' } })
    await shows(v, 'Matched by itself'); await v.check(['CHECK 1042', 'Receipt: QuikTrip · Vehicle and fuel', 'Bill: Elliott Electric Supply A2', 'Undo']); v.done(); cleanup()
    expect((await one("select status, paid_on::text from bills where number = 'A2'"))).toEqual({ status: 'paid', paid_on: '2026-12-03' })
    expect(await one("select b.kind, b.total::float as total, b.status from bills b join vendors v on v.id = b.vendor_id where v.name = 'QuikTrip'")).toEqual({ kind: 'receipt', total: 64.2, status: 'paid' })   // the receipt it made is with the bills
    await see('pm', '/financials?tab=bank', ['Matched'], ['Import a statement', 'Undo'])
    await admin('delete from bank_txns'); await admin('delete from bank_imports'); await admin('delete from bills'); await admin("delete from vendors where name in ('Elliott Electric Supply', 'QuikTrip')")
  })
  it('bank statements: one check for two bills, and a deposit for part of an invoice', async () => {
    const one = async (sql, a) => (await admin(sql, a))[0]
    const { co } = await one("select company_id as co from profiles where email = 'owner@a.test'")
    await admin("insert into vendors (company_id, name) values ($1, 'Elliott Electric Supply')", [co])
    await admin("insert into bills (company_id, vendor_id, number, bill_date, due_date, total) select $1, v.id, x.n, '2026-11-20', '2026-12-20', x.t from vendors v, (values ('M1', 120), ('M2', 80.5)) x(n, t) where v.company_id = $1 and v.name = 'Elliott Electric Supply'", [co])
    await admin("insert into bill_lines (company_id, bill_id, account_id, amount) select b.company_id, b.id, (select id from fin_accounts where company_id = b.company_id and sys = 'materials'), b.total from bills b where b.company_id = $1", [co])
    const inv = await one("insert into invoices (company_id, job_id, number, title, issue_date, due_date, total, status) select $1, id, 9902, 'Part payment test', '2026-11-25', '2026-12-05', 1000, 'sent' from jobs where company_id = $1 order by created_at limit 1 returning id, number, 0::float as paid", [co])
    await admin("insert into bank_txns (company_id, account_id, txn_date, amount, description, fit_id, check_no) select $1, id, x.d, x.a, x.t, x.f, x.c from fin_accounts, (values (date '2026-12-02', -200.50, 'CHECK 2001', 'M-1', '2001'), (date '2026-12-03', 300.00, 'MOBILE DEPOSIT', 'M-2', '')) x(d, a, t, f, c) where company_id = $1 and code = '1000'", [co])
    let v = await open('owner', '/financials?tab=bank'); await shows(v, 'CHECK 2001'); await v.check(['Several bills', 'Several invoices, or part of one'])
    click(v.container, 'Several bills'); let d = await dialog(); await waitFor(() => expect(d.textContent).toContain('Elliott Electric Supply M2')); expect(d.textContent).toContain('$200.50 out')
    fireEvent.click(d.querySelector('input[aria-label="Elliott Electric Supply M1"]')); await waitFor(() => expect(d.textContent).toContain('$80.50 of the line is still unaccounted for'))
    fireEvent.click(d.querySelector('input[aria-label="Elliott Electric Supply M2"]')); await waitFor(() => expect(d.textContent).toContain('2 bills, adding up to the line exactly')); click(d, 'Match')
    await waitFor(() => expect(v.container.textContent).not.toContain('Several bills'))
    click(v.container, 'Several invoices, or part of one'); d = await dialog(); await waitFor(() => expect(d.textContent).toContain(`INV-${inv.number}`))
    fireEvent.click([...d.querySelectorAll('input[type=checkbox]')].find((c) => c.getAttribute('aria-label').startsWith(`INV-${inv.number} `)))
    const amt = await waitFor(() => { const i = [...d.querySelectorAll('input')].find((c) => (c.getAttribute('aria-label') || '').startsWith(`Amount for INV-${inv.number} `)); if (!i) throw new Error('no amount'); return i })
    expect(amt.value).toBe('300'); await waitFor(() => expect(d.textContent).toContain('1 invoice, adding up to the line exactly')); click(d, 'Match')
    await shows(v, 'Nothing left to review'); fireEvent.change(v.container.querySelector('select[aria-label="Show"]'), { target: { value: 'matched' } })
    await shows(v, `Part of invoice INV-${inv.number}`); await v.check(['2 bills: Elliott Electric Supply M1, Elliott Electric Supply M2']); v.done(); cleanup()
    expect(await one("select count(*)::int as n from bills where number in ('M1', 'M2') and status = 'paid' and paid_on = '2026-12-02'")).toEqual({ n: 2 })
    expect(await one('select status, paid_amount::float as paid from invoices where id = $1', [inv.id])).toEqual({ status: 'sent', paid: inv.paid + 300 })
    await admin("update invoices set status = 'draft', paid_amount = 0, paid_on = null where id = $1", [inv.id]); await admin('delete from invoices where id = $1', [inv.id])
    await admin('delete from bank_txns'); await admin('delete from bills'); await admin("delete from vendors where name = 'Elliott Electric Supply'")
  })
  it('a bill paid in part stays open for the rest, and the part can be taken back', async () => {
    const one = async (sql, a) => (await admin(sql, a))[0]
    const { co } = await one("select company_id as co from profiles where email = 'owner@a.test'")
    await admin("insert into vendors (company_id, name) values ($1, 'Elliott Electric Supply')", [co])
    await admin("insert into bills (company_id, vendor_id, number, bill_date, due_date, total) select $1, v.id, 'PP9', '2026-11-20', '2026-12-20', 1000 from vendors v where v.company_id = $1 and v.name = 'Elliott Electric Supply'", [co])
    await admin("insert into bill_lines (company_id, bill_id, account_id, amount) select b.company_id, b.id, (select id from fin_accounts where company_id = b.company_id and sys = 'materials'), b.total from bills b where b.number = 'PP9'")
    let v = await open('owner', '/financials?tab=bills'); await shows(v, 'PP9'); fireEvent.click([...v.container.querySelectorAll('tr.click')].find((r) => r.textContent.includes('PP9')))
    let d = await dialog(); click(d, 'Mark paid, or pay part'); const amt = await waitFor(() => { const i = d.querySelector('input[aria-label="Amount paid"]'); if (!i) throw new Error('no amount'); return i })
    expect(amt.value).toBe('1000'); expect(d.textContent).toContain('Record the payment'); fireEvent.change(amt, { target: { value: '400' } }); await waitFor(() => expect(d.textContent).toContain('Record the part payment')); click(d, 'Record the part payment')
    await shows(v, 'Part paid · $600.00 left'); await v.check(['$600.00'])
    expect(await one("select status, paid_amount::float as paid from bills where number = 'PP9'")).toEqual({ status: 'open', paid: 400 })
    fireEvent.click([...v.container.querySelectorAll('tr.click')].find((r) => r.textContent.includes('PP9'))); d = await dialog()
    await waitFor(() => expect(d.textContent).toContain('Part payments · $400.00 paid, $600.00 left')); expect(d.textContent).toContain('Pay the $600.00 left, or part of it'); click(d, 'Take back')
    await waitFor(async () => expect((await one("select paid_amount::float as paid from bills where number = 'PP9'")).paid).toBe(0)); v.done(); cleanup()
    await admin('delete from bills'); await admin("delete from vendors where name = 'Elliott Electric Supply'")
  })
  it('profit and loss: the company and a job, a figure opens to its documents; an account reconciles to its statement', async () => {
    const one = async (sql, a) => (await admin(sql, a))[0]
    const { co } = await one("select company_id as co from profiles where email = 'owner@a.test'")
    let v = await open('owner', '/financials?tab=reports&period=all'); await shows(v, 'Gross profit')
    await v.check(['Income', 'Job costs', 'Net profit', 'Overhead', 'By job', 'The whole company', 'Accrual method', '4000 Contract income', '5100 Crews and subcontractors'])
    const row = [...v.container.querySelectorAll('tr.click')].find((r) => r.textContent.includes('5100 Crews')); fireEvent.click(row)
    let d = await dialog(); await waitFor(() => expect(d.textContent).toContain('Crew invoice')); expect(d.textContent).toMatch(/\d+ lines?/); click(d, 'Close')
    const jobRow = [...v.container.querySelectorAll('tr.click')].find((r) => r.textContent.includes('J-')); fireEvent.click(jobRow)
    await shows(v, 'Profit and loss for the job'); await v.check(['Back to the whole company', 'Open this job’s budget and costs'], ['Net profit', 'By job']); v.done(); cleanup()
    await see('sched', '/financials?tab=reports', [], ['Gross profit'])
    v = await open('owner', '/financials?tab=balance'); await shows(v, 'Liabilities and equity')
    await v.check(['Assets', '1000 Operating checking', '1200 Accounts receivable', 'invoices not yet collected', 'Crew pay owed', 'Total equity', 'Owed to the company', 'Bills to pay', 'Not due yet', 'Payroll clearing'])
    const cells = (label) => [...v.container.querySelectorAll('tr')].find((r) => r.firstChild?.textContent.startsWith(label)).lastChild.textContent
    expect(cells('Total assets')).toBe(cells('Liabilities and equity'))   // it balances on the screen too
    fireEvent.click([...v.container.querySelectorAll('tr.click')].find((r) => r.textContent.includes('1200 Accounts receivable')))
    d = await dialog(); await waitFor(() => expect(d.textContent).toContain('Invoice INV-')); expect(d.textContent).toContain('Customer invoice'); v.done(); cleanup()
    await admin("insert into bank_txns (company_id, account_id, txn_date, amount, description, fit_id, status) select $1, id, x.d, x.a, x.t, x.f, 'ignored' from fin_accounts, (values (date '2026-11-03', -120.00, 'HARDWARE', 'R1'), (date '2026-11-20', 2000.00, 'DEPOSIT', 'R2')) x(d, a, t, f) where company_id = $1 and code = '1000'", [co])
    v = await open('owner', '/financials?tab=bank'); await shows(v, 'Reconcile to a statement'); click(v.container, 'Reconcile to a statement')
    d = await dialog(); await waitFor(() => expect(d.textContent).toContain('Set the opening balance'))
    let inp = d.querySelectorAll('input'); fireEvent.change(inp[0], { target: { value: '2026-10-31' } }); fireEvent.change(inp[1], { target: { value: '1000' } }); click(d, 'Set the opening balance')
    await waitFor(() => expect(d.textContent).toContain('Balance by the books')); expect(d.textContent).toContain('$2,880.00')
    inp = d.querySelectorAll('input'); fireEvent.change(inp[0], { target: { value: '2026-11-30' } }); fireEvent.change(inp[1], { target: { value: '2900' } }); click(d, 'Reconcile')
    await waitFor(() => expect(d.textContent).toContain('Off by $20.00'))
    fireEvent.change(d.querySelectorAll('input')[1], { target: { value: '2880' } }); click(d, 'Reconcile')
    await waitFor(() => expect(d.textContent).toContain('Reconciled. The 2 statement lines')); await waitFor(() => expect(d.textContent).toContain('Reconciled by')); v.done(); cleanup()
    expect(await one("select statement_balance::float as b, lines from bank_recons")).toEqual({ b: 2880, lines: 2 })
    await admin('delete from bank_recons'); await admin('delete from bank_txns'); await admin("update fin_accounts set opening_balance = 0, opening_date = null")
  })
  it('estimate: quantities measured on the plans come in as lines', async () => {
    const one = async (sql, a) => (await admin(sql, a))[0]
    const { co } = await one("select company_id as co from profiles where email = 'owner@a.test'")
    const lead = (await one("insert into leads (company_id, title) values ($1, 'Takeoff to estimate') returning id", [co])).id
    const est = (await one("insert into estimates (company_id, lead_id, name) values ($1, $2, 'Takeoff to estimate') returning id", [co, lead])).id
    await see('owner', `/estimates/${est}`, ['From the takeoff'])
    await admin("insert into takeoff_sheets (company_id, lead_id, file_path, page, sheet_no) values ($1::uuid, $2::uuid, $1::text || '/leads/' || $2::text || '/p.pdf', 1, 'E1')", [co, lead])
    await admin("insert into takeoff_marks (company_id, sheet_id, item_id, kind, points) select s.company_id, s.id, i.id, 'count', '[[5,5],[9,9],[12,12]]' from takeoff_sheets s join takeoff_items i on i.company_id = s.company_id and i.name = 'Receptacles' where s.lead_id = $1", [lead])
    const v = await open('owner', `/estimates/${est}`); await shows(v, 'From the takeoff'); click(v.container, 'From the takeoff')
    const d = await dialog(); await waitFor(() => expect(d.textContent).toContain('Receptacles')); expect(d.textContent).toContain('3 EA'); expect(d.textContent).toContain('Open the takeoff')
    fireEvent.change(d.querySelector('select[aria-label="Where Receptacles goes"]'), { target: { value: 'new' } }); click(d, 'Use 1 quantity')
    await waitFor(() => expect([...v.container.querySelectorAll('input')].some((i) => i.value === 'Receptacles')).toBe(true)); expect([...v.container.querySelectorAll('input')].some((i) => i.value === '3')).toBe(true); v.done(); cleanup()
    await admin('delete from takeoff_sheets where lead_id = $1', [lead]); await admin('delete from estimates where id = $1', [est]); await admin('delete from leads where id = $1', [lead])
  })
  it('every home page has the work map and a calendar; the office sees crews as rows, with conflicts, manpower and moving a work order', async () => {
    const one = async (sql, a) => (await admin(sql, a))[0]
    await admin("insert into schedule_items (company_id, employee_id, job_id, work_date, task) select p.company_id, p.id, $1, (now() at time zone 'America/Chicago')::date, x.t from profiles p, (values ('Calendar test task'), ('Second test task')) x(t) where p.role = 'employee' and p.full_name like 'Manny%'", [ID.job])
    const was = await one('select status, scheduled_start::text as s, scheduled_end::text as e from work_orders where id = $1', [ID.wo])
    await admin("update work_orders set status = 'scheduled', scheduled_start = (now() at time zone 'America/Chicago')::date, scheduled_end = (now() at time zone 'America/Chicago')::date + 1 where id = $1", [ID.wo])
    await admin("update crews set specialty = 'Residential', headcount = 4 where id = $1", [ID.crew1])
    await admin("with l as (insert into leads (company_id, title, address, city) select company_id, 'Today visit lead', '5 Oak St', 'Celina' from profiles where email = 'owner@a.test' returning id, company_id) insert into lead_visits (company_id, lead_id, kind, at) select company_id, id, 'site_visit', now() from l")
    let v = await open('owner', '/'); await shows(v, 'Work map and schedule'); await shows(v, 'Calendar test task')
    await shows(v, 'Site visit: Today visit lead')   // today's site visits are in the Today list
    await v.check(['Everyone', 'Mine', 'Day', 'Week', 'Month', 'Today', 'Assigned crew', 'All field crews', 'Manpower', 'people booked of', 'Residential · 4 people', 'Drag one to another day', 'scheduling conflict', 'is double-booked', 'Second test task'])
    const cal = v.container.querySelector('.mywork')
    expect(cal.querySelectorAll('.sb-head .sb-day').length).toBe(7); expect(cal.querySelectorAll('.sb-bar.bad').length).toBe(2)   // the two 8-hour days on one person
    const bar = [...cal.querySelectorAll('.sb-bar')].find((b) => b.getAttribute('title').includes('2d') || b.textContent.includes('2d')); expect(bar, 'the two-day work order is a bar').toBeTruthy(); expect(bar.getAttribute('draggable')).toBe('true')
    fireEvent.click(bar); await waitFor(() => expect(cal.querySelector('.sb-detail')).toBeTruthy()); const det = cal.querySelector('.sb-detail')
    expect(det.textContent).toMatch(/Work order #\d+/); expect(det.textContent).toContain('Assigned crew'); expect(det.textContent).toContain('2 days'); expect(det.textContent).toContain('Open the work order')
    click(det, 'A day later'); await waitFor(async () => expect((await one("select (scheduled_start - (now() at time zone 'America/Chicago')::date) as d, scheduled_end - scheduled_start as n from work_orders where id = $1", [ID.wo]))).toEqual({ d: 1, n: 1 }))
    // work that follows other work: link a second work order after this one, move this one, and the second is offered along
    const o = await one("select id, number, status, scheduled_start::text as s, scheduled_end::text as e from work_orders where company_id = (select company_id from work_orders where id = $1) and id <> $1 and status not in ('draft','declined','expired','void') order by number limit 1", [ID.wo])
    const me = await one('select number from work_orders where id = $1', [ID.wo])
    await admin("update work_orders set status = 'scheduled', scheduled_start = (now() at time zone 'America/Chicago')::date, scheduled_end = (now() at time zone 'America/Chicago')::date where id = $1", [o.id])
    await admin("update work_orders set scheduled_start = (now() at time zone 'America/Chicago')::date, scheduled_end = (now() at time zone 'America/Chicago')::date + 1 where id = $1", [ID.wo])
    click(cal, 'Month'); click(cal, 'Week'); const barOf = (n) => waitFor(() => { const b = [...cal.querySelectorAll('.sb-bar')].find((x) => x.getAttribute('title').startsWith(`WO-${n} `)); if (!b) throw new Error(`no bar for WO-${n}`); return b })
    fireEvent.click(await barOf(o.number)); await waitFor(() => expect(cal.querySelector('.sb-detail')?.textContent).toContain(`Work order #${o.number}`))
    const fsel = cal.querySelector('select[aria-label="This work order follows"]'); fireEvent.change(fsel, { target: { value: ID.wo } })
    await waitFor(() => expect(cal.querySelector('.sb-detail')?.textContent).toContain(`Follows WO-${me.number}`)); await shows(v, `finishes`)   // it starts before the one it follows ends: listed as a conflict
    expect((await barOf(o.number)).textContent).toContain('↳')
    fireEvent.click(await barOf(me.number)); await waitFor(() => expect(cal.querySelector('.sb-detail')?.textContent).toContain(`Then WO-${o.number}`))
    click(cal.querySelector('.sb-detail'), 'A day later')
    let fd = await waitFor(() => { const x = [...document.querySelectorAll('[role=dialog]')].pop(); if (!x || !/Move what follows|scheduling conflict/.test(x.textContent)) throw new Error('no dialog'); return x })
    if (/scheduling conflict/.test(fd.textContent)) { click(fd, 'Move it anyway'); fd = await waitFor(() => { const x = [...document.querySelectorAll('[role=dialog]')].pop(); if (!x || !/Move what follows/.test(x.textContent)) throw new Error('no follow dialog'); return x }) }
    expect(fd.textContent).toContain(`WO-${o.number}`); click(fd, 'Move it')
    await waitFor(async () => expect((await one("select (scheduled_start - (now() at time zone 'America/Chicago')::date) as d from work_orders where id = $1", [o.id])).d).toBe(3))
    await admin('delete from wo_links'); await admin('update work_orders set status = $2, scheduled_start = $3, scheduled_end = $4 where id = $1', [o.id, o.status, o.s, o.e])
    // recurring days for an employee: every weekday for two weeks, then the rest of the run removed
    click(cal, 'Schedule an employee'); let sd = await dialog(); const sels = sd.querySelectorAll('select')
    fireEvent.change(sels[0], { target: { value: [...sels[0].options].find((o) => o.textContent.startsWith('Manny')).value } }); fireEvent.change(sels[1], { target: { value: ID.job } })
    fireEvent.change(sd.querySelector('input[type=date]'), { target: { value: '2031-07-07' } }); fireEvent.change(sels[2], { target: { value: 'weekdays' } })
    await waitFor(() => expect(sd.querySelectorAll('input[type=date]').length).toBe(2)); fireEvent.change(sd.querySelectorAll('input[type=date]')[1], { target: { value: '2031-07-18' } })
    fireEvent.change(sd.querySelector('input[placeholder^="Pull wire"]'), { target: { value: 'Run test' } }); await waitFor(() => expect(sd.textContent).toContain('Schedule 10 days')); click(sd, 'Schedule 10 days')
    await waitFor(async () => expect((await one("select count(*)::int as n, count(distinct series_id)::int as s from schedule_items where task = 'Run test'"))).toEqual({ n: 10, s: 1 }))
    // bring the run's first day into this week, next to today, to click it: tomorrow, or yesterday on a Saturday, when tomorrow starts next week
    const sat = (await one("select extract(dow from (now() at time zone 'America/Chicago')::date)::int as d")).d === 6
    await admin(`update schedule_items set work_date = (now() at time zone 'America/Chicago')::date ${sat ? '- 1' : '+ 1'} where task = 'Run test' and work_date = '2031-07-07'`)
    click(cal, 'Month'); click(cal, 'Week'); await shows(v, 'Run test')
    fireEvent.click([...cal.querySelectorAll('.sb-bar')].find((b) => b.textContent.includes('Run test'))); await waitFor(() => expect(cal.querySelector('.sb-detail')?.textContent).toContain('In-house scheduled day'))
    // moving it onto a day the person is already booked is a warning that asks first
    click(cal.querySelector('.sb-detail'), sat ? 'A day later ›' : '‹ A day earlier'); let wd = await dialog(); expect(wd.textContent).toContain('This makes a scheduling conflict'); expect(wd.textContent).toContain('is double-booked'); click(wd, 'Move it anyway')
    await waitFor(async () => expect((await one("select count(*)::int as n from schedule_items where task = 'Run test' and work_date = (now() at time zone 'America/Chicago')::date")).n).toBe(1))
    await waitFor(() => expect(cal.querySelector('.sb-detail')?.textContent).toContain('Remove this and the rest of the run'))
    expect(cal.querySelector('.sb-detail').textContent).toContain('Remove this and the rest of the run'); click(cal.querySelector('.sb-detail'), 'Remove this and the rest of the run'); click(await dialog(), 'Remove them')
    await waitFor(async () => expect((await one("select count(*)::int as n from schedule_items where task = 'Run test'")).n).toBe(0))
    click(cal, 'Month'); await waitFor(() => expect(cal.querySelector('.cal-month')).toBeTruthy()); expect(cal.querySelectorAll('.cal-cell').length % 7).toBe(0); expect(cal.querySelector('.cal-cell.today').textContent).toContain('Calendar test task')
    click(cal, 'Mine'); await waitFor(() => expect(cal.querySelector('.cal-cell.today').textContent).not.toContain('Calendar test task')); click(cal, 'Everyone')
    fireEvent.click(cal.querySelector('.cal-cell.today .cal-num')); await waitFor(() => expect(cal.querySelector('.cal-month')).toBeNull()); await shows(v, 'Everything on this day'); await waitFor(() => expect(cal.querySelectorAll('.sb-head .sb-day').length).toBe(1)); expect(cal.textContent).toContain('Manny')
    click(cal, 'Week'); v.done(); cleanup()
    await see('sched', '/', ['Assigned crew', 'Drag one to another day']); await see('acct', '/', ['Assigned crew'], ['Drag one to another day'])
    v = await open('emp', '/field'); await shows(v, 'My work: map and schedule'); await shows(v, 'Calendar test task'); await v.check(['Day', 'Week', 'Month'], ['Everyone', '$', 'Assigned crew']); v.done(); cleanup()
    v = await open('lead1', '/crew'); await shows(v, 'My work: map and schedule'); await v.check(['Day', 'Week', 'Month'], ['Calendar test task', 'Everyone', 'Assigned crew']); v.done(); cleanup()
    await see('est', '/', ['Work map and schedule'], ['Calendar test task'])
    await admin("delete from schedule_items where task in ('Calendar test task', 'Second test task')"); await admin("delete from leads where title = 'Today visit lead'"); await admin('update work_orders set status = $2, scheduled_start = $3, scheduled_end = $4 where id = $1', [ID.wo, was.status, was.s, was.e])
    await admin("update crews set specialty = '', headcount = 1")
  })
  it('work order page: order of work, the gap between, and the warnings when a date is set', async () => {
    const one = async (sql, a) => (await admin(sql, a))[0]
    const o = await one("select id, number, status, scheduled_start::text as s, scheduled_end::text as e, target_start::text as ts, target_end::text as te from work_orders where company_id = (select company_id from work_orders where id = $1) and id <> $1 and status not in ('draft','declined','expired','void') order by number limit 1", [ID.wo])
    const me = await one('select number, status, scheduled_start::text as s, scheduled_end::text as e from work_orders where id = $1', [ID.wo])
    await admin("update work_orders set status = 'scheduled', scheduled_start = '2031-10-06', scheduled_end = '2031-10-08' where id = $1", [ID.wo])
    await admin("update work_orders set status = 'accepted', scheduled_start = null, scheduled_end = null, proposed_start = null, target_start = '2031-10-20', target_end = '2031-10-21' where id = $1", [o.id])
    let v = await open('owner', `/work-orders/${o.id}`); await shows(v, 'Order of work'); await v.check(['This work order isn’t tied to any other', 'Follows other work…'])
    fireEvent.change(v.container.querySelector('select[aria-label="This work order follows"]'), { target: { value: ID.wo } })
    await shows(v, `Follows WO-${me.number}`); const gap = await waitFor(() => { const i = v.container.querySelector('.wolinks input'); if (!i) throw new Error('no gap box'); return i })
    fireEvent.change(gap, { target: { value: '2' } }); fireEvent.blur(gap); await waitFor(async () => expect((await one('select lag_days from wo_links where after_id = $1', [o.id])).lag_days).toBe(2))
    // scheduling it the day after the earlier work ends breaks the two-day gap: it says so, and can be done anyway
    click(v.container, 'Schedule'); let d = await dialog(); const dates = d.querySelectorAll('input[type=date]'); fireEvent.change(dates[0], { target: { value: '2031-10-09' } }); fireEvent.change(dates[1], { target: { value: '2031-10-10' } }); click(d, 'Schedule')
    const warn = await waitFor(() => { const x = [...document.querySelectorAll('[role=dialog]')].pop(); if (!x || !x.textContent.includes('Before you schedule this')) throw new Error('no warning'); return x })
    expect(warn.textContent).toContain(`It follows WO-${me.number}`); expect(warn.textContent).toContain('at least 2 days after'); click(warn, 'Schedule anyway')
    await waitFor(async () => expect((await one('select status, scheduled_start::text as s from work_orders where id = $1', [o.id]))).toEqual({ status: 'scheduled', s: '2031-10-09' })); v.done(); cleanup()
    // from the earlier work order's page: it lists what comes next, and moving it later offers to move that along
    v = await open('owner', `/work-orders/${ID.wo}`); await shows(v, `Then WO-${o.number}`); await v.check(['starts before this is finished', '2 days after this'])
    click(v.container, 'Reschedule'); d = await dialog(); const d2 = d.querySelectorAll('input[type=date]'); fireEvent.change(d2[0], { target: { value: '2031-10-08' } }); fireEvent.change(d2[1], { target: { value: '2031-10-10' } }); click(d, 'Schedule')
    let nx = await waitFor(() => { const x = [...document.querySelectorAll('[role=dialog]')].pop(); if (!x || !/Before you schedule this|Move what follows/.test(x.textContent)) throw new Error('no dialog'); return x })
    if (nx.textContent.includes('Before you schedule this')) { expect(nx.textContent).toContain(`WO-${o.number}`); click(nx, 'Schedule anyway'); nx = await waitFor(() => { const x = [...document.querySelectorAll('[role=dialog]')].pop(); if (!x || !x.textContent.includes('Move what follows')) throw new Error('no follow dialog'); return x }) }
    click(nx, 'Move it'); await waitFor(async () => expect((await one('select scheduled_start::text as s, scheduled_end::text as e from work_orders where id = $1', [o.id]))).toEqual({ s: '2031-10-13', e: '2031-10-14' })); v.done(); cleanup()   // Oct 10 + 1 + 2 days' gap
    await see('acct', `/work-orders/${o.id}`, [`Follows WO-${me.number}`], ['Follows other work…', 'Also follows…', 'Remove'])
    await admin('delete from wo_links'); await admin('update work_orders set status = $2, scheduled_start = $3, scheduled_end = $4 where id = $1', [ID.wo, me.status, me.s, me.e])
    await admin('update work_orders set status = $2, scheduled_start = $3, scheduled_end = $4, target_start = $5, target_end = $6 where id = $1', [o.id, o.status, o.s, o.e, o.ts, o.te])
  })
  it('the top bar finds jobs, customers and work orders, shows who is signed in, and the menu folds', async () => {
    const v = await open('owner', '/jobs'); await shows(v, 'Every house and project')
    expect(v.container.querySelector('.who-text').textContent).toContain('Owner')
    const box = v.container.querySelector('.gsearch input'); fireEvent.focus(box); fireEvent.change(box, { target: { value: 'Sage (Meadow)' } })   // brackets and commas in what's typed can't break the lookup
    await waitFor(() => expect(v.container.querySelector('.gsearch-pop')?.textContent || '').toContain('Lot 14 Sage Meadow'), { timeout: 5000 })
    const pop = v.container.querySelector('.gsearch-pop'); expect(pop.textContent).toContain('Job'); expect(pop.textContent).toContain('Work order'); expect(pop.textContent).toContain('Estimate')
    fireEvent.change(box, { target: { value: 'bluebonnet' } }); await waitFor(() => expect(v.container.querySelector('.gsearch-pop')?.textContent || '').toContain('CustomerBluebonnet Homes'), { timeout: 5000 })
    fireEvent.keyDown(box, { key: 'Enter' }); await shows(v, 'Contacts')   // Enter opens the first match, the customer
    fireEvent.change(v.container.querySelector('.gsearch input'), { target: { value: 'zzqq' } }); await waitFor(() => expect(v.container.querySelector('.gsearch-pop')?.textContent || '').toContain('Nothing matches'), { timeout: 5000 })
    const shell = v.container.querySelector('.shell'); fireEvent.click(v.container.querySelector('.rail-fold')); expect(shell.className).toMatch(/rail-(slim|wide)/); const first = shell.className
    fireEvent.click(v.container.querySelector('.rail-fold')); expect(shell.className).not.toBe(first); v.done()
  })
  it('Ask CircuitIQ answers from what the role may see, keeps the conversation, and counts the questions', async () => {
    const v = await open('owner', '/ask'); await v.check(['Ask CircuitIQ', 'Which jobs are at risk of going over budget?', 'Which crews have room next week?', 'Which leads need a follow-up?', 'This month: 0 of 1500 questions used', 'Suggested actions'])
    click(v.container, 'Who owes us money, and how late is it?')
    await shows(v, 'Stand-in answer for owner'); await shows(v, 'books included'); await shows(v, 'earlier turns 0'); await shows(v, 'This month: 1 of 1500')
    const box = v.container.querySelector('.ask-box input'); fireEvent.change(box, { target: { value: 'And the oldest one?' } }); fireEvent.submit(v.container.querySelector('.ask-box'))
    await shows(v, 'earlier turns 2'); expect(v.container.querySelectorAll('.ask-turn').length).toBe(4)
    click(v.container, 'Start over'); await waitFor(() => expect(v.container.querySelectorAll('.ask-turn').length).toBe(0)); v.done()
    const sc = await open('sched', '/ask'); await sc.check(['Which crews have room next week?'], ['Who owes us money', 'Which leads need a follow-up?', 'questions used'])
    click(sc.container, 'Which crews have room next week?'); await shows(sc, 'Stand-in answer for scheduler'); await shows(sc, 'books not included'); sc.done()
    const [n] = await admin("select count(*)::int as n, count(distinct user_id)::int as people from ai_usage"); expect(n).toEqual({ n: 3, people: 2 })
  })
  it('Financial Command Center: the year in six figures, by month, by cost, by job, and who owes what', async () => {
    const v = await open('owner', '/financials'); await v.check(['Financial Command Center', 'Revenue', 'Job costs', 'Gross profit', 'Net profit', 'Cash', 'Receivables', 'Revenue vs. expenses', 'Cost breakdown', 'Job profitability', 'Aging receivables', 'Not due yet', 'Over 90 days', 'This year'])
    expect(v.container.querySelectorAll('.tiles.six .tile').length).toBe(6); expect(v.container.querySelectorAll('.finchart rect.rev').length).toBe(new Date().getMonth() + 1)
    fireEvent.change(v.container.querySelector('select[aria-label="Period"]'), { target: { value: 'last' } }); await shows(v, 'January 1 to December 31'); await waitFor(() => expect(v.container.querySelectorAll('.finchart rect.rev').length).toBe(12)); v.done()
    await see('pm', '/financials', ['Job profitability', 'Aging receivables']); await see('sched', '/financials', ['Not available'])
  })
  it('Master Schedule: service calls sit on the tech’s row, move by a day, and unscheduled ones are listed at the side', async () => {
    const day = new Date().toLocaleDateString('en-CA')
    await admin(`insert into service_calls (company_id, number, kind, status, job_id, own_job, problem, city, scheduled_for, time_window, assigned_to, created_name)
      select j.company_id, n, 'service', case when n = 9001 then 'scheduled' else 'new' end, j.id, false, case when n = 9001 then 'Porch light flickers' else 'Dead outlet in the garage' end, 'Celina', case when n = 9001 then $1::date end, '8 to 10 am', case when n = 9001 then $2::uuid end, 'Test'
      from jobs j, (values (9001), (9002)) x(n) where j.id = $3`, [day, U.emp.id, ID.job])
    try {
      const v = await open('sched', '/schedule'); await v.check(['Master Schedule', 'SC-9002 Service call', 'Dead outlet in the garage', 'No date or person'])
      const bar = await waitFor(() => { const b = [...v.container.querySelectorAll('.sb-bar.svc')].find((x) => x.textContent.includes('SC-9001 Service')); if (!b) throw new Error('no service bar'); return b })
      fireEvent.click(bar); await shows(v, 'Open the service call'); await v.check(['Service call SC-9001', 'Porch light flickers', '8 to 10 am'], ['double-booked'])
      click(v.container, 'A day later'); await shows(v, 'SC-9001 moved to')
      const [c] = await admin("select (scheduled_for - $1::date) d, status, problem, time_window from service_calls where number = 9001", [day])
      expect(c).toEqual({ d: 1, status: 'scheduled', problem: 'Porch light flickers', time_window: '8 to 10 am' }); v.done()
    } finally { await admin("delete from notifications where link like '/field/service/%' and title like 'Service call SC-900%'; delete from service_calls where number in (9001, 9002)") }
  })
  it('Master Schedule: the week by crew, booked days, unassigned work at the side, and the detail panel', async () => {
    const v = await open('owner', '/schedule'); await v.check(['Master Schedule', 'Unassigned work', 'Assign work', 'Assigned crew', 'Manpower', 'Today', 'Week', 'Day'])
    await waitFor(() => expect(v.container.querySelectorAll('.sb-head .sb-day').length).toBe(7)); expect(v.container.querySelector('.sb-load').textContent).toMatch(/Booked \d of 5 days/)
    expect(v.container.querySelector('.sbx.side')).toBeTruthy(); const un = v.container.querySelector('.msched-un'); expect(un.querySelectorAll('.un-card').length + (/(Every ready house)/.test(un.textContent) ? 1 : 0)).toBeGreaterThan(0)
    const bar = v.container.querySelector('.sb-bar'); if (bar) { fireEvent.click(bar); await waitFor(() => expect(v.container.querySelector('.sbx.side.has-detail .sb-detail')).toBeTruthy()) }
    click(v.container, 'Day'); await waitFor(() => expect(v.container.querySelectorAll('.sb-head .sb-day').length).toBe(1)); expect(v.container.querySelector('.sb-load')).toBeNull(); v.done()
    await see('sched', '/schedule', ['Master Schedule', 'Unassigned work']); await see('est', '/schedule', ['Not available'])
  })
  it('the top of a job: action buttons, four money figures, the lifecycle and next actions', async () => {
    const v = await open('owner', `/jobs/${ID.job}`); await v.check(['Create work order', 'Log cost', 'Bill customer', 'Contract amount', 'Billed to date', 'Cost to date', 'Margin so far', 'Project lifecycle', 'Pre-construction', 'Closeout'])
    expect(v.container.querySelectorAll('.life-step').length).toBe(5); expect(v.container.querySelectorAll('.life-step.now, .life-step.done').length).toBeGreaterThan(0)
    click(v.container, 'Bill customer'); await waitFor(() => expect(v.container.querySelector('.tabs button.on').textContent).toBe('Billing')); v.done()
    await see('sched', `/jobs/${ID.job}`, ['Project lifecycle', 'Create work order'], ['Contract amount', 'Margin so far', 'Bill customer', 'Log cost'])
    await see('est', `/jobs/${ID.job}`, ['Project lifecycle'], ['Margin so far', 'Create work order', 'Bill customer'])
  })
  it('company-wide change orders and inspections, by role', async () => {
    const v = await open('owner', '/change-orders'); await v.check(['Change Orders', 'Pending', 'Approved this month', 'Out for signature', 'Average approval', 'All ('])
    const row = v.container.querySelector('.tbl tr.click'); if (row) { expect(row.textContent).toMatch(/CO-\d/); await v.check(['Change order value by job']) } v.done()
    await see('sched', '/change-orders', ['Not available']); await see('est', '/change-orders', ['Change Orders', 'Pending'])
    const i = await open('owner', '/inspections'); await i.check(['Inspections', 'Scheduled', 'Awaiting result', 'Corrective actions', 'First-pass rate', 'Deficiencies (', 'Completed ('])
    click(i.container, 'All ('); await waitFor(() => expect(i.container.querySelector('.tabs button.on').textContent).toMatch(/^All/)); i.done()
    await see('sched', '/inspections', ['Inspections', 'First-pass rate'])
  })
  it('cash flow forecast: cash today, week by week, and the what-if controls move the figures', async () => {
    const v = await open('owner', '/financials?tab=cash'); await v.check(['Cash on hand', 'Forecast inflows', 'Forecast outflows', 'Projected ending cash', 'Cash balance forecast', 'What if', 'Cash risks', 'Week by week', 'Receivables in', 'Crew pay', 'Not counted'])
    expect(v.container.querySelectorAll('.cash-tbl tbody tr').length).toBe(13); const end = () => v.container.querySelector('.cash-tbl tfoot td:last-child').textContent, inflow = () => v.container.querySelector('.cash-tbl tfoot td:nth-child(3)').textContent
    const before = end(), inBefore = inflow(); fireEvent.change(v.container.querySelector('input[aria-label="Minimum cash to keep, dollars"]'), { target: { value: '99000000' } }); await shows(v, 'Projected shortfall')
    fireEvent.change(v.container.querySelector('input[aria-label="Share of receivables collected, percent"]'), { target: { value: '0' } }); expect(inflow()).toBe('$0'); if (inBefore !== '$0') expect(end()).not.toBe(before)
    click(v.container, '30 days'); await waitFor(() => expect(v.container.querySelectorAll('.cash-tbl tbody tr').length).toBe(5)); v.done()
    await see('sched', '/financials?tab=cash', ['Not available'])
  })
  it('billing schedule: start from a standard one, mark a payment due, make its invoice; the company list and the forecast pick it up', async () => {
    const [o] = await admin("select id, company_id from profiles where email = 'owner@a.test'")
    const [job] = await admin(`insert into jobs (company_id, number, name, address, sqft_living, contract_amount) values ('${o.company_id}', 98811, 'Schedule test house', '4 Lark Ln', 2000, 10000) returning id`)
    try {
      let v = await open('pm', `/jobs/${job.id}?tab=billing`); await v.check(['Billing schedule', 'No schedule yet', 'Left to bill', '$10,000.00', 'Ready to bill now'])
      click(v.container, '50% rough-in, 40% trim-out, 10% final'); await shows(v, 'Final payment, after the final inspection')
      await v.check(['Rough-in complete', '50% of the contract', 'When rough-in is complete', '$5,000.00', '$4,000.00', '$1,000.00', 'Not due yet', 'Scheduled'], ['isn’t on the schedule yet'])
      click(v.container, 'Mark due'); await shows(v, 'Marked due by the office'); await v.check(['Ready to bill'])
      click(v.container, 'Make invoice'); await shows(v, 'Draft invoice'); await v.check(['Rough-in complete', 'INV-'])
      const [m] = await admin(`select count(*)::int as n, count(invoice_id)::int as billed from billing_milestones where job_id = '${job.id}'`); expect([m.n, m.billed]).toEqual([3, 1])
      const [i] = await admin(`select total::float as total, status from invoices where job_id = '${job.id}'`); expect([i.total, i.status]).toEqual([5000, 'draft'])
      // add a dated payment by hand
      click(v.container, 'Add a payment'); const dlg = await waitFor(() => { const d = document.querySelector('[role=dialog]'); if (!d) throw new Error('no dialog'); return d })
      const inputs = [...dlg.querySelectorAll('input')], selects = [...dlg.querySelectorAll('select')]
      fireEvent.change(inputs[0], { target: { value: 'Generator pad' } }); fireEvent.change(selects[0], { target: { value: 'amount' } }); fireEvent.change(inputs[1], { target: { value: '750' } }); fireEvent.change(selects[1], { target: { value: 'date' } })
      click(dlg, 'Save'); await shows(v, 'Pick the date this payment comes due')
      fireEvent.change(dlg.querySelector('input[type=date]'), { target: { value: '2020-01-15' } }); click(dlg, 'Save'); await shows(v, 'Generator pad'); await v.check(['$750.00', 'Fixed amount', 'more than the contract']); v.done()
      v = await open('acct', '/billing?tab=unbilled'); await v.check(['Ready to bill now', 'Coming due in 30 days', 'Left to bill, all open jobs', 'Schedule test house', 'Next payment', 'Trim-out complete', '$5,750.00']); v.done()
      await see('owner', '/', ['Payments come due and not billed'])
      v = await open('owner', '/financials?tab=cash'); await v.check(['To be billed', 'Count payments on billing schedules not yet invoiced', 'Days from billing to payment', 'Scheduled payments with no date'])
      const tb = () => v.container.querySelector('.cash-tbl tfoot td:nth-child(4)').textContent; expect(tb()).not.toBe('$0')
      fireEvent.click(v.container.querySelector('.check input[type=checkbox]')); await waitFor(() => expect(tb()).toBe('$0')); v.done()
      await see('sched', '/billing?tab=unbilled', ['Not available'])
    } finally { await admin(`delete from billing_milestones where job_id = '${job.id}'; delete from invoices where job_id = '${job.id}'; delete from jobs where id = '${job.id}'`).catch(() => {}) }
  }, 60000)
  it('a bill is read from a file into the form for a person to check; nothing is saved by the reading', async () => {
    const [{ n: before }] = await admin('select count(*)::int as n from bills')
    const v = await open('owner', '/financials?tab=bills'); await shows(v, 'Open bills'); click(v.container, 'Add a bill'); await shows(v, 'Read it for me')
    const input = () => v.container.ownerDocument.querySelector('input[aria-label="Read a bill or receipt for me"]')
    fireEvent.change(input(), { target: { files: [new File(['%PDF-1.4 x'], 'bill.pdf', { type: 'application/pdf' })] } })
    await shows(v, 'Filled in from the file. Check every figure before you save.'); await shows(v, 'Total printed on it: $321.50'); await shows(v, 'The lines add up to $320.00'); await shows(v, 'Stamped past due.'); await shows(v, 'At least one line has no account yet')
    const doc = v.container.ownerDocument; expect(doc.querySelector('input[aria-label="Line 1 description"]').value).toBe('Wire and cable'); expect(doc.querySelector('select[aria-label="Line 1 account"]').value).not.toBe(''); expect(doc.querySelector('select[aria-label="Line 1 job"]').value).not.toBe('')
    expect(doc.querySelector('select[aria-label="Line 2 account"]').value).toBe(''); expect([...doc.querySelectorAll('input[type="date"]')].map((i) => i.value)).toEqual(expect.arrayContaining(['2026-11-30', '2026-12-30']))
    fireEvent.change(input(), { target: { files: [new File(['x'], 'photo.png', { type: 'image/png' })] } }); await shows(v, '“Brand New Supply Co”, which isn’t in your vendor list'); v.done()
    const [{ n: after }] = await admin('select count(*)::int as n from bills'); expect(after).toBe(before)
    const [{ n: logged }] = await admin("select count(*)::int as n from ai_usage where kind = 'read_bill'"); expect(logged).toBe(2)
  })
  it('financial reports export as a PDF and as an Excel workbook', async () => {
    const made = []; const realCreate = URL.createObjectURL, realRevoke = URL.revokeObjectURL; URL.createObjectURL = (b) => { made.push(b); return 'blob:made' }; URL.revokeObjectURL = () => {}
    try {
      const v = await open('owner', '/financials?tab=reports'); await v.check(['Export PDF', 'Export Excel']); expect([...v.container.querySelector('select[aria-label="Report to export"]').options].map((o) => o.textContent)).toEqual(['Profit and loss', 'Profit by job'])
      click(v.container, 'Export PDF'); await shows(v, 'Profit and Loss saved as a PDF', 15000); expect(made[0].type).toBe('application/pdf'); expect(made[0].size).toBeGreaterThan(900)
      fireEvent.change(v.container.querySelector('select[aria-label="Report to export"]'), { target: { value: '1' } }); click(v.container, 'Export Excel'); await shows(v, 'Profit by Job saved as an Excel workbook', 20000); expect(made[1].type).toContain('spreadsheetml'); expect(made[1].size).toBeGreaterThan(3000); v.done()
      const b = await open('owner', '/financials?tab=balance'); await b.check(['Export PDF']); expect([...b.container.querySelector('select[aria-label="Report to export"]').options].map((o) => o.textContent)).toEqual(['Balance sheet', 'Receivables aging', 'Payables aging'])
      for (const i of ['0', '1', '2']) { fireEvent.change(b.container.querySelector('select[aria-label="Report to export"]'), { target: { value: i } }); const n = made.length; click(b.container, 'Export PDF'); await waitFor(() => expect(made.length).toBe(n + 1), { timeout: 15000 }); await waitFor(() => expect(b.container.querySelector('.export-btns button').disabled).toBe(false)) }
      b.done()
    } finally { URL.createObjectURL = realCreate; URL.revokeObjectURL = realRevoke }
  }, 60000)
  it('the Jobs list shows the contract, who each work order is assigned to and when, and the estimated profit, by role', async () => {
    const v = await open('owner', '/jobs'); await v.check(['Work orders: assigned to and dates', 'Contract', 'Est. expenses', 'Est. profit', 'WO-1', 'est. profit'])
    const row = [...v.container.querySelectorAll('.tbl tr.click')].find((r) => /WO-1 /.test(r.textContent)); expect(row.querySelector('.jobs-wos b').textContent.length).toBeGreaterThan(2); expect(row.textContent).toMatch(/\$[\d,]+\.\d\d/); v.done()
    await see('sched', '/jobs', ['Work orders: assigned to and dates', 'WO-1'], ['Est. profit', 'Contract'])
    await see('est', '/jobs', ['Every house and project'], ['Est. profit', 'Work orders: assigned to'])
  })
  it('hours for pay: hours and amount per worker for a pay period, overtime split only when asked, with exports', async () => {
    const [e] = await admin("select id, company_id from profiles where email = 'emp@a.test'")
    await admin(`insert into time_entries (company_id, employee_id, job_id, phase, clock_in, clock_out, hourly_cost, note, approved_at) select '${e.company_id}', '${e.id}', (select id from jobs where company_id = '${e.company_id}' limit 1), 'rough', d + time '07:00', d + time '16:00', 30, 'payroll-test', case when n < 5 then now() end from (select (date_trunc('week', now()) - interval '7 days')::date + n as d, n from generate_series(0, 4) n) x`)
    const made = []; const c0 = URL.createObjectURL, r0 = URL.revokeObjectURL; URL.createObjectURL = (b) => { made.push(b); return 'blob:x' }; URL.revokeObjectURL = () => {}
    try {
      const v = await open('owner', '/time'); await shows(v, 'Hours for pay'); click(v.container, 'Hours for pay'); await v.check(['Workers with hours', 'Amount at rate', 'Export CSV', 'Last two weeks', 'Nobody is paid from here', 'Split out overtime'], ['Regular hours', 'Overtime hours'])
      let r0w = [...v.container.querySelectorAll('.pay-tbl tbody tr')].find((r) => /Manny/.test(r.textContent)), c0w = [...r0w.querySelectorAll('td')].map((t) => t.textContent)
      expect(Number(c0w[1])).toBeGreaterThanOrEqual(45); expect(c0w[2]).toMatch(/^\$[\d,]+\.\d\d$/); expect(c0w[4]).toBe('5 to approve')   // 1099 workers: plain hours and what they come to, no overtime
      fireEvent.click(v.container.querySelector('.check input[type=checkbox]')); await v.check(['Regular hours', 'Overtime hours'])
      const row = [...v.container.querySelectorAll('.pay-tbl tbody tr')].find((r) => /Manny/.test(r.textContent)); const cells = [...row.querySelectorAll('td')].map((t) => t.textContent)
      const total = Number(cells[3]); expect(cells[1]).toBe('40.00'); expect(total).toBeGreaterThanOrEqual(45); expect(Number(cells[2])).toBeCloseTo(total - 40, 2); expect(cells[6]).toBe('5 to approve'); expect(v.container.textContent).toContain('not approved yet')   // five 9-hour days last week (plus any fixture time that week): the first 40 are regular, the rest overtime
      click(v.container, 'Export CSV'); await waitFor(() => expect(made.length).toBe(1), { timeout: 10000 }); const text = await made[0].text(); expect(text).toContain('Worker,Email,Period start,Period end,Regular hours,Overtime hours,Total hours,Amount at rate'); expect(text).toMatch(/Manny.*,40\.00,\d+\.00,\d+\.00,\d+\.\d\d/)
      click(v.container, 'Export PDF'); await waitFor(() => expect(made.length).toBe(2), { timeout: 15000 }); expect(made[1].type).toBe('application/pdf'); v.done()
    } finally { URL.createObjectURL = c0; URL.revokeObjectURL = r0; await admin(`delete from time_entries where employee_id = '${e.id}' and note = 'payroll-test'`) }
    const sc = await open('sched', '/time'); await shows(sc, 'Schedule'); expect(sc.container.textContent).not.toContain('Hours for pay'); sc.done()
  }, 60000)
  it('licenses, insurance and permits: add a company item, see it with crews and permits, and the dashboard counts what is due', async () => {
    const [o] = await admin("select company_id from profiles where email = 'owner@a.test'")
    try {
      const v = await open('acct', '/renewals'); await v.check(['Licenses, insurance and permits', 'Expired', 'Due in 30 days', 'Due in 31 to 90 days', 'Add a company item'])
      click(v.container, 'Add a company item'); const dlg = await waitFor(() => { const d = document.querySelector('[role=dialog]'); if (!d) throw new Error('no dialog'); return d })
      fireEvent.change(dlg.querySelector('input'), { target: { value: 'Renewal test license' } }); click(dlg, 'Save'); await new Promise((r) => setTimeout(r, 200)); expect(document.querySelector('[role=dialog]')).toBeTruthy()   // no date: not saved
      const soon = new Date(Date.now() + 5 * 864e5).toLocaleDateString('en-CA'); fireEvent.change(dlg.querySelector('input[type=date]'), { target: { value: soon } }); click(dlg, 'Save')
      await shows(v, 'Renewal test license'); await v.check(['days left', 'License', 'Edit', 'Remove'])
      await v.tab('Company', ['Renewal test license']); await v.tab('Permits', [], ['Renewal test license']); v.done()
      await see('sched', '/renewals', ['Licenses, insurance and permits', 'Renewal test license'], ['Add a company item', 'Remove'])
      await see('owner', '/', ['Licenses, insurance or permits expired or due in 30 days'])
      await see('est', '/renewals', ['Not available'], ['Licenses, insurance and permits'])
      const jv = await open('pm', `/jobs/${ID.job}?tab=permits`); await jv.check(['Permits']); click(jv.container, 'Add'); await shows(jv, 'shows under Licenses and permits'); jv.done()
    } finally { await admin(`delete from company_renewals where company_id = '${o.company_id}' and name = 'Renewal test license'`) }
  }, 60000)
  it('purchasing: write an order, place it, receive part, enter the bill; the scheduler orders but sees no bill button', async () => {
    const [o] = await admin("select company_id from profiles where email = 'owner@a.test'")
    const [ven] = await admin(`insert into vendors (company_id, name) values ('${o.company_id}', 'Screen Test Supply') returning id`)
    const typeIn = (root, label, value) => { const el = root.querySelector(`[aria-label="${label}"]`); expect(el, label).toBeTruthy(); fireEvent.change(el, { target: { value } }) }
    try {
      let v = await open('sched', '/purchasing'); await v.check(['Purchasing', 'On order', 'Late', 'Received, not billed', 'New purchase order'])
      click(v.container, 'New purchase order'); const dlg = await waitFor(() => { const d = document.querySelector('[role=dialog]'); if (!d) throw new Error('no dialog'); return d })
      expect(dlg.textContent).toContain('Screen Test Supply'); expect(dlg.textContent).not.toContain('+ New vendor')   // the scheduler picks from the list but can't add vendors
      fireEvent.change(dlg.querySelector('select'), { target: { value: ven.id } }); typeIn(dlg, 'Line 1 description', 'NM cable'); typeIn(dlg, 'Line 1 quantity', '10'); typeIn(dlg, 'Line 1 price each', '90')
      await waitFor(() => expect(dlg.textContent).toContain('Total $900.00')); click(dlg, 'Save as a draft')
      await shows(v, 'Mark as ordered'); await v.check(['Screen Test Supply', 'Draft', 'NM cable', '$900.00', 'Nothing received yet', 'No bill entered'], ['Enter the bill'])
      click(v.container, 'Mark as ordered'); await shows(v, 'Receive'); await v.check(['Ordered'])
      click(v.container, 'Receive'); const rd = await waitFor(() => { const d = document.querySelector('[role=dialog]'); if (!d) throw new Error('no dialog'); return d })
      expect(rd.querySelector('[aria-label="Received: NM cable"]').value).toBe('10'); typeIn(rd, 'Received: NM cable', '4'); click(rd, 'Record what came in')
      await shows(v, 'Partly received'); await v.check(['$360.00', '6 units still to come', 'Undo'], ['Enter the bill']); v.done()
      const [po] = await admin(`select id, number from purchase_orders where vendor_id = '${ven.id}'`)
      v = await open('acct', `/purchasing/${po.id}`); await v.check([`PO-${po.number}`, 'Enter the bill', 'Received, not billed'])
      click(v.container, 'Enter the bill'); const bd = await waitFor(() => { const d = document.querySelector('[role=dialog]'); if (!d) throw new Error('no dialog'); return d })
      expect(bd.textContent).toContain('$360.00'); click(bd, 'Enter the bill for'); await shows(v, 'Open'); await v.check(['$360.00'], ['No bill entered'])
      const [b] = await admin(`select total::float as total, status from bills where po_id = '${po.id}'`); expect([b.total, b.status]).toEqual([360, 'open']); v.done()
      await see('acct', '/purchasing', [`PO-${po.number}`, 'Screen Test Supply', 'Partly received'])
      await see('est', '/purchasing', ['Not available'])
    } finally { await admin(`delete from bills where vendor_id = '${ven.id}'; delete from purchase_orders where vendor_id = '${ven.id}'; delete from vendors where id = '${ven.id}'`).catch(() => {}) }
  }, 60000)
  it('service calls: the office opens, assigns and prices one; the tech works it on the phone; accounting bills it', async () => {
    const [o] = await admin("select company_id from profiles where email = 'owner@a.test'"); const [emp] = await admin("select id from profiles where email = 'emp@a.test'")
    const [pi] = await admin(`insert into price_items (company_id, name, unit, price) values ('${o.company_id}', 'Screen test receptacle', 'ea', 95) returning id`)
    const typeIn = (root, sel, value) => { const el = root.querySelector(sel); expect(el, sel).toBeTruthy(); fireEvent.change(el, { target: { value } }) }
    const dialog = () => waitFor(() => { const d = document.querySelector('[role=dialog]'); if (!d) throw new Error('no dialog'); return d })
    let callId = null
    try {
      let v = await open('sched', '/service'); await v.check(['Service and warranty', 'To schedule', 'Done, to bill', 'New call', 'Price book'])
      click(v.container, 'New call'); let d = await dialog()
      const selects = () => [...d.querySelectorAll('select')]
      fireEvent.change(selects()[2], { target: { value: 'new' } }); await waitFor(() => expect(d.textContent).toContain('New customer’s name'))
      typeIn(d, 'input[placeholder="Pat Homeowner"]', 'Screen Test Homeowner'); typeIn(d, 'textarea', 'Porch light is dead'); typeIn(d, 'input[type=date]', new Date(Date.now() + 864e5).toLocaleDateString('en-CA'))
      fireEvent.change(selects().find((x) => [...x.options].some((op) => op.textContent === 'Nobody yet')), { target: { value: emp.id } }); click(d, 'Open the call')
      await shows(v, 'Who and when'); await v.check(['Screen Test Homeowner', 'Porch light is dead', 'Scheduled', 'Manny', 'Work and price', 'Add what was done from the price book', 'Mark done'], ['Bill'])
      v.done(); const [c] = await admin(`select id, number, job_id from service_calls where problem = 'Porch light is dead'`); callId = c.id
      // the tech, on the phone
      v = await open('emp', '/field'); await v.check(['Service calls', `SC-${c.number}`, 'Porch light is dead']); v.done()
      v = await open('emp', `/field/service/${c.id}`); await v.check(['Porch light is dead', 'Start this call', 'Work and price', 'Clock in to'])
      click(v.container, 'Start this call'); await shows(v, 'Mark done')
      fireEvent.change(v.container.querySelector('select[aria-label="Add from the price book"]'), { target: { value: pi.id } }); await shows(v, '$95.00'); expect(v.container.querySelector('[aria-label="Line 1 price"]')).toBeNull()   // a tech can't set prices
      await waitFor(() => expect(v.container.querySelector('[aria-label="Line 1 quantity"]')).toBeTruthy())
      typeIn(v.container, '[aria-label="Line 1 quantity"]', '2'); click(v.container, 'Save the work'); await shows(v, '$190.00'); await v.check()
      click(v.container, 'Mark done'); await waitFor(() => typeIn(v.container, 'textarea', 'Replaced two receptacles feeding the porch.')); click(v.container, 'Send to the office')
      await shows(v, 'Done. Replaced two receptacles'); v.done()
      // accounting bills it
      v = await open('acct', `/service/${c.id}`); await v.check(['Done, to bill', 'Replaced two receptacles', 'Bill $190.00', 'Line 1 price'.slice(0, 0)])
      click(v.container, 'Bill $190.00'); await shows(v, 'Billed on'); await v.check(['Closed', 'INV-'], ['Save the work']); v.done()
      const [inv] = await admin(`select total::float as total, status from invoices where job_id = '${c.job_id}'`); expect([inv.total, inv.status]).toEqual([190, 'draft'])
      await see('owner', '/service?tab=prices', ['Price book', 'Screen test receptacle', '$95.00'])
      await see('owner', '/jobs', ['Lot 14 Sage Meadow'], ['Porch light is dead'])   // service jobs stay out of the houses list
      await see('est', '/service', ['Not available'])
    } finally {
      await admin(`delete from service_calls where problem = 'Porch light is dead'; delete from invoices where job_id in (select id from jobs where is_service and name like '%Porch light is dead%'); delete from jobs where is_service and name like '%Porch light is dead%'; delete from customers where name = 'Screen Test Homeowner'; delete from price_items where id = '${pi.id}'; delete from notifications where title like 'Service call SC-%'`).catch(() => {})
    }
  }, 90000)
  it('materials and assemblies: parts cost an assembly, an estimate lists what it takes, and that becomes a purchase order', async () => {
    const [o] = await admin("select company_id from profiles where email = 'owner@a.test'"); const co = o.company_id
    const [m] = await admin(`insert into materials (company_id, name, unit, cost, sku) values ('${co}', 'Screen test box', 'ea', 0.75, 'STB-1') returning id`)
    const [a] = await admin(`insert into assemblies (company_id, name, phase, material_cost, labor_hours) values ('${co}', 'Screen test assembly', 'rough', 5, 0.5) returning id`)
    const [e] = await admin(`insert into estimates (company_id, name) values ('${co}', 'Screen test materials estimate') returning id`)
    await admin(`insert into estimate_lines (company_id, estimate_id, assembly_id, description, phase, qty, material_cost, labor_hours) values ('${co}', '${e.id}', '${a.id}', 'Screen test assembly', 'rough', 12, 5, 0.5)`)
    try {
      let v = await open('owner', '/settings?tab=lists'); await v.check(['Adders']); await v.tab('Materials', ['Screen test box', 'STB-1', '$0.75', 'Price as of'])
      await v.tab('Assemblies', ['Screen test assembly', 'Parts'])
      const row = [...v.container.querySelectorAll('.tbl tbody tr')].find((r) => /Screen test assembly/.test(r.textContent)); click(row, 'Parts')
      const d = await waitFor(() => { const x = document.querySelector('[role=dialog]'); if (!x) throw new Error('no dialog'); return x }); await waitFor(() => expect(d.textContent).toContain('No parts yet'))
      fireEvent.change(d.querySelector('select[aria-label="Material to add"]'), { target: { value: m.id } }); click(d, 'Add'); await waitFor(() => expect(d.textContent).toContain('Material cost of one'), { timeout: 8000 }); expect(d.textContent).toContain('$0.75')
      fireEvent.blur(Object.assign(d.querySelector('[aria-label="Quantity of Screen test box"]'), { value: '2' })); await waitFor(() => expect(d.textContent).toContain('$1.50'), { timeout: 8000 }); v.done(); cleanup()
      const [cost] = await admin(`select material_cost::float as c from assemblies where id = '${a.id}'`); expect(cost.c).toBe(1.5)
      // the estimate: refresh its price, then list what it takes
      v = await open('owner', `/estimates/${e.id}`); await v.check(['Takeoff and pricing', 'Materials list', 'Refresh prices'])
      click(v.container, 'Refresh prices'); await waitFor(() => expect(v.container.querySelector('[aria-label="Material cost each"]').value).toBe('1.5'))
      click(v.container, 'Materials list'); const md = await waitFor(() => { const x = document.querySelector('[role=dialog]'); if (!x || !/Screen test box/.test(x.textContent)) throw new Error('no list'); return x })
      expect(md.textContent).toContain('24'); expect(md.textContent).toContain('$18.00'); expect(md.textContent).toContain('STB-1')
      click(md, 'Write a purchase order'); await shows(v, 'New purchase order')
      const pd = document.querySelector('[role=dialog]'); expect(pd.querySelector('[aria-label="Line 1 description"]').value).toBe('Screen test box (STB-1)'); expect(pd.querySelector('[aria-label="Line 1 quantity"]').value).toBe('24'); expect(pd.querySelector('[aria-label="Line 1 price each"]').value).toBe('0.75'); v.done()
    } finally { sessionStorage.removeItem('ciq-po-seed'); await admin(`delete from estimates where id = '${e.id}'; delete from assemblies where id = '${a.id}'; delete from materials where id = '${m.id}'`).catch(() => {}) }
  }, 60000)
  it('safety and quality: the field reports a near miss from the phone, the office is told and closes it with what was done', async () => {
    const [o] = await admin("select company_id from profiles where email = 'owner@a.test'"); const [own] = await admin("select id from profiles where email = 'owner@a.test'")
    const dialog = () => waitFor(() => { const d = document.querySelector('[role=dialog]'); if (!d) throw new Error('no dialog'); return d })
    try {
      await admin(`delete from notifications where user_id = '${own.id}' and title like 'Near miss reported%'`)
      let v = await open('emp', '/field'); await v.check(['Safety', 'Report a safety issue', 'Log a toolbox talk'])
      click(v.container, 'Report a safety issue'); let d = await dialog(); expect(d.textContent).toContain('Near miss'); expect(d.textContent).not.toContain('Quality deficiency')
      fireEvent.change(d.querySelector('select'), { target: { value: 'near_miss' } }); fireEvent.change(d.querySelector('input[placeholder^="Ladder safety"]'), { target: { value: 'Screen test near miss' } }); click(d, 'Send to the office')
      await shows(v, 'Sent to the office'); v.done(); cleanup()
      const [n] = await admin(`select count(*)::int as n from notifications where user_id = '${own.id}' and title = 'Near miss reported: Screen test near miss'`); expect(n.n).toBe(1)
      v = await open('pm', '/safety'); await v.check(['Safety and quality', 'Days since an injury', 'Open safety items', 'Toolbox talks this month', 'Open deficiencies', 'Screen test near miss', 'Near miss', 'Open', 'Add a record', 'Export PDF'])
      fireEvent.click([...v.container.querySelectorAll('.tbl tbody tr')].find((r) => /Screen test near miss/.test(r.textContent)))
      d = await dialog(); await waitFor(() => expect(d.textContent).toContain('What was done about it')); expect([...d.querySelectorAll('button')].find((b) => b.textContent === 'Close it').disabled).toBe(true)
      fireEvent.change(d.querySelector('textarea'), { target: { value: 'Tool lanyards issued for attic work.' } }); click(d, 'Close it'); await shows(v, 'Closed')
      const [r] = await admin(`select status, action, closed_name from site_records where title = 'Screen test near miss'`); expect([r.status, r.action]).toEqual(['closed', 'Tool lanyards issued for attic work.']); expect(r.closed_name).toBeTruthy()
      v.done(); cleanup()
      await see('acct', '/safety', ['Screen test near miss', 'Closed'], ['Add a record'])
      await see('est', '/safety', ['Not available'])
    } finally { await admin(`delete from site_records where title = 'Screen test near miss'; delete from notifications where title like 'Near miss reported: Screen test%'`).catch(() => {}) }
  }, 60000)
  it('year end: the 1099 worksheet, the trial balance, and one workbook for the accountant', async () => {
    const made = []; const c0 = URL.createObjectURL, r0 = URL.revokeObjectURL; URL.createObjectURL = (b) => { made.push(b); return 'blob:x' }; URL.revokeObjectURL = () => {}
    try {
      const v = await open('owner', '/financials?tab=yearend'); await v.check(['Accountant package (Excel)', '1099-NEC worksheet', 'To file', 'W-9 missing', 'Amount that needs a 1099', 'Trial balance', 'Debit', 'Credit', 'General ledger', 'This is a worksheet, not a filing'], ['Debits and credits differ'])
      const foot = [...v.container.querySelectorAll('.tbl tfoot')].pop().querySelectorAll('td'); expect(foot[1].textContent).toBe(foot[2].textContent); expect(foot[1].textContent).not.toBe('$0.00')
      click(v.container, 'Accountant package'); await waitFor(() => expect(made.length).toBe(1), { timeout: 30000 })
      const ExcelJS = (await import('exceljs')).default; const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await made[0].arrayBuffer())
      expect(wb.worksheets.map((w) => w.name)).toEqual(['Profit and Loss', 'Balance Sheet', 'Trial Balance', 'General Ledger', '1099 worksheet'])
      const gl = wb.getWorksheet('General Ledger'); expect(gl.rowCount).toBeGreaterThan(12); expect(String(gl.getCell(2, 1).value)).toBe('General Ledger')
      const tb = wb.getWorksheet('Trial Balance'); const last = tb.getRow(tb.rowCount - 2); expect(last.getCell(1).value).toBe('Total'); expect(last.getCell(2).value).toBeCloseTo(last.getCell(3).value, 2)
      v.done()
      const pm = await open('pm', '/financials?tab=yearend'); await pm.check(['Trial balance', 'General ledger', 'Accountant package (Excel)'], ['1099-NEC worksheet']); pm.done()
      await see('sched', '/financials?tab=yearend', ['Not available'])
      const vd = await open('owner', '/financials?tab=vendors'); await vd.check(['Vendors']); click(vd.container, 'Add'); await shows(vd, 'Gets a 1099'); await vd.check(['Tax class, from the W-9', 'W-9 on file']); vd.done()
    } finally { URL.createObjectURL = c0; URL.revokeObjectURL = r0 || (() => {}) }
  }, 60000)
  it('a contract with two signers: each has a link, the card counts them, and the signing page says who else signs', async () => {
    const [o] = await admin("select id, company_id from profiles where email = 'owner@a.test'")
    const [job] = await admin(`select id from jobs where company_id = '${o.company_id}' order by number limit 1`)
    const [k] = await admin(`insert into contracts (company_id, job_id, title, body) values ('${o.company_id}', '${job.id}', 'Two signer test agreement', 'The contractor will wire the house for the agreed price, as written here.') returning id`)
    const sig = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
    HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: () => () => {}, set: () => true })
    try {
      let v = await open('pm', `/jobs/${job.id}?tab=contracts`); await shows(v, 'Two signer test agreement')
      const card = () => [...v.container.querySelectorAll('.card')].find((c) => /Two signer test agreement/.test(c.textContent))
      click(card(), 'Send for signature'); await shows(v, 'Or send it from here')
      await shows(v, 'Add another signer'); click(card(), 'Add another signer'); const d = await dialog()
      fireEvent.change(d.querySelector('input'), { target: { value: 'Spouse' } }); click(d, 'Make their link')
      await shows(v, 'This link is for Spouse only'); await shows(v, '0 of 2 signers have signed'); expect(card().textContent).toContain('First signer'); v.done(); cleanup()
      const links = await admin(`select token, signer_label from sign_links where ref_id = '${k.id}' and revoked_at is null order by created_at`); expect(links.map((l) => l.signer_label)).toEqual(['', 'Spouse'])
      signInAs(null); await supabase.rpc('sign_submit', { p_token: links[0].token, p_decision: 'accepted', p_name: 'Bo Builder', p_title: '', p_signature: sig, p_consent: true })
      const c = await open(null, `/sign/${links[1].token}`); await c.check(['Two signer test agreement', 'You are signing as: Spouse', 'Already signed: Bo Builder', 'Accept and sign']); c.done(); cleanup()
      const c1 = await open(null, `/sign/${links[0].token}`); await c1.check(['Accepted and signed by', 'One other signer still has to sign']); c1.done(); cleanup()
      v = await open('pm', `/jobs/${job.id}?tab=contracts`); await shows(v, '1 of 2 signers have signed'); await v.check(['signed by Bo Builder', 'Take off']); v.done()
    } finally { await admin(`begin; select set_config('app.contract_decide', '1', true); delete from sign_links where ref_id = '${k.id}'; alter table contracts disable trigger user; delete from contracts where id = '${k.id}'; alter table contracts enable trigger user; commit`); await admin("delete from notifications where title like '%Two signer test agreement%'"); await admin("delete from change_log") }
  })
  it('signing: the link is sent from the app, the signer agrees to sign electronically, and an owner countersigns a contract', async () => {
    const [o] = await admin("select id, company_id from profiles where email = 'owner@a.test'")
    const [job] = await admin(`select id from jobs where company_id = '${o.company_id}' order by number limit 1`)
    const [k] = await admin(`insert into contracts (company_id, job_id, title, body) values ('${o.company_id}', '${job.id}', 'Countersign test agreement', 'The contractor will wire the house for the agreed price, as written here.') returning id`)
    try {
      const v = await open('owner', `/jobs/${job.id}?tab=contracts`); await shows(v, 'Countersign test agreement')
      const card = () => [...v.container.querySelectorAll('.card')].find((c) => /Countersign test agreement/.test(c.textContent))
      click(card(), 'Send for signature'); await shows(v, 'Or send it from here')
      fireEvent.change(card().querySelector('input[type="email"]'), { target: { value: 'bo@builder.test' } }); click(card(), 'Email or text the link'); await shows(v, 'Link sent to bo@builder.test')
      click(card(), 'Send a reminder'); await shows(v, 'Reminder sent to bo@builder.test'); v.done()
      const [l] = await admin(`select token, send_count from sign_links where ref_id = '${k.id}' and revoked_at is null`); expect(l.send_count).toBe(2)
      const [{ n }] = await admin(`select count(*)::int as n from outbox where link = '/sign/${l.token}'`); expect(n).toBe(2)
      // the customer's page: no accepting until the box is ticked
      const c = await open(null, `/sign/${l.token}`); await c.check(['Countersign test agreement', 'I agree to sign this document electronically', 'Accept and sign'])
      expect([...c.container.querySelectorAll('button')].find((b) => b.textContent === 'Accept and sign').disabled).toBe(true)
      fireEvent.click(c.container.querySelector('.consent input')); expect([...c.container.querySelectorAll('button')].find((b) => b.textContent === 'Accept and sign').disabled).toBe(false); c.done()
      await admin(`select set_config('role', 'anon', true), sign_submit('${l.token}', 'accepted', 'Bo Builder', 'Owner', 'data:image/png;base64,iVBORw0KGgo=', true)`)
      const w = await open(null, `/sign/${l.token}`); await w.check(['Accepted and signed by', 'Bo Builder', 'to countersign']); w.done()
      const p = await open('pm', `/jobs/${job.id}?tab=contracts`); await shows(p, 'Waiting for an owner to countersign'); expect([...p.container.querySelectorAll('button')].some((b) => b.textContent === 'Countersign')).toBe(false); p.done()
      const ow = await open('owner', `/jobs/${job.id}?tab=contracts`); await shows(ow, 'Waiting for an owner to countersign'); click(ow.container, 'Countersign'); await shows(ow, 'Your signature here is the company’s'); ow.done()
      await admin(`select t.as_user('${o.id}'), contract_countersign('${k.id}', 'Olivia Owner', 'Owner', 'data:image/png;base64,iVBORw0KGgo=')`)
      const done = await open(null, `/sign/${l.token}`); await done.check(['Olivia Owner', 'Countersigned electronically', 'This contract is fully signed', 'Download the signed PDF'])
      // the signed copy: a real PDF with the document, both signatures and the certificate page
      const made = []; const c0 = URL.createObjectURL, r0 = URL.revokeObjectURL; URL.createObjectURL = (b) => { made.push(b); return 'blob:signed' }; URL.revokeObjectURL = () => {}
      try {
        click(done.container, 'Download the signed PDF'); await waitFor(() => expect(made.length).toBe(1), { timeout: 20000 })
        expect(made[0].type).toBe('application/pdf'); expect(made[0].size).toBeGreaterThan(3000)
        expect(done.container.textContent).not.toMatch(/couldn’t be made/)
      } finally { URL.createObjectURL = c0; URL.revokeObjectURL = r0 }
      done.done()
      const again = await open('owner', `/jobs/${job.id}?tab=contracts`); await shows(again, 'Countersigned by Olivia Owner'); await shows(again, 'fully signed'); again.done()
    } finally { await admin(`select set_config('app.contract_decide', '1', true); delete from sign_links where ref_id = '${k.id}'; delete from outbox where to_addr = 'bo@builder.test'; delete from contracts where id = '${k.id}'`).catch(() => {}) }
  }, 60000)
  it('search only offers what the role can open', async () => {
    const e = await open('est', '/estimates'); await e.check(); const box = e.container.querySelector('.gsearch input'); fireEvent.change(box, { target: { value: 'a' } })
    expect(e.container.querySelector('.gsearch-pop')).toBeNull()   // one letter is too little to look up
    fireEvent.change(box, { target: { value: 'ro' } }); await new Promise((r) => setTimeout(r, 700)); expect(e.container.querySelector('.gsearch-pop')?.textContent || '').not.toContain('Work order'); e.done()
  })
  it('an individual is added as a crew of one and invited in one step', async () => {
    const v = await open('owner', '/crews'); await shows(v, 'Crews and individuals')
    click(v.container, 'Add an individual'); const d = await dialog()
    const [n, e] = d.querySelectorAll('input'); fireEvent.change(n, { target: { value: 'Ivy Solo' } }); fireEvent.change(e, { target: { value: 'Ivy@Solo.test' } })
    click(d, 'Add and invite'); await shows(v, 'Ivy Solo'); v.done()
    const [r] = await admin("select c.name, c.phases, i.role, i.email, i.full_name from crews c join invites i on i.crew_id = c.id where c.name = 'Ivy Solo'")
    expect(r).toEqual({ name: 'Ivy Solo', phases: ['rough', 'trim'], role: 'crew_lead', email: 'ivy@solo.test', full_name: 'Ivy Solo' })
  })
  it('a job with a signed estimate and work orders: estimate and schedule tabs; contract templates in Settings', async () => {
    let v = await open('owner', `/jobs/${ID.job}?tab=estimate`)
    await v.check(['This job has a signed estimate', 'This job’s contract', 'Accepted'], ['Start the estimate']); v.done(); cleanup()
    v = await open('sched', `/jobs/${ID.job}?tab=schedule`)
    await v.check(['Schedule', 'WO-1 · Rough Riders', 'WO-2 · Trim Team', 'Inspections', 'In-house crew days'], ['Estimate', 'Contracts', '$']); expect(v.container.querySelectorAll('.tl-lane em').length).toBeGreaterThan(0); v.done(); cleanup()
    await see('owner', '/settings?tab=crewpay', ['Crew pay by house size', 'From 0 sq ft', 'Over 2,500 sq ft', 'Over 5,000 sq ft', '$1.05 / sq ft', '$0.75 / sq ft', 'pays $2,850'])
    await see('owner', '/jobs', ['by customer', 'Bluebonnet Homes', 'J-1', 'Lot 14 Sage Meadow'])
    v = await open('owner', '/settings?tab=lists')
    await v.check(['Adders']); click(v.container, 'Contract templates'); await shows(v, 'Standard agreement'); await v.check(['{{customer}}', 'In use']); v.done()
  })
})

describe('the crew flow, clicked through', () => {
  const click = (root, label) => { const b = [...root.querySelectorAll('button')].find((x) => x.textContent.trim().startsWith(label)); expect(b, `button "${label}"`).toBeTruthy(); expect(b.disabled, `"${label}" is enabled`).toBe(false); fireEvent.click(b) }
  const dialog = () => waitFor(() => { const d = [...document.querySelectorAll('[role=dialog]')].pop(); if (!d) throw new Error('no dialog'); return d })
  const shows = (v, text) => waitFor(() => expect(v.container.textContent).toContain(text), { timeout: 8000 })
  const ok = (r) => { if (r.error) throw new Error(r.error.message); return r.data }
  it('accept, checklist, complete, approve, confirm and sign', async () => {
    signInAs(U.owner)
    const [job] = ok(await supabase.from('jobs').insert({ name: 'Lot 15 Sage Meadow', address: '15 Sage Meadow Ln', plan_name: 'The Pecan', sqft_living: 1800, sqft_garage: 400, contract_amount: 1900 }).select('id'))
    signInAs(U.sched)
    ok(await supabase.from('job_phases').update({ ready: true }).eq('job_id', job.id).eq('phase', 'rough'))
    const wo = ok(await supabase.rpc('wo_create', { p_job: job.id, p_crew: ID.crew1, p_phase: 'rough', p_target_start: '2030-01-07', p_target_end: '2030-01-08', p_scope: 'Rough-in per plan.' }))
    ok(await supabase.rpc('wo_send', { p_id: wo }))

    let v = await open('lead1', `/crew/work-orders/${wo}`)
    await v.check(['Answer by', '$1,100.00', '2,200 sq ft under roof', '15 Sage Meadow Ln', 'Propose another date', 'Decline'])
    click(v.container, 'Accept'); click(await dialog(), 'Accept')
    await shows(v, 'Request payment')
    await v.check(['Scheduled', 'Tick every checklist item first.'])
    for (const box of v.container.querySelectorAll('.checklist input')) fireEvent.click(box)
    await waitFor(() => expect(v.container.textContent).not.toContain('Tick every checklist item first.'))
    click(v.container, 'Request payment')
    await shows(v, 'You requested payment on')
    await v.check(); v.done(); cleanup()

    v = await open('pm', `/work-orders/${wo}`)
    await v.check(['Payment requested', 'Photos with the request', 'Post-work inspection', 'Lot 15 Sage Meadow'])
    click(v.container, 'Approve'); click(await dialog(), 'Approve and create the crew invoice')
    await shows(v, 'Approved, invoiced')
    await v.check(['Crew invoice', 'Waiting for crew to confirm']); v.done(); cleanup()

    v = await open('lead1', '/crew/pay')
    await v.check(['For you to confirm', '$990.00', 'Holdback of $110.00', 'Confirm below to get paid'])   // the company holds back 10% until inspection
    fireEvent.click([...v.container.querySelectorAll('button.wo-card')].find((b) => b.textContent.includes('15 Sage Meadow Ln')))
    const d = await dialog()
    expect(d.textContent).toContain('Conditional waiver text.')
    fireEvent.change(d.querySelector('input'), { target: { value: 'Lou Lead' } })
    click(d, 'Confirm and sign')
    await shows(v, 'Confirmed, ready to pay')
    await v.check(); v.done()
    const [inv] = await admin('select status, amount, waiver_name from crew_invoices where work_order_id = $1', [wo])
    expect(inv).toEqual({ status: 'confirmed', amount: 990, waiver_name: 'Lou Lead' })
  })
})

describe('builder page', () => {
  const click = (root, label) => { const b = [...root.querySelectorAll('button')].find((x) => x.textContent.trim().startsWith(label)); expect(b, `button "${label}"`).toBeTruthy(); expect(b.disabled, `"${label}" is enabled`).toBe(false); fireEvent.click(b) }
  const dialog = () => waitFor(() => { const d = [...document.querySelectorAll('[role=dialog]')].pop(); if (!d) throw new Error('no dialog'); return d })
  it('the office makes the link, the builder opens it with no login, and turning it off kills it', async () => {
    const [{ id: cust }] = await admin("select id from customers where name = 'Bluebonnet Homes'")
    let v = await open('pm', `/customers/${cust}`); await v.check(['Bluebonnet Homes'])
    click(v.container, 'Builder page')
    const d = await dialog()
    const input = await waitFor(() => { const i = d.querySelector('input[aria-label="Builder page link"]'); if (!i) throw new Error('no link yet'); return i }, { timeout: 8000 })
    expect(d.textContent).toContain('Not opened yet.'); expect(d.textContent).toContain('Nothing about your costs or crews')
    const token = input.value.split('/portal/')[1]; expect(token).toMatch(/^[0-9a-f]{48}$/)
    fireEvent.change(d.querySelector('input[type=email]'), { target: { value: 'super@bluebonnet.test' } }); click(d, 'Email the link')
    await waitFor(() => expect(d.textContent).toContain('Last emailed to super@bluebonnet.test'), { timeout: 8000 })
    const [mail] = await admin("select subject, link from outbox where to_addr = 'super@bluebonnet.test'")
    expect(mail.link).toBe(`/portal/${token}`); expect(mail.subject).toContain('Your projects with')
    v.done(); cleanup()

    v = await open(null, `/portal/${token}`)
    await v.check(['Acme Electric', 'Prepared for Bluebonnet Homes', 'Your projects', 'Lot 14 Sage Meadow', 'Rough-in', 'Trim-out'], ['Rough Riders', 'Crew price', 'Gross profit', 'Sign in'])
    v.done(); cleanup()

    v = await open('pm', `/customers/${cust}`); await v.check(); click(v.container, 'Builder page')
    const d2 = await dialog(); await waitFor(() => expect(d2.textContent).toContain('Opened 1 time'), { timeout: 8000 })
    click(d2, 'Turn the link off'); click(await dialog(), 'Turn it off')
    await waitFor(async () => expect((await admin('select revoked_at from portal_links where token = $1', [token]))[0].revoked_at).toBeTruthy(), { timeout: 8000 })
    v.done(); cleanup()
    await see(null, `/portal/${token}`, ['This link isn’t valid'], ['Lot 14'])
    await see('emp', `/customers/${cust}`, [], ['Builder page'])
    await admin("delete from portal_links; delete from outbox where to_addr = 'super@bluebonnet.test'")
  })
})

describe('out for signature', () => {
  it('lists what is waiting, sends a reminder, and the owner sets the automatic reminder', async () => {
    const [{ token }] = await admin("insert into sign_links (company_id, kind, ref_id, snapshot, sent_to_email, send_count, last_sent_at) select company_id, 'proposal', gen_random_uuid(), snapshot || '{\"title\":\"Lot 77 Tracking Test\"}', 'bo@builder.test', 1, now() - interval '2 days' from sign_links where token = $1 returning token", [ID.token])
    try {
      const v = await open('owner', '/signatures'); await v.check(['Out for signature', 'Waiting on you', 'Opened, not signed', 'Waiting on customers', 'reminded by itself after 3 days', 'Sent, not opened', '2 days ago', 'bo@builder.test', 'Lot 77 Tracking Test'])
      const row = [...v.container.querySelectorAll('tbody tr')].find((r) => r.textContent.includes('bo@builder.test'))
      fireEvent.click([...row.querySelectorAll('button')].find((b) => b.textContent === 'Send a reminder'))
      await waitFor(() => expect(row.isConnected ? v.container.textContent : '').toContain('2 times'), { timeout: 8000 })
      const [o] = await admin("select subject from outbox where link = $1 order by created_at desc limit 1", ['/sign/' + token]); expect(o.subject).toMatch(/^Reminder: Proposal to review and sign/)
      fireEvent.change(v.container.querySelector('select[aria-label="Automatic reminder"]'), { target: { value: '0' } })
      await waitFor(() => expect(v.container.textContent).toContain('Automatic reminders are off'), { timeout: 8000 })
      fireEvent.click([...v.container.querySelectorAll('.seg button')].find((b) => b.textContent.startsWith('Closed')))
      await waitFor(() => expect(v.container.textContent).toMatch(/Signed|Nothing closed lately/)); v.done()
      await see('acct', '/signatures', ['Out for signature'], ['Send a reminder', 'Remind after']); await see('sched', '/signatures', ['Not available'])
    } finally { await admin("update companies set sign_reminder_days = 3"); await admin("delete from sign_links where token = $1", [token]); await admin("delete from outbox where link = $1", ['/sign/' + token]); await admin("delete from activity where action in ('sign_reminder_sent', 'sign_link_sent') and entity = 'sign_link' and entity_id not in (select ref_id from sign_links)") }
  })
})

describe('change history and backup', () => {
  it('an edit shows with its before and after; the owner downloads a backup, which is noted', async () => {
    const [{ id }] = await admin("select id from customers where name = 'Bluebonnet Homes' and company_id = (select company_id from profiles where email = 'owner@a.test')")
    let v = await open('owner', `/customers/${id}`); await v.check(['Bluebonnet Homes']); v.done(); cleanup()
    signInAs(U.owner); await supabase.from('customers').update({ notes: 'Pays on the 10th' }).eq('id', id)
    try {
      v = await open('owner', '/history'); await v.check(['Change history', 'changed customer', 'Bluebonnet Homes', 'Notes', 'Pays on the 10th', 'blank'])
      fireEvent.change(v.container.querySelector('select[aria-label="Kind of record"]'), { target: { value: 'vendors' } })
      await waitFor(() => expect(v.container.textContent).not.toContain('Pays on the 10th')); v.done(); cleanup()
      const { fetchBackup, backupWorkbook } = await import('../../src/pages/History.jsx')
      signInAs(U.owner); const data = await fetchBackup(); expect(data.companies.length).toBe(1); expect(data.jobs.length).toBeGreaterThan(0); expect(data.outbox).toBeUndefined()
      const bytes = await backupWorkbook(data); expect(bytes.byteLength).toBeGreaterThan(5000)
      v = await open('owner', '/settings?tab=data'); await v.check(['Download a backup', 'Download as a workbook (.xlsx)', 'Open the change history']); v.done(); cleanup()
      await see('acct', '/history', ['downloaded a backup of all company data']); await see('pm', '/history', ['Not available'])
    } finally { await admin("update customers set notes = '' where id = $1", [id]); await admin("delete from change_log") }
  })
})

describe('the field app with no signal', () => {
  const click = (root, label) => { const b = [...root.querySelectorAll('button')].find((x) => x.textContent.trim().startsWith(label)); expect(b, `button "${label}"`).toBeTruthy(); fireEvent.click(b) }
  const dialog = () => waitFor(() => { const d = [...document.querySelectorAll('[role=dialog]')].pop(); if (!d) throw new Error('no dialog'); return d })
  const shows = (v, text) => waitFor(() => expect(v.container.textContent).toContain(text), { timeout: 8000 })
  const net = (on) => { Object.defineProperty(window.navigator, 'onLine', { value: on, configurable: true }); window.dispatchEvent(new Event(on ? 'online' : 'offline')) }
  it('a clock-in made offline shows as waiting, then sends itself with the time of the tap', async () => {
    await admin('delete from time_entries where employee_id = $1', [U.emp.id]); localStorage.clear()
    try {
      const v = await open('emp', '/field'); await v.check(['Not clocked in'], ['No connection'])
      net(false); await shows(v, 'No connection.')
      click(v.container, 'Clock in'); const d = await dialog()
      fireEvent.change(d.querySelector('select'), { target: { value: ID.job } }); click(d, 'Clock in')
      await shows(v, 'Clocked in, waiting to send'); await shows(v, '1 waiting to send: Clock in')
      expect((await admin('select count(*)::int n from time_entries where employee_id = $1', [U.emp.id]))[0].n).toBe(0)
      const tapped = JSON.parse(localStorage.getItem(`ciq-outq-${U.emp.id}`))[0].args.p_at
      net(true)
      await waitFor(async () => expect((await admin('select count(*)::int n from time_entries where employee_id = $1 and clock_out is null', [U.emp.id]))[0].n).toBe(1), { timeout: 8000 })
      await waitFor(() => { const t = v.container.textContent; expect(t).toContain('Clocked in'); expect(t).not.toContain('waiting to send'); expect(t).not.toContain('No connection') }, { timeout: 8000 })
      const [e] = await admin('select clock_in, sent_late from time_entries where employee_id = $1', [U.emp.id]); expect(new Date(e.clock_in).toISOString().slice(0, 19)).toBe(tapped.slice(0, 19)); expect(e.sent_late).toBe(false)
      // something the server refuses is kept and shown, not lost
      await waitFor(() => expect([...v.container.querySelectorAll('button')].some((b) => b.textContent === 'Clock out')).toBe(true))
      net(false); click(v.container, 'Clock out'); await shows(v, 'Not clocked in')
      await admin('delete from time_entries where employee_id = $1', [U.emp.id]); net(true)
      await shows(v, 'Clock out from'); await shows(v, 'wasn’t recorded'); click(v.container, 'Dismiss'); await waitFor(() => expect(v.container.textContent).not.toContain('wasn’t recorded')); v.done()
    } finally { net(true); localStorage.clear(); await admin('delete from time_entries where employee_id = $1', [U.emp.id]) }
  })
})

describe('one login, several companies', () => {
  it('an owner adds a second company, switches to it from the account menu, and the first one’s records are gone from view', async () => {
    const assign = vi.fn(); const loc = window.location; Object.defineProperty(window, 'location', { value: { ...loc, origin: loc.origin, assign }, configurable: true })
    const [me] = await admin("select company_id from profiles where email = 'owner@a.test'")
    try {
      let v = await open('owner', '/settings'); await v.check(['Another company'])
      fireEvent.change(v.container.querySelector('input[placeholder="Second Electric LLC"]'), { target: { value: 'Second Electric LLC' } })
      fireEvent.click([...v.container.querySelectorAll('button')].find((b) => b.textContent === 'Add the company'))
      await waitFor(() => expect(v.container.textContent).toContain('Second Electric LLC is ready'), { timeout: 8000 })
      fireEvent.click(v.container.querySelector('button[aria-label="Account"]')); await waitFor(() => expect(v.container.textContent).toContain('Switch company'))
      fireEvent.click([...v.container.querySelectorAll('button.item')].find((b) => b.textContent.startsWith('Second Electric LLC')))
      await waitFor(() => expect(assign).toHaveBeenCalledWith('/'), { timeout: 8000 }); v.done(); cleanup()
      v = await open('owner', '/customers'); await v.check(['Customers'], ['Bluebonnet Homes'])
      expect(v.container.querySelector('.rail .co').textContent).toBe('Second Electric LLC'); v.done(); cleanup()
      signInAs(U.pm); const { data: away } = await supabase.rpc('company_away'); expect(away).toBeNull()   // not an owner
      signInAs(U.owner); await supabase.rpc('company_switch', { p_company: me.company_id })
      await see('owner', '/customers', ['Bluebonnet Homes'])
    } finally {
      Object.defineProperty(window, 'location', { value: loc, configurable: true })
      await admin("select set_config('ciq.switching', '1', false)"); await admin(`update profiles set company_id = '${me.company_id}', role = 'owner', active = true where email = 'owner@a.test'`); await admin("select set_config('ciq.switching', '', false)")
      await admin("delete from memberships"); await admin("delete from companies where name = 'Second Electric LLC'"); await admin('delete from change_log')
    }
  })
})

describe('inventory', () => {
  const click = (root, label) => { const b = [...root.querySelectorAll('button')].find((x) => x.textContent.trim().startsWith(label)); expect(b, `button "${label}"`).toBeTruthy(); expect(b.disabled, `"${label}" is enabled`).toBe(false); fireEvent.click(b) }
  const dialog = () => waitFor(() => { const d = [...document.querySelectorAll('[role=dialog]')].pop(); if (!d) throw new Error('no dialog'); return d })
  const shows = (v, text) => waitFor(() => expect(v.container.textContent).toContain(text), { timeout: 8000 })
  const type = (d, label, value) => { const f = [...d.querySelectorAll('label')].find((l) => l.textContent.startsWith(label)); expect(f, label).toBeTruthy(); fireEvent.change(f.querySelector('input, select'), { target: { value } }) }
  it('stock is received, issued to a job (which costs the job), and a low item goes on the reorder list', async () => {
    const [o] = await admin("select company_id from profiles where email = 'owner@a.test'")
    const [m] = await admin(`insert into materials (company_id, name, unit, cost, reorder_point, reorder_qty) values ('${o.company_id}', 'Test wire 12/2', 'roll', 90, 3, 10) returning id`)
    try {
      const v = await open('sched', '/inventory'); await v.check(['Inventory', 'Stock value', 'To reorder', 'Test wire 12/2', 'Low'])
      const row = () => [...v.container.querySelectorAll('tbody tr')].find((r) => r.textContent.includes('Test wire 12/2'))
      click(row(), 'Receive'); let d = await dialog(); type(d, 'Quantity', '10'); click(d, 'Record it')
      await waitFor(() => expect(row().textContent).toContain('Shop 10'), { timeout: 8000 }); expect(row().textContent).not.toContain('Low'); await shows(v, '$900.00')
      click(row(), 'Issue'); d = await dialog(); type(d, 'Job', ID.job); type(d, 'Quantity', '8'); click(d, 'Record it')
      await waitFor(() => expect(row().textContent).toContain('Shop 2'), { timeout: 8000 }); expect(row().textContent).toContain('Low')
      const [c] = await admin(`select amount, description from job_costs where job_id = '${ID.job}' and vendor = 'From stock'`); expect(c).toEqual({ amount: 720, description: '8 roll Test wire 12/2' })
      fireEvent.click([...v.container.querySelectorAll('[role=tab], .tabs button')].find((b) => b.textContent.startsWith('Reorder'))); await shows(v, 'Start a purchase order for these'); await v.check(['Test wire 12/2'])
      fireEvent.click([...v.container.querySelectorAll('[role=tab], .tabs button')].find((b) => b.textContent === 'Activity')); await shows(v, 'Issued to a job'); await v.check(['Received', '+10', '-8']); v.done()
      await see('acct', '/inventory', ['Test wire 12/2'], ['Receive stock']); await see('est', '/inventory', ['Not available'])
    } finally { await admin(`delete from stock_moves where material_id = '${m.id}'`); await admin(`delete from job_costs where vendor = 'From stock'`); await admin(`delete from materials where id = '${m.id}'`); await admin("delete from stock_locations"); await admin('delete from change_log') }
  })
})

describe('who’s where', () => {
  it('the office sees who is clocked in and where; the employee is told when sharing is on', async () => {
    await admin('delete from time_entries where employee_id = $1', [U.emp.id])
    const [o] = await admin("select company_id from profiles where email = 'owner@a.test'")
    await admin("insert into time_entries (company_id, employee_id, job_id, phase, clock_in, lat_in, lng_in) values ($1, $2, $3, 'rough', now() - interval '2 hours', 33.2, -96.7)", [o.company_id, U.emp.id, ID.job])
    try {
      await see('pm', '/locations', ['Who’s where', 'Live positions are off', 'Where they clocked in', 'Open in Maps', 'J-'])
      await see('emp', '/field', ['Clocked in'], ['Your location is shared'])
      await admin('update companies set share_locations = true where id = $1', [o.company_id])
      await admin("insert into user_locations (user_id, company_id, lat, lng, accuracy_m) values ($1, $2, 33.25, -96.75, 9)", [U.emp.id, o.company_id])
      await see('pm', '/locations', ['Live', 'just now', 'within 9 m'], ['Live positions are off'])
      await see('emp', '/field', ['Your location is shared with the office while you are clocked in'])
      await see('acct', '/locations', ['Not available'])
    } finally { await admin('update companies set share_locations = false where id = $1', [o.company_id]); await admin('delete from time_entries where employee_id = $1', [U.emp.id]); await admin('delete from change_log') }
  })
})

describe('messages', () => {
  it('an email is written to a customer and shows in their thread; a call is logged', async () => {
    const [{ id }] = await admin("select id from customers where name = 'Bluebonnet Homes' and company_id = (select company_id from profiles where email = 'owner@a.test')")
    await admin("update customers set email = 'bo@bluebonnet.test' where id = $1", [id])
    const shows = (v, text) => waitFor(() => expect(v.container.textContent).toContain(text), { timeout: 8000 })
    try {
      const v = await open('pm', `/customers/${id}`); await v.check(['Messages']); v.done(); cleanup()
      const m = await open('pm', `/messages?c=${id}`); await m.check(['Messages', 'Bluebonnet Homes', 'Nothing has been said yet', 'Send email'])
      fireEvent.change([...m.container.querySelectorAll('label')].find((l) => l.textContent.startsWith('Subject')).querySelector('input'), { target: { value: 'Trim-out next week' } })
      fireEvent.change(m.container.querySelector('textarea'), { target: { value: 'We plan to trim Lot 14 on Tuesday.' } })
      fireEvent.click([...m.container.querySelectorAll('button')].find((b) => b.textContent === 'Send email'))
      await shows(m, 'Email by'); await m.check(['Trim-out next week', 'We plan to trim Lot 14 on Tuesday.', 'to bo@bluebonnet.test', 'Sending'])
      const [o] = await admin("select subject, body, link from outbox where to_addr = 'bo@bluebonnet.test'"); expect(o.subject).toBe('Trim-out next week'); expect(o.body).toContain('Acme Electric'); expect(o.link).toBe('')
      fireEvent.change(m.container.querySelector('select[aria-label="Kind of message"]'), { target: { value: 'call_in' } })
      fireEvent.change(m.container.querySelector('textarea'), { target: { value: 'Bo called back: Tuesday works.' } })
      fireEvent.click([...m.container.querySelectorAll('button')].find((b) => b.textContent === 'Save'))
      await shows(m, 'Call from them, logged by'); await m.check(['Bo called back: Tuesday works.']); expect(m.container.querySelector('.inbox-row.on').textContent).toContain('Bluebonnet Homes'); m.done()
      await see('emp', '/messages', [], ['Bluebonnet Homes'])
    } finally { await admin('delete from messages'); await admin("delete from outbox where to_addr = 'bo@bluebonnet.test'"); await admin("update customers set email = '' where id = $1", [id]); await admin('delete from change_log') }
  })
})

describe('automations', () => {
  it('the owner makes a rule from an example; moving a job to trim then tells accounting', async () => {
    const dialog = () => waitFor(() => { const d = [...document.querySelectorAll('[role=dialog]')].pop(); if (!d) throw new Error('no dialog'); return d })
    const [o] = await admin("select company_id from profiles where email = 'owner@a.test'")
    const [j] = await admin("select id, status from jobs where id = $1", [ID.job])
    try {
      const v = await open('owner', '/settings?tab=auto'); await v.check(['Automations', 'No rules yet', 'Start from an example'])
      fireEvent.click([...v.container.querySelectorAll('button')].find((b) => b.textContent === 'Bill the rough-in when a job reaches trim'))
      const d = await dialog(); expect(d.textContent).toContain('Who is told'); fireEvent.click([...d.querySelectorAll('button')].find((b) => b.textContent === 'Save the rule'))
      await waitFor(() => expect(v.container.textContent).toContain('When a job moves to Trim-out, tell Accounting.'), { timeout: 8000 }); await v.check(['Hasn’t run yet', 'On']); v.done(); cleanup()
      await admin("update jobs set status = case when status = 'trim' then 'rough_in' else status end where id = $1", [ID.job]); await admin("update jobs set status = 'trim' where id = $1", [ID.job])
      const [n] = await admin("select title from notifications where company_id = $1 and title like '%is at trim: bill the rough-in' limit 1", [o.company_id]); expect(n.title).toMatch(/^J-\d+ /)
      await see('owner', '/settings?tab=auto', ['Ran 1 time', 'Recent runs', 'Done', 'Told: accounting'])
    } finally { await admin('delete from automations'); await admin("delete from notifications where title like '%bill the rough-in'"); await admin('update jobs set status = $2 where id = $1', [ID.job, j.status]); await admin('delete from change_log') }
  })
})

describe('selection studio', () => {
  it('the office offers options, the customer picks them, and they land on a change order to sign', async () => {
    HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: () => () => {}, set: () => true })
    const dialog = () => waitFor(() => { const d = [...document.querySelectorAll('[role=dialog]')].pop(); if (!d) throw new Error('no dialog'); return d })
    const shows = (v, text) => waitFor(() => expect(v.container.textContent).toContain(text), { timeout: 8000 })
    const [o] = await admin("select company_id from profiles where email = 'owner@a.test'")
    const [pi] = await admin(`insert into price_items (company_id, name, category, price, selectable, blurb) values ('${o.company_id}', 'Add a recessed can', 'Lighting', 145, true, 'One 6 inch LED can.') returning id`)
    try {
      let v = await open('pm', `/jobs/${ID.job}?tab=changes`); await v.check(['Selection studio'])
      fireEvent.click([...v.container.querySelectorAll('button')].find((b) => b.textContent.includes('Offer options to the customer')))
      const d = await dialog(); await waitFor(() => expect(d.textContent).toContain('Add a recessed can')); expect(d.textContent).toContain('1 chosen')
      fireEvent.click([...d.querySelectorAll('button')].find((b) => b.textContent === 'Make the customer’s page'))
      const input = await waitFor(() => { const i = v.container.querySelector('input[aria-label="Selection link"]'); if (!i) throw new Error('no link'); return i }, { timeout: 8000 })
      const token = input.value.split('/select/')[1]; await v.check(['Waiting on the customer', 'not opened yet']); v.done(); cleanup()
      const c = await open(null, `/select/${token}`); await c.check(['Acme Electric', 'Options and upgrades', 'Lighting', 'Add a recessed can', 'One 6 inch LED can.', '$145.00 each', 'Nothing chosen yet'])
      const more = c.container.querySelector('button[aria-label="One more Add a recessed can"]'); fireEvent.click(more); fireEvent.click(more); fireEvent.click(more)
      await shows(c, '$435.00'); fireEvent.change(c.container.querySelector('input[aria-label="Where: Add a recessed can"]'), { target: { value: 'Game room' } })
      fireEvent.change([...c.container.querySelectorAll('label')].find((l) => l.textContent.startsWith('Your full name')).querySelector('input'), { target: { value: 'Bo Builder' } })
      fireEvent.click([...c.container.querySelectorAll('button')].find((b) => b.textContent === 'Continue to review and sign'))
      await shows(c, 'Accept and sign'); await c.check(['Change order', 'Options and upgrades', 'Add a recessed can', 'Game room', '$435.00']); c.done(); cleanup()
      const [co] = await admin(`select status, amount from change_orders where job_id = '${ID.job}' and title = 'Options and upgrades'`); expect(co).toEqual({ status: 'sent', amount: 435 })
      v = await open('pm', `/jobs/${ID.job}?tab=changes`); await v.check(['Sent in', 'Bo Builder chose 3 × Add a recessed can', 'waiting for their signature']); v.done(); cleanup()
      await see(null, `/select/${token}`, ['These selections were sent in by', 'Review and sign the change order'], ['Continue to review and sign'])
      await see(null, '/select/nope', ['This link isn’t valid'])
    } finally {
      await admin(`begin; select set_config('app.co_decide', '1', true); delete from sign_links where ref_id in (select id from change_orders where job_id = '${ID.job}' and title = 'Options and upgrades'); alter table change_orders disable trigger user; delete from change_orders where job_id = '${ID.job}' and title = 'Options and upgrades'; alter table change_orders enable trigger user; commit`)
      await admin('delete from selections'); await admin(`delete from price_items where id = '${pi.id}'`); await admin("delete from notifications where title like 'Bo Builder chose%'"); await admin('delete from change_log')
    }
  })
})
