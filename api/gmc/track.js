// Charlie's Blanks tracking: looks up a DHL shipment for the Docket Tracking tab.
// Reads the DHL "Shipment Tracking - Unified" API, which covers DHL Express waybills.
// Members only: the request must carry a Firebase ID token from a Docket member.
//
// Env var (Vercel, Docket project):
//   DHL_API_KEY   API key from a free developer.dhl.com app with "Shipment Tracking - Unified" enabled
//
// Query: ?n=<tracking number>. Returns { ok, status, code, where, when, eta, from, to, service, events[] }.
// Without the key it answers { ok:false, needsKey:true } so the tab can fall back to a link to DHL.
import { verifyMember } from './_member.js';

function place(loc) {
  const a = (loc && loc.address) || {};
  return [a.addressLocality, a.countryCode].filter(Boolean).join(', ');
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    await verifyMember(req);
  } catch (e) {
    res.status(e.status || 401).json({ ok: false, error: e.message });
    return;
  }

  const n = String((req.query && req.query.n) || '').replace(/[^0-9A-Za-z]/g, '').slice(0, 40);
  if (!n) { res.status(400).json({ ok: false, error: 'No tracking number' }); return; }

  const key = process.env.DHL_API_KEY;
  if (!key) { res.status(200).json({ ok: false, needsKey: true, error: 'DHL_API_KEY is not set in Vercel yet' }); return; }

  try {
    const r = await fetch('https://api-eu.dhl.com/track/shipments?trackingNumber=' + encodeURIComponent(n) + '&language=en', {
      headers: { 'DHL-API-Key': key, Accept: 'application/json' }
    });
    const text = await r.text();
    let d = null;
    try { d = JSON.parse(text); } catch (e) { d = null; }
    if (r.status === 404) { res.status(200).json({ ok: false, notFound: true, error: 'DHL has no record of this number yet' }); return; }
    if (r.status === 401 || r.status === 403) { res.status(200).json({ ok: false, error: 'DHL rejected the API key' }); return; }
    if (r.status === 429) { res.status(200).json({ ok: false, error: 'DHL daily lookup limit reached, try again later' }); return; }
    if (!r.ok || !d) { res.status(200).json({ ok: false, error: (d && (d.detail || d.title)) || ('DHL answered ' + r.status) }); return; }

    const s = (d.shipments || [])[0];
    if (!s) { res.status(200).json({ ok: false, notFound: true, error: 'DHL has no record of this number yet' }); return; }
    const st = s.status || {};
    res.status(200).json({
      ok: true,
      number: s.id || n,
      service: s.service || '',
      code: st.statusCode || 'unknown',
      status: (st.status && !/^[0-9]+$/.test(String(st.status)) ? st.status : '') || st.description || '',   // DHL Express sends a numeric code in status
      detail: st.description || '',
      where: place(st.location),
      when: st.timestamp || '',
      eta: s.estimatedTimeOfDelivery || '',
      from: place(s.origin),
      to: place(s.destination),
      pieces: (s.details && s.details.totalNumberOfPieces) || null,
      events: (s.events || []).slice(0, 40).map(function (e) {
        return { when: e.timestamp || '', where: place(e.location), code: e.statusCode || '', text: e.description || (e.status && !/^[0-9]+$/.test(String(e.status)) ? e.status : '') || '' };
      })
    });
  } catch (e) {
    res.status(200).json({ ok: false, error: 'Could not reach DHL: ' + (e.message || String(e)) });
  }
}
