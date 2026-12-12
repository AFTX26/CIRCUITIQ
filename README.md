# CircuitIQ

One system to run an electrical contracting company: leads, estimates and proposals, jobs, subcontractor crew work
orders paid per square foot under roof, crew pay, customer billing, in-house employee time, and job costing.

This is the first release described in the build spec: one house can run from lead to final payment without leaving
the system. It is its own product (own repository, own database, own site). The interface kit, money helpers and
design tokens were carried over from MyDeskCRM; everything else was built for this.

## Who uses it

| Login | Sees |
|---|---|
| Owner | Everything, including Settings. |
| Estimator | Leads, customers, estimates, jobs. No crew pay. |
| Project manager | Jobs, work orders, approvals, costs, billing. |
| Scheduler | Crew board, job readiness, work orders and what each pays. No contract amounts, crew invoices or rate table. |
| Accounting | Crew invoices and payment runs, customer billing, compliance documents, 1099 totals. |
| Field employee (hourly) | A phone app: today's schedule, time clock, plans, daily reports, material requests. No money. |
| Crew lead (1099 subcontractor) | A phone portal for their own crew only: work orders, calendar, pay, documents. |

The database enforces these rules (row-level security plus functions that check the role); the screens only hide what a
role can't use.

## How a crew work order works

1. The office marks a house ready for rough-in or trim on the job, then creates the work order. Pay is calculated:
   square feet under roof x the crew's rate for that phase, plus approved adders, less backcharges.
2. The office sends it. The crew lead accepts, declines, or proposes another date before the response window ends.
3. Nothing goes on the calendar until the crew accepts or a proposed date is confirmed.
4. The crew works the checklist, adds photos and marks it complete. The office approves or sends it back for rework.
5. Approval creates the crew's invoice. The crew lead confirms it and signs the lien waiver.
6. Accounting pays confirmed invoices in a payment run. A crew whose insurance, license or paperwork has lapsed is held.

Square footage locks when the first work order is issued. A plan change goes through "Revise square footage", which
re-prices open work orders and sends them back to the crew.

## Setting it up

1. **Database.** Create a Supabase project. Apply `supabase/migrations/*.sql` in order.
2. **Sign-in emails.** In the Supabase project, set the site URL to the site's address (Authentication settings) so
   confirmation and password reset links come back to it. Keep "confirm email" on: invitations rely on it.
3. **Site.** Deploy to Netlify (`netlify.toml` is included) with two environment variables from the Supabase project's
   API settings: `VITE_SUPABASE_URL` and `VITE_SUPABASE_KEY` (the publishable key).
