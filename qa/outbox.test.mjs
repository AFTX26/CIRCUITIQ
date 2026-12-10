// The sender's own logic, with the two providers faked: what goes on the wire, and how each answer is read.
import assert from 'node:assert/strict'
import { absolute, deliver, emailHtml, smsText } from '../supabase/functions/send-outbox/core.ts'

const row = (o = {}) => ({ id: 'r1', channel: 'email', to_addr: 'lou@crew.test', subject: 'New work order: WO-12 Rough-in, 14 Sage Meadow Ln', body: 'Respond by Dec 8, 9:00 AM.', link: '/crew/work-orders/abc', company: 'Acme Electric', site_url: 'https://app.example.com/', ...o })
const mail = { RESEND_API_KEY: 're_test', MAIL_FROM: 'Acme <work@acme.test>' }
const sms = { TWILIO_ACCOUNT_SID: 'AC123', TWILIO_AUTH_TOKEN: 'tok', TWILIO_FROM: '+12145550100' }
const fake = (status, text = '{}') => { const calls = []; const f = async (url, init) => { calls.push({ url, ...init }); return { ok: status < 300, status, text: async () => text } }; f.calls = calls; return f }
let n = 0; const ok = (name) => { n++; console.log('ok - ' + name) }

assert.equal(absolute('https://app.example.com/', '/crew/pay'), 'https://app.example.com/crew/pay')
assert.equal(absolute('https://app.example.com', 'https://evil.test/x'), ''); assert.equal(absolute('https://app.example.com', '//evil.test'), '')
assert.equal(absolute('', '/x'), ''); assert.equal(absolute('http://app.example.com', '/x'), ''); assert.equal(absolute('https://app.example.com/path', '/x'), '')
ok('links are app paths on the https site; anything else is dropped')

let f = fake(200); let r = await deliver(row(), mail, f)
assert.deepEqual(r, { result: 'sent' }); assert.equal(f.calls[0].url, 'https://api.resend.com/emails')
assert.equal(f.calls[0].headers.Authorization, 'Bearer re_test'); assert.equal(f.calls[0].headers['Idempotency-Key'], 'outbox-r1')
let sent = JSON.parse(f.calls[0].body)
assert.deepEqual([sent.from, sent.to, sent.subject], ['Acme <work@acme.test>', ['lou@crew.test'], 'New work order: WO-12 Rough-in, 14 Sage Meadow Ln'])
assert.ok(sent.html.includes('href="https://app.example.com/crew/work-orders/abc"') && sent.html.includes('Respond by Dec 8') && sent.text.includes('https://app.example.com/crew/work-orders/abc'))
ok('an email goes to Resend with the subject, the body, the link and a key that stops double sends')

assert.ok(!emailHtml(row({ subject: '<script>alert(1)</script>', body: 'a & b <b>' })).includes('<script>'))
assert.ok(emailHtml(row({ body: 'a & b <b>' })).includes('a &amp; b &lt;b&gt;')); assert.ok(!emailHtml(row({ link: 'javascript:alert(1)' })).includes('Open in CircuitIQ'))
ok('text typed by people is escaped in the email, and a bad link gets no button')

{ const h = emailHtml(row({ to_addr: 'bo@builder.test', subject: 'Acme Electric sent you a contract to sign', body: 'Hi Bo,\nPlease review <it>.', link: '/sign/tok123' }))
  assert.ok(h.includes('Review and sign') && !h.includes('Open in CircuitIQ') && h.includes('href="https://app.example.com/sign/tok123"'))
  assert.ok(h.includes("nothing happens unless you sign") && !h.includes('Notifications')); assert.ok(h.includes('Hi Bo,<br>Please review &lt;it&gt;.'))
  assert.ok(emailHtml(row()).includes('Open in CircuitIQ') && emailHtml(row()).includes('Notifications')) }
ok('a signing email to a customer says Review and sign, keeps its line breaks, and has no staff wording')

{ const h = emailHtml(row({ subject: 'Your projects with Acme Electric', body: 'A page for you.', link: '/portal/tok9' }))
  assert.ok(h.includes('Open your project page') && h.includes('href="https://app.example.com/portal/tok9"') && !h.includes('unless you sign') && !h.includes('Notifications')) }
ok('a builder page email says Open your project page')

{ const m = row({ subject: 'Rough-in date', body: 'We start Monday.', link: '', staff: false, reply_to: 'office@acme.test' }); const h = emailHtml(m)
  assert.ok(h.includes('Reply to this email to reach') && !h.includes('Notifications') && !h.includes('<a href'))
  let sent; await deliver(m, { RESEND_API_KEY: 'k', MAIL_FROM: 'A <a@b.test>' }, async (u, init) => { sent = JSON.parse(init.body); return { ok: true, status: 200, text: async () => '' } })
  assert.equal(sent.reply_to, 'office@acme.test')
  let plain; await deliver(row({}), { RESEND_API_KEY: 'k', MAIL_FROM: 'A <a@b.test>' }, async (u, init) => { plain = JSON.parse(init.body); return { ok: true, status: 200, text: async () => '' } })
  assert.ok(!('reply_to' in plain) && emailHtml(row({})).includes('Notifications')) }
