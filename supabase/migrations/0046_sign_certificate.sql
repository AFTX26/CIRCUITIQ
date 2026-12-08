-- 0046: what the signed PDF's certificate page prints. The signing link now also gives back when the document was
-- sent and first opened, the signer's network address and browser, and a fingerprint (SHA-256) of the exact
-- document that was signed, so a copy can be checked against it later. Only known once someone has the private link.
create or replace function public.sign_get(p_token text) returns jsonb language plpgsql security definer set search_path = public as $$
declare s sign_links; k contracts;
begin
  select * into s from sign_links where token = p_token;
  if not found then return jsonb_build_object('state', 'missing'); end if;
  if s.viewed_at is null then update sign_links set viewed_at = now() where token = p_token returning * into s; end if;
  if s.kind = 'contract' then select * into k from contracts where id = s.ref_id; end if;
  return jsonb_build_object('kind', s.kind, 'snapshot', s.snapshot,
    'state', case when s.signed_at is not null then s.decision when s.revoked_at is not null then 'revoked' when s.expires_at < now() then 'expired' else 'open' end,
    'signer_name', s.signer_name, 'signer_title', s.signer_title, 'signed_at', s.signed_at, 'signature', s.signature, 'consent_at', s.consent_at,
    'countersign', case when k.countersigned_at is not null and s.decision = 'accepted' then jsonb_build_object('name', k.countersigned_name, 'title', k.countersigned_title, 'at', k.countersigned_at, 'signature', k.countersignature) end,
    'record', case when s.signed_at is not null then jsonb_build_object('reference', left(s.token, 12), 'created_at', s.created_at, 'viewed_at', s.viewed_at, 'sent_to', coalesce(s.sent_to_email, s.sent_to_phone),
      'ip', s.signer_ip, 'browser', s.user_agent, 'fingerprint', encode(sha256(convert_to(s.snapshot::text, 'UTF8')), 'hex')) end);
end $$;
