// Logistics Pit finance: one JSON feed for the Finance tab in the Logistics Pit workspace.
//   - Sales and expenses from the Logistics Pit income and expenses Google Sheet (read via the same
//     service account as the GMC finance sheet). Cash basis, no GST (Logistics Pit is not registered).
// Owner only: Logistics Pit is private, so the Firebase ID token must be Griff's.
//
// Env vars (Vercel, Docket project):
//   PIT_SHEET_ID     the spreadsheet id (defaults to the FY2026-27 sheet)
//   GMC_SHEETS_SA    service account JSON (raw or base64) that the sheet is shared with; falls back to SOLIS_FIREBASE_SA

import crypto from 'node:crypto';
import { verifyMember } from '../gmc/_member.js';

const OWNER = 'griffgamble1@gmail.com';
const DEFAULT_SHEET = '19BdpR0fR0SiOjudGQ0eFhGq-RinKjA7mC3jZGdctGmw';
const TABS = { sales: 'Sales', expenses: 'Expenses' };
const CATS = ['Production and manufacturing', 'Samples and development', 'Freight in', 'Postage and packaging', 'Payment processing fees',
  'Software and subscriptions', 'Photography and creative', 'Marketing and advertising', 'Fees and charges', 'Other'];

export const config = { maxDuration: 30 };

function serviceAccount() {
  const raw = (process.env.GMC_SHEETS_SA || process.env.SOLIS_FIREBASE_SA || '').trim();
  if (!raw) return null;
  const json = raw.charAt(0) === '{' ? raw : Buffer.from(raw, 'base64').toString('utf8');
  return JSON.parse(json);
}

let sheetsTok = null;
async function sheetsToken(sa) {
  if (sheetsTok && sheetsTok.exp > Date.now() + 60000) return sheetsTok.token;
  const now = Math.floor(Date.now() / 1000);
  const b64 = function (o) { return Buffer.from(JSON.stringify(o)).toString('base64url'); };
  const unsigned = b64({ alg: 'RS256', typ: 'JWT' }) + '.' + b64({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/spreadsheets.readonly',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now, exp: now + 3600
  });
  const sig = crypto.sign('RSA-SHA256', Buffer.from(unsigned), sa.private_key).toString('base64url');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: unsigned + '.' + sig }).toString()
  });
  const data = await res.json();
  if (!res.ok) throw new Error('Google token error: ' + (data.error_description || data.error || res.status));
  sheetsTok = { token: data.access_token, exp: Date.now() + (data.expires_in || 3600) * 1000 };
  return sheetsTok.token;
}

async function readSheet(sheetId) {
  const sa = serviceAccount();
  if (!sa) throw new Error('No service account configured (GMC_SHEETS_SA)');
  let data, res;
  try {
    const token = await sheetsToken(sa);
    const ranges = Object.keys(TABS).map(function (k) { return 'ranges=' + encodeURIComponent("'" + TABS[k] + "'!A1:Z3000"); }).join('&');
    res = await fetch('https://sheets.googleapis.com/v4/spreadsheets/' + sheetId + '/values:batchGet?' + ranges + '&valueRenderOption=FORMATTED_VALUE', {
      headers: { Authorization: 'Bearer ' + token }
    });
    data = await res.json();
  } catch (e) { e.saEmail = sa.client_email; throw e; }
  if (!res.ok) {
    const e = new Error((data.error && data.error.message) || ('Sheets HTTP ' + res.status));
    e.status = res.status; e.saEmail = sa.client_email;
    throw e;
  }
  const out = {};
  Object.keys(TABS).forEach(function (k, i) { out[k] = rows((data.valueRanges[i] && data.valueRanges[i].values) || []); });
  return out;
}