ok('a message to a customer has no button, says how to reply, and replies go to the company; a staff notification is unchanged')

assert.deepEqual((await deliver(row(), {}, fake(200))).result, 'skipped'); assert.deepEqual((await deliver(row(), { RESEND_API_KEY: 'x' }, fake(200))).result, 'skipped')
assert.equal((await deliver(row({ channel: 'sms', to_addr: '+14695550101' }), {}, fake(200))).result, 'skipped')
f = fake(200); await deliver(row(), {}, f); assert.equal(f.calls.length, 0)
ok('with no provider keys nothing is sent and the message is marked skipped, with the reason')

r = await deliver(row(), mail, fake(429, 'slow down')); assert.equal(r.result, 'retry'); assert.match(r.error, /Resend 429: slow down/)
assert.equal((await deliver(row(), mail, fake(503))).result, 'retry'); assert.equal((await deliver(row(), mail, fake(422, 'bad from'))).result, 'failed')
assert.equal((await deliver(row(), mail, async () => { throw new Error('socket hang up') })).result, 'retry')
assert.equal((await deliver(row({ to_addr: 'not-an-address' }), mail, fake(200))).result, 'failed')
ok('busy or broken provider: try again later; a rejected message or a bad address: failed')

f = fake(201); r = await deliver(row({ channel: 'sms', to_addr: '+14695550101' }), sms, f)
assert.deepEqual(r, { result: 'sent' }); assert.equal(f.calls[0].url, 'https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json')
assert.equal(f.calls[0].headers.Authorization, 'Basic ' + btoa('AC123:tok'))
let form = new URLSearchParams(f.calls[0].body)
assert.equal(form.get('To'), '+14695550101'); assert.equal(form.get('From'), '+12145550100')
assert.equal(form.get('Body'), 'Acme Electric: New work order: WO-12 Rough-in, 14 Sage Meadow Ln. Respond by Dec 8, 9:00 AM. https://app.example.com/crew/work-orders/abc')
ok('a text goes to Twilio from the company number, with who, what and the link')

f = fake(201); await deliver(row({ channel: 'sms', to_addr: '+14695550101' }), { ...sms, TWILIO_FROM: 'MG0123' }, f)
form = new URLSearchParams(f.calls[0].body); assert.equal(form.get('MessagingServiceSid'), 'MG0123'); assert.equal(form.get('From'), null)
assert.equal((await deliver(row({ channel: 'sms', to_addr: '4695550101' }), sms, fake(201))).result, 'failed')
assert.equal((await deliver(row({ channel: 'sms', to_addr: '+14695550101' }), sms, fake(400, '{"code":21610}'))).result, 'failed')
ok('a messaging service id is used when given; a number not in +1 form or an opted-out number fails')

f = fake(201); r = await deliver(row({ channel: 'sms', to_addr: '+14695550101' }), { TWILIO_ACCOUNT_SID: 'AC123', TWILIO_API_KEY_SID: 'SK456', TWILIO_API_KEY_SECRET: 'shh', TWILIO_FROM: '+12145550100' }, f)
assert.deepEqual(r, { result: 'sent' }); assert.equal(f.calls[0].url, 'https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json'); assert.equal(f.calls[0].headers.Authorization, 'Basic ' + btoa('SK456:shh'))
f = fake(201); await deliver(row({ channel: 'sms', to_addr: '+14695550101' }), { ...sms, TWILIO_API_KEY_SID: 'SK456', TWILIO_API_KEY_SECRET: 'shh' }, f); assert.equal(f.calls[0].headers.Authorization, 'Basic ' + btoa('SK456:shh'))
assert.equal((await deliver(row({ channel: 'sms', to_addr: '+14695550101' }), { TWILIO_ACCOUNT_SID: 'AC123', TWILIO_API_KEY_SID: 'SK456', TWILIO_FROM: '+12145550100' }, fake(201))).result, 'skipped')
ok('a restricted API key signs in when set, for the same account; half a key is not connected')

const long = smsText(row({ body: 'x'.repeat(900) })); assert.ok(long.length <= 300 && long.endsWith('https://app.example.com/crew/work-orders/abc') && long.includes('…'))
assert.equal(smsText(row({ body: '', link: '' })), 'Acme Electric: New work order: WO-12 Rough-in, 14 Sage Meadow Ln')
ok('a long message is cut to fit one text and keeps its link')
assert.equal((await deliver(row({ channel: 'fax' }), mail, fake(200))).result, 'failed')
console.log(`ALL ${n} SENDER CHECKS PASSED`)
