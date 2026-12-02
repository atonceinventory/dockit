// Docket member check, shared by the GMC endpoints: the request must carry a Firebase ID token
// from a Docket member. (Files starting with _ are not served as endpoints.)
import crypto from 'node:crypto';

const FIREBASE_PROJECT = 'docket-6159b';
const MEMBERS = ['griffgamble1@gmail.com', 'byhollyholiday@gmail.com', 'hello@gm-charlie.com'];

// ---------- Firebase ID token check ----------

let certCache = null;
async function firebaseCerts() {
  if (certCache && certCache.exp > Date.now()) return certCache.keys;
  const res = await fetch('https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com');
  const keys = await res.json();
  const cc = /max-age=(\d+)/.exec(res.headers.get('cache-control') || '');
  certCache = { keys: keys, exp: Date.now() + (cc ? Number(cc[1]) : 3600) * 1000 };
  return keys;
}

function b64urlJson(s) { return JSON.parse(Buffer.from(s, 'base64url').toString('utf8')); }

export async function verifyMember(req) {
  const h = req.headers.authorization || '';
  const tok = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!tok) throw httpErr(401, 'Sign in to Docket first');
  const parts = tok.split('.');
  if (parts.length !== 3) throw httpErr(401, 'Bad token');
  const header = b64urlJson(parts[0]);
  const claims = b64urlJson(parts[1]);
  const keys = await firebaseCerts();
  const pem = keys[header.kid];
  if (!pem || header.alg !== 'RS256') throw httpErr(401, 'Unknown signing key');
  const ok = crypto.verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), crypto.createPublicKey(pem), Buffer.from(parts[2], 'base64url'));
  const now = Math.floor(Date.now() / 1000);
  if (!ok) throw httpErr(401, 'Token signature invalid');
  if (claims.aud !== FIREBASE_PROJECT || claims.iss !== 'https://securetoken.google.com/' + FIREBASE_PROJECT) throw httpErr(401, 'Token is for another app');
  if (!claims.exp || claims.exp < now) throw httpErr(401, 'Session expired, sign in again');
  const email = String(claims.email || '').toLowerCase().trim();
  if (MEMBERS.indexOf(email) === -1) throw httpErr(403, 'Not a Docket member');
  return email;
}

export function httpErr(status, msg) { const e = new Error(msg); e.status = status; return e; }
