// GMC calendar invites: when a dated GMC / Charlie's Blanks item is added, changed or removed in Docket,
// email it to the work addresses as a calendar invite, so it lands in Google Calendar and pings the phones.
// Members only: the request must carry a Firebase ID token from a Docket member.
//
// POST { events: [{ action: 'upsert' | 'cancel', id, title, date: 'YYYY-MM-DD', lane }] }
//
// Env vars (Vercel, Docket project):
//   RESEND_API_KEY   Resend key that can send from the GMC domain (required; without it nothing is sent)
//   GMC_CAL_FROM     sender, default "Docket <docket@gm-charlie.com>"
//   GMC_CAL_TO       comma-separated recipients for the shared workspaces, default griff@ and holly@gm-charlie.com
//   GMC_CAL_PRIVATE_TO  recipients for the private workspaces (Logistics Pit, Griff), default griff@gm-charlie.com

import { verifyMember } from './_member.js';

const DEFAULT_TO = 'griff@gm-charlie.com,holly@gm-charlie.com';
const DEFAULT_FROM = 'Docket <docket@gm-charlie.com>';
const LANE_NAMES = { gmc: 'Good Morning Charlie', cb: "Charlie's Blanks", pit: 'Logistics Pit', me: 'Griff' };
// Private workspaces: only their owner can send from them, and the invite goes to the owner alone.
const PRIVATE_LANES = { pit: true, me: true };
const PRIVATE_OWNER = 'griffgamble1@gmail.com';
const DEFAULT_PRIVATE_TO = 'griff@gm-charlie.com';
const NAMES = { 'griffgamble1@gmail.com': 'Griff', 'byhollyholiday@gmail.com': 'Holly', 'hello@gm-charlie.com': 'GMC' };

export const config = { maxDuration: 30 };

