const crypto = require('crypto');
const { getSql } = require('./_db');

const FAMILY_COOKIE = 'hl_family';
const ADMIN_COOKIE = 'hl_admin';
const DEFAULT_ADMIN_EMAIL = 'shankranarayanan@gmail.com';
const MAX_ATTEMPTS = 5;
const LOCK_MINUTES = 15;

function sha256(str) {
  return crypto.createHash('sha256').update(String(str)).digest();
}

function safeEqual(a, b) {
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

function getSecret() {
  return process.env.SESSION_SECRET || 'fallback-dev-secret-change-in-vercel';
}

function getFamilyPin() {
  return (process.env.FAMILY_PIN || '').trim();
}

function getAdminConfig() {
  return {
    email: (process.env.ADMIN_EMAIL || DEFAULT_ADMIN_EMAIL).trim().toLowerCase(),
    password: (process.env.ADMIN_PASSWORD || '').trim()
  };
}

function pinVersion(secretMaterial) {
  return crypto.createHash('sha256').update(String(secretMaterial)).digest('hex').slice(0, 12);
}

function signToken(payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSecret()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expected = crypto.createHmac('sha256', getSecret()).update(body).digest('base64url');
  if (!safeEqual(sig, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!data || typeof data.exp !== 'number' || Date.now() > data.exp) return null;
    return data;
  } catch {
    return null;
  }
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function isHttps(req) {
  return req.headers['x-forwarded-proto'] === 'https' || Boolean(process.env.VERCEL_ENV);
}

function appendCookie(res, cookieStr) {
  const prev = res.getHeader('Set-Cookie');
  if (!prev) res.setHeader('Set-Cookie', [cookieStr]);
  else if (Array.isArray(prev)) res.setHeader('Set-Cookie', [...prev, cookieStr]);
  else res.setHeader('Set-Cookie', [prev, cookieStr]);
}

function setSessionCookie(req, res, name, value, maxAgeSeconds) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`
  ];
  if (isHttps(req)) parts.push('Secure');
  appendCookie(res, parts.join('; '));
}

function clearSessionCookie(req, res, name) {
  const parts = [
    `${name}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0'
  ];
  if (isHttps(req)) parts.push('Secure');
  appendCookie(res, parts.join('; '));
}

function verifyFamilySession(req) {
  const pin = getFamilyPin();
  if (!pin) return null;
  const cookies = parseCookies(req);
  const data = verifyToken(cookies[FAMILY_COOKIE]);
  if (!data || data.role !== 'family') return null;
  if (data.pv !== pinVersion(pin)) return null;
  return data;
}

function verifyAdminSession(req) {
  const { email, password } = getAdminConfig();
  if (!password) return null;
  const cookies = parseCookies(req);
  const data = verifyToken(cookies[ADMIN_COOKIE]);
  if (!data || data.role !== 'admin') return null;
  if (data.email !== email) return null;
  if (data.av !== pinVersion(`${email}:${password}`)) return null;
  return data;
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

async function checkLockout(scope, ip) {
  const sql = getSql();
  const key = `${scope}:${ip}`;
  const rows = await sql`
    SELECT failures, locked_until
    FROM login_attempts
    WHERE attempt_key = ${key}
  `;
  if (rows.length === 0) return { locked: false, minutesLeft: 0 };
  const row = rows[0];
  if (row.locked_until && new Date(row.locked_until).getTime() > Date.now()) {
    const ms = new Date(row.locked_until).getTime() - Date.now();
    return { locked: true, minutesLeft: Math.max(1, Math.ceil(ms / 60000)) };
  }
  return { locked: false, minutesLeft: 0 };
}

async function recordFailure(scope, ip) {
  const sql = getSql();
  const key = `${scope}:${ip}`;
  const rows = await sql`
    SELECT failures, locked_until, updated_at
    FROM login_attempts
    WHERE attempt_key = ${key}
  `;
  let failures = 1;
  if (rows.length > 0) {
    const prev = rows[0];
    const expired = prev.locked_until && new Date(prev.locked_until).getTime() <= Date.now();
    const stale = Date.now() - new Date(prev.updated_at).getTime() > LOCK_MINUTES * 60000;
    failures = (expired || stale) ? 1 : Number(prev.failures) + 1;
  }
  const lockedUntil = failures >= MAX_ATTEMPTS
    ? new Date(Date.now() + LOCK_MINUTES * 60000).toISOString()
    : null;

  await sql`
    INSERT INTO login_attempts (attempt_key, failures, locked_until, updated_at)
    VALUES (${key}, ${failures}, ${lockedUntil}, NOW())
    ON CONFLICT (attempt_key) DO UPDATE SET
      failures = ${failures},
      locked_until = ${lockedUntil},
      updated_at = NOW()
  `;

  return {
    locked: failures >= MAX_ATTEMPTS,
    remaining: Math.max(0, MAX_ATTEMPTS - failures)
  };
}

async function clearFailures(scope, ip) {
  const sql = getSql();
  await sql`DELETE FROM login_attempts WHERE attempt_key = ${`${scope}:${ip}`}`;
}

async function readJson(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { return {}; }
}

function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

module.exports = {
  FAMILY_COOKIE,
  ADMIN_COOKIE,
  safeEqual,
  getFamilyPin,
  getAdminConfig,
  pinVersion,
  signToken,
  setSessionCookie,
  clearSessionCookie,
  verifyFamilySession,
  verifyAdminSession,
  getClientIp,
  checkLockout,
  recordFailure,
  clearFailures,
  readJson,
  sendJson
};