// header row -> array of objects keyed by a normalised header
function rows(values) {
  if (!values.length) return [];
  const head = values[0].map(norm);
  return values.slice(1).filter(function (r) { return r.some(function (c) { return String(c).trim() !== ''; }); }).map(function (r) {
    const o = {};
    head.forEach(function (h, i) { if (h) o[h] = r[i] === undefined ? '' : String(r[i]).trim(); });
    return o;
  });
}
function norm(h) { return String(h || '').toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); }
function pick(o, names) { for (const n of names) { if (o[n] !== undefined && o[n] !== '') return o[n]; } return ''; }
function money(s) {
  if (s === undefined || s === null) return 0;
  const t = String(s).trim();
  if (!t || t === '-' || t === '–') return 0;
  const neg = /^\(.*\)$/.test(t) || /-/.test(t.replace(/^[^\d-]*/, '').charAt(0));
  const n = parseFloat(t.replace(/[^0-9.]/g, ''));
  return isNaN(n) ? 0 : (neg ? -n : n);
}
const MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };
function parseDate(s) {
  const t = String(s || '').trim();
  let m;
  if ((m = /^(\d{1,2})\s+([A-Za-z]{3,4})\.?\s+(\d{4})$/.exec(t))) { const mo = MON[m[2].toLowerCase()]; if (mo !== undefined) return new Date(Date.UTC(+m[3], mo, +m[1])); }
  if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(t))) { const y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; return new Date(Date.UTC(y, +m[2] - 1, +m[1])); }
  if ((m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t))) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  const d = new Date(t);
  return isNaN(d) ? null : new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
}
function monthKey(d) { return d ? d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') : ''; }
const r2 = function (x) { return Math.round(x * 100) / 100; };

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const email = await verifyMember(req);
    if (email !== OWNER) { res.status(403).json({ ok: false, error: 'Logistics Pit finance is private' }); return; }
  } catch (e) {
    res.status(e.status || 401).json({ ok: false, error: e.message });
    return;
  }

  // Australian financial year: 1 Jul -> 30 Jun. ?fy=2026 means FY2026-27.
  const now = new Date();
  const curStart = now.getUTCMonth() >= 6 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
  const fyYear = parseInt((req.query && req.query.fy) || curStart, 10) || curStart;
  const fyStart = Date.UTC(fyYear, 6, 1), fyEnd = Date.UTC(fyYear + 1, 6, 1);
  const months = [];
  for (let i = 0; i < 12; i++) {
    const d = new Date(Date.UTC(fyYear, 6 + i, 1));
    months.push({ key: monthKey(d), label: ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getUTCMonth()] + ' ' + String(d.getUTCFullYear()).slice(2), sales: 0, shipping: 0, out: 0 });
  }
  const mIdx = {}; months.forEach(function (m, i) { mIdx[m.key] = i; });
  const sheetId = process.env.PIT_SHEET_ID || DEFAULT_SHEET;
  const out = {
    ok: true,
    fy: { year: fyYear, label: 'FY' + fyYear + '-' + String(fyYear + 1).slice(2) },
    months: months, cats: [], sales: [], expenses: [],
    totals: { sales: 0, shipping: 0, moneyIn: 0, moneyOut: 0, net: 0, orders: 0, before: 0, position: 0 },
    sheet: { ok: false, url: 'https://docs.google.com/spreadsheets/d/' + sheetId + '/edit' },
    updatedAt: now.toISOString()
  };
  const t = out.totals, cat = {};
  let sh;
  try { sh = await readSheet(sheetId); }
  catch (e) {
    out.sheet.error = e.message || String(e);
    if (e.status === 403 || e.status === 404) out.sheet.saEmail = e.saEmail || null;
    res.status(200).json(out);
    return;
  }
  out.sheet.ok = true;
  // where each row falls: before this financial year (carried into the running position), in it, or after it
  const when = function (d) { return !d ? 'none' : (d.getTime() < fyStart ? 'before' : (d.getTime() < fyEnd ? 'in' : 'after')); };

  sh.sales.forEach(function (s) {
    const d = parseDate(pick(s, ['date']));
    const prod = money(pick(s, ['product sales']));
    const ship = money(pick(s, ['shipping charged']));
    const w = when(d);
    if (w === 'before') { t.before += prod + ship; return; }
    if (w !== 'in') return;
    out.sales.push({ date: d.toISOString().slice(0, 10), order: pick(s, ['order number', 'order']), customer: pick(s, ['customer']), items: pick(s, ['items']), product: prod, shipping: ship, total: r2(prod + ship) });
    t.sales += prod; t.shipping += ship; t.orders++;
    const mi = mIdx[monthKey(d)]; if (mi !== undefined) { months[mi].sales += prod; months[mi].shipping += ship; }
  });
  sh.expenses.forEach(function (e) {
    const d = parseDate(pick(e, ['date paid', 'date']));
    const amt = money(pick(e, ['amount paid', 'amount']));
    const c = pick(e, ['category']) || 'Other';
    const w = when(d);
    if (w === 'before') t.before -= amt;
    if (w === 'after' || w === 'none') return;
    out.expenses.push({ date: d.toISOString().slice(0, 10), supplier: pick(e, ['supplier']), description: pick(e, ['description']), category: c, amount: amt, notes: pick(e, ['notes']), before: w === 'before' });
    if (w !== 'in') return;
    t.moneyOut += amt; cat[c] = (cat[c] || 0) + amt;
    const mi = mIdx[monthKey(d)]; if (mi !== undefined) months[mi].out += amt;
  });

  t.moneyIn = t.sales + t.shipping;
  t.net = t.moneyIn - t.moneyOut;
  t.position = t.before + t.net;
  Object.keys(t).forEach(function (k) { t[k] = r2(t[k]); });
  months.forEach(function (m) { m.sales = r2(m.sales); m.shipping = r2(m.shipping); m.out = r2(m.out); });
  out.cats = CATS.concat(Object.keys(cat).filter(function (k) { return CATS.indexOf(k) === -1; }))
    .filter(function (k) { return cat[k]; }).map(function (k) { return { name: k, total: r2(cat[k]) }; });
  out.sales.sort(function (a, b) { return b.date.localeCompare(a.date); });
  out.expenses.sort(function (a, b) { return b.date.localeCompare(a.date); });
  res.status(200).json(out);
}