const clean = function (v, max) { return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max); };
const esc = function (s) { return String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n'); };
const html = function (s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); };
const addr = function (s) { const m = /<([^>]+)>/.exec(s); return (m ? m[1] : s).trim(); };
// iCalendar lines fold at 75 octets
function fold(line) {
  const out = []; let cur = '', bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > 73) { out.push(cur); cur = ' ' + ch; bytes = 1 + n; } else { cur += ch; bytes += n; }
  }
  out.push(cur);
  return out.join('\r\n');
}
const ymd = function (d) { return d.toISOString().slice(0, 10).replace(/-/g, ''); };
function niceDate(iso) {
  return new Date(iso + 'T00:00:00Z').toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

export function buildIcs(ev, opts) {
  const start = new Date(ev.date + 'T00:00:00Z');
  const end = new Date(start.getTime() + 86400000);
  const cancel = ev.action === 'cancel';
  const lines = [
    'BEGIN:VCALENDAR',
    'PRODID:-//Good Morning Charlie//Docket//EN',
    'VERSION:2.0',
    'CALSCALE:GREGORIAN',
    'METHOD:' + (cancel ? 'CANCEL' : 'REQUEST'),
    'BEGIN:VEVENT',
    'UID:docket-' + ev.id + '@personaldocket.com',
    'SEQUENCE:' + opts.sequence,
    'DTSTAMP:' + opts.now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, ''),
    'DTSTART;VALUE=DATE:' + ymd(start),
    'DTEND;VALUE=DATE:' + ymd(end),
    'SUMMARY:' + esc(ev.title),
    'DESCRIPTION:' + esc(opts.laneName + ' item in Docket' + (opts.by ? ', ' + (cancel ? 'removed' : 'set') + ' by ' + opts.by : '') + '. https://www.personaldocket.com/'),
    'URL:https://www.personaldocket.com/',
    'ORGANIZER;CN=Docket:mailto:' + opts.from,
  ].concat(opts.to.map(function (t) { return 'ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=FALSE:mailto:' + t; }), [
    'STATUS:' + (cancel ? 'CANCELLED' : 'CONFIRMED'),
    'TRANSP:TRANSPARENT',
  ], cancel ? [] : [
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + esc(ev.title), 'TRIGGER:PT9H', 'END:VALARM'   // 9am on the day
  ], ['END:VEVENT', 'END:VCALENDAR']);
  return lines.map(fold).join('\r\n') + '\r\n';
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.status(405).json({ ok: false, error: 'POST only' }); return; }
  let email;
  try { email = await verifyMember(req); }
  catch (e) { res.status(e.status || 401).json({ ok: false, error: e.message }); return; }

  const key = process.env.RESEND_API_KEY;
  if (!key) { res.status(503).json({ ok: false, error: 'Calendar emails are not switched on yet (RESEND_API_KEY missing)' }); return; }
  const from = process.env.GMC_CAL_FROM || DEFAULT_FROM;
  const split = function (v) { return v.split(',').map(function (s) { return s.trim(); }).filter(Boolean); };
  const sharedTo = split(process.env.GMC_CAL_TO || DEFAULT_TO);
  const privateTo = split(process.env.GMC_CAL_PRIVATE_TO || DEFAULT_PRIVATE_TO);

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const events = (Array.isArray(body.events) ? body.events : []).slice(0, 20).map(function (e) {
    return { action: e && e.action === 'cancel' ? 'cancel' : 'upsert', id: clean(e && e.id, 60).replace(/[^A-Za-z0-9_-]/g, ''), title: clean(e && e.title, 200), date: clean(e && e.date, 10), lane: clean(e && e.lane, 10) };
  }).filter(function (e) { return e.id && e.title && /^\d{4}-\d{2}-\d{2}$/.test(e.date) && LANE_NAMES[e.lane] && !isNaN(new Date(e.date + 'T00:00:00Z')) && (!PRIVATE_LANES[e.lane] || email === PRIVATE_OWNER); });
  if (!events.length) { res.status(400).json({ ok: false, error: 'No valid events' }); return; }

  const now = new Date();
  const sequence = Math.floor(now.getTime() / 1000) - 1760000000;   // always goes up, so a later change replaces an earlier one
  const by = NAMES[email] || email;
  const results = [];
  for (const ev of events) {
    const cancel = ev.action === 'cancel';
    const laneName = LANE_NAMES[ev.lane];
    const to = PRIVATE_LANES[ev.lane] ? privateTo : sharedTo;
    const ics = buildIcs(ev, { sequence: sequence, now: now, from: addr(from), to: to, by: by, laneName: laneName });
    const when = niceDate(ev.date);
    const subject = (cancel ? 'Removed: ' : '') + ev.title + ' (' + when + ')';
    const line = cancel
      ? '"' + ev.title + '" on ' + when + ' was removed from the ' + laneName + ' calendar in Docket by ' + by + '.'
      : '"' + ev.title + '" is on the ' + laneName + ' calendar in Docket for ' + when + ', set by ' + by + '.';
    try {
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: from, to: to, subject: subject,
          text: line + '\n\nhttps://www.personaldocket.com/',
          html: '<p style="font:15px Segoe UI,Tahoma,Arial,sans-serif;color:#111">' + html(line) + '</p><p style="font:13px Segoe UI,Tahoma,Arial,sans-serif"><a href="https://www.personaldocket.com/">Open Docket</a></p>',
          attachments: [{ filename: 'invite.ics', content: Buffer.from(ics).toString('base64'), content_type: 'text/calendar; charset=utf-8; method=' + (cancel ? 'CANCEL' : 'REQUEST') }]
        })
      });
      const d = await r.json().catch(function () { return {}; });
      results.push({ id: ev.id, ok: r.ok, error: r.ok ? undefined : (d.message || d.name || ('Resend HTTP ' + r.status)) });
    } catch (e) {
      results.push({ id: ev.id, ok: false, error: e.message || String(e) });
    }
  }
  const failed = results.filter(function (x) { return !x.ok; });
  res.status(failed.length === results.length ? 502 : 200).json({ ok: failed.length < results.length, sent: results.length - failed.length, failed: failed });
}
