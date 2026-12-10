// Forged Electrical website forms. Both send to the company's CircuitIQ account: the text sign-up records the
// person's agreement (with the words shown beside the box), and a bid request becomes a lead for the office.
// The key below is the public one that is meant to be in a web page; it can only reach these two forms.
(function () {
  var API = 'https://srkzqstqunersghkxltw.supabase.co/rest/v1/rpc/'
  var KEY = 'sb_publishable_hj6sGxSEV9JwlveWPioLMw_FFGnD3lS'
  var COMPANY = 'e4ed3fd7-615e-4090-a921-d22cb10f4800'
  var PHONE = '940-595-7420'

  function call(fn, p) {
    return fetch(API + fn, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: KEY, Authorization: 'Bearer ' + KEY }, body: JSON.stringify({ p: p }) })
      .then(function (r) { return r.json().catch(function () { return null }).then(function (j) { if (!r.ok) throw new Error(j && j.message && r.status === 400 ? j.message : ''); return j }) })
  }

  function wire(form, fn, sentText, sendingText) {
    var msg = form.querySelector('[data-msg]'), btn = form.querySelector('button[type=submit]'), label = btn.textContent
    var say = function (text, kind) { msg.textContent = text; msg.className = 'msg ' + kind; msg.hidden = false }
    form.addEventListener('submit', function (e) {
      e.preventDefault()
      var f = form.elements, box = f.agree, words = form.querySelector('[data-wording]')
      var p = { company: COMPANY, name: f.name.value, phone: f.phone.value, email: f.email ? f.email.value : '', website: f.website.value,
        agree: !!(box && box.checked), wording: box && box.checked && words ? words.textContent.replace(/\s+/g, ' ').trim() : '', page: location.origin + location.pathname }
      if (f.type) p.type = f.type.value
      if (f.details) p.details = f.details.value
      btn.disabled = true; btn.textContent = sendingText; msg.hidden = true
      call(fn, p).then(function () { form.reset(); say(sentText, 'good') })
        .catch(function (err) { say(err.message || 'That didn’t go through. Please try again, or call us at ' + PHONE + '.', 'bad') })
        .then(function () { btn.disabled = false; btn.textContent = label; msg.focus() })
    })
  }

  var texts = document.querySelector('form[data-form=texts]')
  if (texts) wire(texts, 'sms_consent_submit', 'You’re signed up. A confirmation text is on its way to your phone. Reply STOP to it at any time to opt out.', 'Signing you up…')
  var request = document.querySelector('form[data-form=request]')
  if (request) wire(request, 'web_request_submit', 'Request sent. We’ll get back to you with next steps.', 'Sending…')
})()
