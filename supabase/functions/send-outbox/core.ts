// Turns one queued message into an email (Resend) or a text (Twilio) and says how it went.
// No Deno or Node APIs here, only fetch, so the same file runs in the edge function and in qa/outbox.test.mjs.

export type Row = { id: string; channel: string; to_addr: string; subject: string; body: string; link: string; company: string; site_url: string; staff?: boolean; reply_to?: string | null };
export type Env = { RESEND_API_KEY?: string; MAIL_FROM?: string; TWILIO_ACCOUNT_SID?: string; TWILIO_AUTH_TOKEN?: string; TWILIO_API_KEY_SID?: string; TWILIO_API_KEY_SECRET?: string; TWILIO_FROM?: string };
export type Result = { result: "sent" | "retry" | "skipped" | "failed"; error?: string };
type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

const esc = (s: string) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));

// A link in a notification is a path inside the app ("/work-orders/…"); anything else is dropped rather than trusted.
export function absolute(site: string, link: string): string {
  const base = String(site ?? "").replace(/\/+$/, "");
  if (!/^https:\/\/[^\s/]+$/.test(base) || !/^\/(?!\/)/.test(link ?? "")) return "";
  return base + link;
}

// A signing link goes to a customer, not to someone with an account, so the wording differs.
export const toCustomer = (r: Row) => /^\/(sign|portal)\//.test(r.link ?? "");
const isPortal = (r: Row) => /^\/portal\//.test(r.link ?? "");

export function emailHtml(r: Row): string {
  const url = absolute(r.site_url, r.link);
  const button = url ? `<p style="margin:26px 0 6px"><a href="${esc(url)}" style="background:#1E88D6;color:#ffffff;text-decoration:none;font-weight:600;padding:11px 20px;border-radius:8px;display:inline-block">${isPortal(r) ? "Open your project page" : toCustomer(r) ? "Review and sign" : "Open in CircuitIQ"}</a></p>` : "";
  return `<!doctype html><html><body style="margin:0;background:#F3F5F9;font-family:-apple-system,'Segoe UI',Arial,sans-serif;color:#121C33">
<div style="max-width:560px;margin:0 auto;padding:24px 14px">
<div style="background:#0D1626;border-radius:12px 12px 0 0;padding:18px 24px;font-size:20px;font-weight:700;letter-spacing:.02em;color:#ffffff">CIRCUIT<span style="color:#2DB4F3">IQ</span></div>
<div style="background:#ffffff;border:1px solid #DCE2EC;border-top:0;border-radius:0 0 12px 12px;padding:24px">
<h1 style="font-size:19px;line-height:1.3;margin:0 0 10px">${esc(r.subject)}</h1>
${r.body ? `<p style="font-size:15px;line-height:1.5;margin:0;color:#33405A">${esc(r.body).replace(/\n/g, "<br>")}</p>` : ""}${button}
</div>
<p style="font-size:12px;color:#667085;margin:14px 6px 0">Sent by ${esc(r.company)} through CircuitIQ. ${isPortal(r) ? "If you weren't expecting this, you can ignore it." : toCustomer(r) ? "If you weren't expecting this, you can ignore it; nothing happens unless you sign." : r.staff === false ? (r.reply_to ? `Reply to this email to reach ${esc(r.company)}.` : "") : "You can turn these emails off under your account, Notifications."}</p>
</div></body></html>`;
}

export function emailText(r: Row): string {
  const url = absolute(r.site_url, r.link);
  return [r.subject, r.body, url, `Sent by ${r.company} through CircuitIQ.`].filter(Boolean).join("\n\n");
}

// One text, kept short: who it's from, what happened, where to look.
export function smsText(r: Row): string {
  const url = absolute(r.site_url, r.link);
  const head = `${r.company}: ${r.subject}`;
  const room = 300 - head.length - (url ? url.length + 1 : 0) - 2;   // 2: the full stop and the space before the body
  const body = r.body && room > 20 ? " " + (r.body.length > room ? r.body.slice(0, room - 1).trimEnd() + "…" : r.body) : "";
  return `${head}${head.endsWith(".") || !body ? "" : "."}${body}${url ? " " + url : ""}`;
}

const outcome = async (res: { ok: boolean; status: number; text: () => Promise<string> }, who: string): Promise<Result> => {
  if (res.ok) return { result: "sent" };
  const detail = (await res.text().catch(() => "")).slice(0, 200);
  return { result: res.status === 429 || res.status >= 500 ? "retry" : "failed", error: `${who} ${res.status}: ${detail}` };
};

export async function deliver(r: Row, env: Env, fetchFn: Fetch = fetch as unknown as Fetch): Promise<Result> {
  try {
    if (r.channel === "email") {
      if (!env.RESEND_API_KEY || !env.MAIL_FROM) return { result: "skipped", error: "Email isn't connected yet. Add RESEND_API_KEY and MAIL_FROM to the send-outbox function's secrets." };
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.to_addr)) return { result: "failed", error: "Not an email address." };
      const res = await fetchFn("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json", "Idempotency-Key": `outbox-${r.id}` },
        body: JSON.stringify({ from: env.MAIL_FROM, to: [r.to_addr], subject: r.subject, html: emailHtml(r), text: emailText(r), ...(r.reply_to ? { reply_to: r.reply_to } : {}) }),
      });
      return outcome(res, "Resend");
    }
    if (r.channel === "sms") {
      // Signs in with a restricted API key when one is set (it can be limited to sending messages and revoked on its own), else with the account's auth token.
      const twilioUser = env.TWILIO_API_KEY_SID && env.TWILIO_API_KEY_SECRET ? env.TWILIO_API_KEY_SID : env.TWILIO_ACCOUNT_SID;
      const twilioPass = env.TWILIO_API_KEY_SID && env.TWILIO_API_KEY_SECRET ? env.TWILIO_API_KEY_SECRET : env.TWILIO_AUTH_TOKEN;
      if (!env.TWILIO_ACCOUNT_SID || !twilioPass || !env.TWILIO_FROM) return { result: "skipped", error: "Texting isn't connected yet. Add TWILIO_ACCOUNT_SID, TWILIO_FROM and either TWILIO_API_KEY_SID with TWILIO_API_KEY_SECRET or TWILIO_AUTH_TOKEN to the send-outbox function's secrets." };
      if (!/^\+[1-9][0-9]{7,14}$/.test(r.to_addr)) return { result: "failed", error: "Not a mobile number." };
      const form = new URLSearchParams({ To: r.to_addr, Body: smsText(r) });
      form.set(env.TWILIO_FROM.startsWith("MG") ? "MessagingServiceSid" : "From", env.TWILIO_FROM);
      const res = await fetchFn(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(env.TWILIO_ACCOUNT_SID)}/Messages.json`, {
        method: "POST",
        headers: { Authorization: "Basic " + btoa(`${twilioUser}:${twilioPass}`), "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      });
      return outcome(res, "Twilio");
    }
    return { result: "failed", error: `Unknown channel ${r.channel}` };
  } catch (e) {
    return { result: "retry", error: String(e instanceof Error ? e.message : e).slice(0, 200) };   // network trouble: try again later
  }
}
