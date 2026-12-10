// CircuitIQ: sends queued emails and texts (public.outbox, migration 0013). Called once a minute by the database
// scheduler with a token that lives in Vault. Each run claims the rows it sends first, so two runs never send the
// same message twice; a failed send waits longer before each new try and gives up after five.
import { createClient } from "npm:@supabase/supabase-js@2.49.8";
import { deliver, type Env, type Row } from "./core.ts";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const SECRET = (() => {
  try { return JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}")["default"]; } catch { return undefined; }
})() ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const admin = createClient(URL_, SECRET, { auth: { persistSession: false, autoRefreshToken: false } });
const env: Env = {
  RESEND_API_KEY: Deno.env.get("RESEND_API_KEY"), MAIL_FROM: Deno.env.get("MAIL_FROM"),
  TWILIO_ACCOUNT_SID: Deno.env.get("TWILIO_ACCOUNT_SID"), TWILIO_AUTH_TOKEN: Deno.env.get("TWILIO_AUTH_TOKEN"),
  TWILIO_API_KEY_SID: Deno.env.get("TWILIO_API_KEY_SID"), TWILIO_API_KEY_SECRET: Deno.env.get("TWILIO_API_KEY_SECRET"), TWILIO_FROM: Deno.env.get("TWILIO_FROM"),
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const { data: ok, error: tokenError } = await admin.rpc("outbox_check_token", { t: req.headers.get("x-outbox-token") ?? "" });
  if (tokenError) return json({ error: "Token check failed" }, 500);
  if (!ok) return json({ error: "Forbidden" }, 403);
  const { data: rows, error } = await admin.rpc("outbox_claim", { p_limit: 20 });
  if (error) return json({ error: error.message }, 500);
  const tally: Record<string, number> = { sent: 0, retry: 0, skipped: 0, failed: 0 };
  for (const r of (rows ?? []) as Row[]) {
    const res = await deliver(r, env);
    tally[res.result]++;
    await admin.rpc("outbox_done", { p_id: r.id, p_result: res.result, p_error: res.error ?? "" });
  }
  return json({ claimed: (rows ?? []).length, ...tally });
});