4. **First login.** The first person to create an account sets up the company and becomes the owner. After that,
   sign-up is by invitation only (Settings > People; crew leads are invited from the crew's page).
5. **Before the first work order.** In Settings: the adder list, the checklists, the agreement and lien waiver wording
   (from your attorney), and the crew pay rules. On each crew: its rates, documents and crew lead login.

Local development: copy `.env.example` to `.env.local`, then `npm install` and `npm run dev`.

## Tests

`npm test` runs five things (PostgreSQL 16 needed; start a throwaway server with `eval "$(qa/local-pg.sh)"`):

- `qa/unit.mjs`: the estimate math in the browser gives the same figures as the database.
- `qa/outbox.test.mjs`: the email and text sender with both providers faked: what goes on the wire, and how each
  answer (sent, busy, rejected, not connected) is read.
- `qa/run.sh`: rebuilds a test database from the migrations and runs `qa/sql/1*.sql`: one house from lead to final
  payment as the real roles (pay math, status rules, crews walled off from each other, a second company seeing
  nothing), privileges, the sample data going in and coming back out, and the email and text queue.
- `qa/check-queries.mjs`: every table, column and function the screens use exists in the schema.
- `vitest run`: every screen rendered for every role against that database, plus the crew flow, sample data and
  notification settings clicked through.

`npm run test:visual` (needs Chrome and Python's Playwright) opens every screen in a real browser as the owner, a crew
lead and a field employee, at phone and desktop width, against the same test database. It fails if a page scrolls
sideways, shows a load error or logs a console error, and leaves screenshots in `/tmp/shots`.

After applying migrations to a Supabase project, run `qa/fingerprint.sql` there and on the local test database: the
rows must match.

### Tests gate publishing

`.github/workflows/test.yml` runs `npm test` and a production build on GitHub for every push to `main`. When they
pass, the workflow moves the `production` branch to that commit. Netlify publishes www.mycircuitiq.com from
`production`, so a push that fails a test is never published and the live site stays on the last version that passed.
Work is pushed to `main` as before; nobody pushes to `production` by hand. Database migrations are still applied to
Supabase by hand before the push, and a new migration must leave the screens already published working, because the
database changes a few minutes before the site does.

## Watching the system

Three things make sure a problem reaches a person (migration 0070):

- **Screen errors.** A screen that throws while drawing is replaced by a short message with a Reload button
  (`src/components/ScreenBoundary.jsx`); the menu stays. That error, and any error nothing else caught, is sent to the
  database by `src/lib/report.js`. One row per distinct error per release, with link keys, tokens and email addresses
  scrubbed out. No signal and a just-released update are not reported.
- **The watch.** `platform_watch()` runs every ten minutes and emails the address in `platform.alert_email` about new
  screen errors, messages that could not be sent, scheduled jobs that failed and a send queue that has stopped. Each
  thing is reported once and at most one alert goes out every 30 minutes. With no address set it sends nothing. Set it
  with `update public.platform set alert_email = '…'` in the Supabase SQL editor.
- **The outside check.** `.github/workflows/uptime.yml` asks the site for its page and the database for
  `platform_health()` every ten minutes. When either fails three times in a row the run fails and GitHub emails the
  repository owner. This is what catches the database, the scheduler or the send queue itself being down.

## Sample data

Settings, Sample data loads two builders, four crews and eight houses at every stage, and removes them again
(`demo_load` / `demo_clear`, migration 0012). Records entered by hand are left alone.

## Email and text

Every notification is queued in `public.outbox` for email and/or text by the recipient's own settings (account menu,
Notifications), and invitations are emailed. The `send-outbox` edge function sends the queue once a minute. Set these
as function secrets in Supabase to connect the providers: `RESEND_API_KEY` and `MAIL_FROM` for email;
`TWILIO_ACCOUNT_SID`, `TWILIO_FROM` and either a restricted API key (`TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET`;
it only needs permission to create messages) or `TWILIO_AUTH_TOKEN` for texts. Until then messages are marked "Not sent" with
the reason and everything still shows under the bell. `platform.site_url` and `platform.functions_url` hold the site
address used in links and the project's functions address.

### Permission to text

A text only goes to a number that agreed to get texts from the company (`public.sms_consents`, migration 0067).
Customers agree on the company's own text sign-up page, whose address is set under Settings, Company; crews and staff
agree by ticking "Text me" under their own Notifications. Each record keeps the words the person agreed to. Replying
STOP ends it (Twilio answers the STOP itself; the next send comes back as error 21610 and the record is closed), and
the office can stop a number under Settings, Email and text. Signing links, reminders and texts from Messages skip or
refuse a number that hasn't agreed, and offer to email the sign-up page instead.

## The company's website

`website/forged-electric/` is Forged Electrical's public site (myforgedelectric.com): plain pages, nothing to build,
deployed as its own Netlify site with that folder as the base directory. Its two forms post straight to this database
with the publishable key: the text sign-up (`sms_consent_submit`) and the bid request (`web_request_submit`), which
becomes a lead and notifies the office. The pages at `/text-messages/`, `/privacy/` and `/terms/` are the ones the
text messaging registration (A2P 10DLC) points at; keep their wording in step with what the system sends.

## Not in this release

- **Plan takeoff from drawings.** Square footage and device counts are typed in. MyDeskCRM's AI-assisted takeoff was
  not carried over.
- **Moving money.** A payment run records that crews were paid; it doesn't send payments. There is no accounting sync.
- **PDFs.** Proposals, change orders and pay applications print from the browser.
- **Two-step sign-in**, offline use, and everything the spec lists under later phases (service dispatch, purchasing
  and inventory, receivables follow-up, workforce records, safety, fleet, the customer portal, AI agents).

## Where things are

- `supabase/migrations/`: the schema, security rules and business logic, in order.
- `src/pages/`: office screens; `src/pages/crew/`: the crew portal; `src/pages/field/`: the field app.
- `src/components/forms.jsx`: the form, table and history building blocks most screens are made of.
- `src/lib/constants.js`: the product's name and the status labels.
