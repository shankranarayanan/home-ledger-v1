#!/usr/bin/env bash
set -euo pipefail

mkdir -p api public

cat <<'EOF' > package.json
{
  "name": "home-ledger-vercel",
  "version": "2.0.0",
  "description": "Family expense ledger on Vercel with a shared PIN, admin dashboard, and a Neon Postgres database.",
  "private": true,
  "engines": {
    "node": "22.x"
  },
  "dependencies": {
    "@neondatabase/serverless": "^1.0.0"
  }
}
EOF

cat <<'EOF' > vercel.json
{
  "headers": [
    {
      "source": "/(.*)",
      "headers": [
        { "key": "X-Content-Type-Options", "value": "nosniff" },
        { "key": "Referrer-Policy", "value": "no-referrer" },
        { "key": "X-Frame-Options", "value": "DENY" },
        {
          "key": "Content-Security-Policy",
          "value": "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
        }
      ]
    }
  ]
}
EOF

cat <<'EOF' > public/manifest.webmanifest
{
  "name": "Home Ledger",
  "short_name": "Ledger",
  "description": "Family expense ledger",
  "start_url": "/",
  "scope": "/",
  "display": "standalone",
  "orientation": "portrait",
  "background_color": "#EEF2F0",
  "theme_color": "#0F5B4F",
  "icons": [
    { "src": "icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any" },
    { "src": "icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any" },
    { "src": "icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable" }
  ]
}
EOF

cat <<'EOF' > api/_db.js
const { neon } = require('@neondatabase/serverless');

let schemaReadyPromise = null;

function getSql() {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL environment variable is not set.');
  }
  return neon(process.env.DATABASE_URL);
}

const DEFAULT_RECURRING = [
  { expense_type: 'EMI', amount: 0, bank: 'ICICI Bank', sort_order: 1 },
  { expense_type: 'Children SIP', amount: 0, bank: 'SBI Bank', sort_order: 2 },
  { expense_type: 'Milk', amount: 0, bank: 'Cash', sort_order: 3 },
  { expense_type: 'Vegetables', amount: 0, bank: 'Cash', sort_order: 4 },
  { expense_type: 'Petrol', amount: 0, bank: 'ICICI Bank', sort_order: 5 },
  { expense_type: 'Metro card', amount: 0, bank: 'SBI Bank', sort_order: 6 }
];

async function ensureSchema() {
  if (!schemaReadyPromise) {
    schemaReadyPromise = (async () => {
      const sql = getSql();

      await sql`
        CREATE TABLE IF NOT EXISTS recurring (
          id SERIAL PRIMARY KEY,
          expense_type TEXT NOT NULL UNIQUE,
          amount NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
          bank TEXT NOT NULL,
          sort_order INT NOT NULL DEFAULT 0
        )
      `;

      await sql`
        CREATE TABLE IF NOT EXISTS expenses (
          id SERIAL PRIMARY KEY,
          expense_date DATE NOT NULL,
          expense_type TEXT NOT NULL,
          amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
          bank TEXT NOT NULL,
          added_by TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;

      await sql`
        CREATE INDEX IF NOT EXISTS idx_expenses_date
        ON expenses (expense_date DESC, id DESC)
      `;

      await sql`
        CREATE TABLE IF NOT EXISTS login_attempts (
          attempt_key TEXT PRIMARY KEY,
          failures INT NOT NULL DEFAULT 0,
          locked_until TIMESTAMPTZ,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;

      await sql`
        CREATE TABLE IF NOT EXISTS app_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        )
      `;

      const seeded = await sql`
        SELECT value FROM app_meta WHERE key = 'recurring_seeded'
      `;

      if (seeded.length === 0) {
        const existing = await sql`SELECT COUNT(*)::int AS cnt FROM recurring`;
        if (existing[0].cnt === 0) {
          for (const item of DEFAULT_RECURRING) {
            await sql`
              INSERT INTO recurring (expense_type, amount, bank, sort_order)
              VALUES (${item.expense_type}, ${item.amount}, ${item.bank}, ${item.sort_order})
              ON CONFLICT (expense_type) DO NOTHING
            `;
          }
        }
        await sql`
          INSERT INTO app_meta (key, value)
          VALUES ('recurring_seeded', 'true')
          ON CONFLICT (key) DO NOTHING
        `;
      }
    })().catch((err) => {
      schemaReadyPromise = null;
      throw err;
    });
  }
  return schemaReadyPromise;
}

module.exports = { getSql, ensureSchema };
EOF

cat <<'EOF' > api/_auth.js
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
EOF

cat <<'EOF' > api/auth.js
const { ensureSchema } = require('./_db');
const {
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
} = require('./_auth');

module.exports = async (req, res) => {
  try {
    await ensureSchema();

    if (req.method === 'GET') {
      const family = verifyFamilySession(req);
      const admin = verifyAdminSession(req);
      return sendJson(res, 200, {
        familyAuthenticated: Boolean(family),
        adminAuthenticated: Boolean(admin),
        adminEmail: admin ? admin.email : null
      });
    }

    if (req.method === 'DELETE') {
      const scope = (req.query && req.query.scope) || 'all';
      if (scope === 'admin') {
        clearSessionCookie(req, res, ADMIN_COOKIE);
      } else if (scope === 'family') {
        clearSessionCookie(req, res, FAMILY_COOKIE);
      } else {
        clearSessionCookie(req, res, FAMILY_COOKIE);
        clearSessionCookie(req, res, ADMIN_COOKIE);
      }
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST') {
      const body = await readJson(req);
      const mode = body.mode === 'admin' ? 'admin' : 'family';
      const ip = getClientIp(req);

      const lock = await checkLockout(mode, ip);
      if (lock.locked) {
        return sendJson(res, 429, {
          error: `Too many wrong tries. Try again in ${lock.minutesLeft} minute(s).`
        });
      }

      if (mode === 'admin') {
        const { email: expectedEmail, password: expectedPassword } = getAdminConfig();
        if (!expectedPassword) {
          return sendJson(res, 500, {
            error: 'ADMIN_PASSWORD is not configured in Vercel Environment Variables.'
          });
        }
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');

        if (!email || !password || email !== expectedEmail || !safeEqual(password, expectedPassword)) {
          const fail = await recordFailure('admin', ip);
          if (fail.locked) {
            return sendJson(res, 429, { error: 'Too many wrong tries. Locked for 15 minutes.' });
          }
          return sendJson(res, 401, {
            error: `Access denied. Only ${expectedEmail} can open this dashboard.`
          });
        }

        await clearFailures('admin', ip);
        const token = signToken({
          role: 'admin',
          email: expectedEmail,
          av: pinVersion(`${expectedEmail}:${expectedPassword}`),
          exp: Date.now() + 12 * 60 * 60 * 1000
        });
        setSessionCookie(req, res, ADMIN_COOKIE, token, 12 * 60 * 60);
        return sendJson(res, 200, { ok: true, email: expectedEmail });
      }

      const expectedPin = getFamilyPin();
      if (!expectedPin) {
        return sendJson(res, 500, {
          error: 'FAMILY_PIN is not configured in Vercel Environment Variables.'
        });
      }
      const pin = String(body.pin || '').trim();
      if (!pin || !safeEqual(pin, expectedPin)) {
        const fail = await recordFailure('family', ip);
        if (fail.locked) {
          return sendJson(res, 429, { error: 'Too many wrong PIN tries. Locked for 15 minutes.' });
        }
        return sendJson(res, 401, {
          error: `Wrong PIN (${fail.remaining} attempt${fail.remaining === 1 ? '' : 's'} left).`
        });
      }

      await clearFailures('family', ip);
      const token = signToken({
        role: 'family',
        pv: pinVersion(expectedPin),
        exp: Date.now() + 30 * 24 * 60 * 60 * 1000
      });
      setSessionCookie(req, res, FAMILY_COOKIE, token, 30 * 24 * 60 * 60);
      return sendJson(res, 200, { ok: true });
    }

    return sendJson(res, 405, { error: 'Method not allowed' });
  } catch (err) {
    console.error('auth error:', err);
    return sendJson(res, 500, { error: 'Server error' });
  }
};
EOF

cat <<'EOF' > api/ledger.js
const { getSql, ensureSchema } = require('./_db');
const { verifyFamilySession, readJson, sendJson } = require('./_auth');

const ALLOWED_BANKS = new Set([
  'ICICI Bank',
  'SBI Bank',
  'Indian Bank',
  'Indian Overseas Bank',
  'Cash'
]);

const ALLOWED_NAMES = new Set(['Kedharam', 'Usha', 'Raji', 'Shankra']);

function isValidMonth(m) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
}

function isValidDate(d) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const [y, m, day] = d.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, day));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === day;
}

function currentMonthIST() {
  const now = new Date(Date.now() + 330 * 60 * 1000);
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

module.exports = async (req, res) => {
  try {
    await ensureSchema();

    if (!verifyFamilySession(req)) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }

    const sql = getSql();

    if (req.method === 'GET') {
      const month = isValidMonth(req.query?.month || '') ? req.query.month : currentMonthIST();
      const monthStart = `${month}-01`;

      const [recurring, expenses] = await Promise.all([
        sql`
          SELECT id, expense_type, amount::float8 AS amount, bank, sort_order
          FROM recurring
          ORDER BY sort_order ASC, id ASC
        `,
        sql`
          SELECT
            id,
            TO_CHAR(expense_date, 'YYYY-MM-DD') AS expense_date,
            expense_type,
            amount::float8 AS amount,
            bank,
            added_by
          FROM expenses
          WHERE expense_date >= ${monthStart}::date
            AND expense_date < (${monthStart}::date + INTERVAL '1 month')
          ORDER BY expense_date DESC, id DESC
        `
      ]);

      return sendJson(res, 200, { month, recurring, expenses });
    }

    if (req.method === 'POST') {
      const body = await readJson(req);
      const amount = Number(body.amount);
      const expenseType = String(body.expense_type || '').trim().slice(0, 60);
      const bank = String(body.bank || '').trim();
      const addedBy = String(body.added_by || '').trim();
      const expenseDate = String(body.expense_date || '').trim();

      if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) {
        return sendJson(res, 400, { error: 'Enter a valid amount greater than 0.' });
      }
      if (!expenseType) {
        return sendJson(res, 400, { error: 'Choose an expense type.' });
      }
      if (!ALLOWED_BANKS.has(bank)) {
        return sendJson(res, 400, { error: 'Choose a valid bank or Cash.' });
      }
      if (!ALLOWED_NAMES.has(addedBy)) {
        return sendJson(res, 400, { error: 'Choose your name from the list.' });
      }
      if (!isValidDate(expenseDate)) {
        return sendJson(res, 400, { error: 'Choose a valid date.' });
      }

      const inserted = await sql`
        INSERT INTO expenses (expense_date, expense_type, amount, bank, added_by)
        VALUES (${expenseDate}::date, ${expenseType}, ${Math.round(amount * 100) / 100}, ${bank}, ${addedBy})
        RETURNING
          id,
          TO_CHAR(expense_date, 'YYYY-MM-DD') AS expense_date,
          expense_type,
          amount::float8 AS amount,
          bank,
          added_by
      `;

      return sendJson(res, 201, { expense: inserted[0] });
    }

    if (req.method === 'DELETE') {
      const id = Number(req.query?.id);
      if (!Number.isInteger(id) || id <= 0) {
        return sendJson(res, 400, { error: 'Invalid expense ID.' });
      }

      const deleted = await sql`
        DELETE FROM expenses WHERE id = ${id} RETURNING id
      `;
      if (deleted.length === 0) {
        return sendJson(res, 404, { error: 'Entry not found.' });
      }
      return sendJson(res, 200, { ok: true, id });
    }

    return sendJson(res, 405, { error: 'Method not allowed' });
  } catch (err) {
    console.error('ledger error:', err);
    return sendJson(res, 500, { error: 'Server error' });
  }
};
EOF

cat <<'EOF' > api/dashboard.js
const { getSql, ensureSchema } = require('./_db');
const { verifyAdminSession, readJson, sendJson } = require('./_auth');

const BANKS = ['ICICI Bank', 'SBI Bank', 'Indian Bank', 'Indian Overseas Bank', 'Cash'];
const MEMBERS = ['Kedharam', 'Usha', 'Raji', 'Shankra'];
const DISCRETIONARY_TYPES = new Set(['Eating out', 'Shopping', 'Travel', 'Gifts']);

function formatINR(n) {
  return '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');
}

function buildInsights({ months, categoryRows, bankRows, fixedTotal, fixedItems, latestMonth }) {
  const insights = [];

  if (!latestMonth || (latestMonth.variableTotal === 0 && fixedTotal === 0)) {
    insights.push({
      level: 'info',
      title: 'Start logging expenses to unlock tailored savings insights',
      detail: 'Once your family logs expenses across 1–2 months, this section automatically flags month-on-month spikes, top spending categories, and practical monthly caps.'
    });
    return insights;
  }

  if (months.length >= 2) {
    const prev = months[months.length - 2];
    const curr = months[months.length - 1];
    if (prev.variableTotal > 0) {
      const diff = curr.variableTotal - prev.variableTotal;
      const pct = (diff / prev.variableTotal) * 100;
      if (pct >= 15) {
        insights.push({
          level: 'warn',
          title: `Variable spending jumped ${pct.toFixed(0)}% in ${curr.month}`,
          detail: `Family-added expenses rose from ${formatINR(prev.variableTotal)} in ${prev.month} to ${formatINR(curr.variableTotal)} in ${curr.month} (+${formatINR(diff)}). Review the top categories below to see what drove this increase.`
        });
      } else if (pct <= -10) {
        insights.push({
          level: 'good',
          title: `Great control: variable spending dropped ${Math.abs(pct).toFixed(0)}% in ${curr.month}`,
          detail: `You saved ${formatINR(Math.abs(diff))} compared to ${prev.month}. Keep this momentum going.`
        });
      }
    }
  }

  const variableCategories = categoryRows.filter((c) => !c.isFixed);
  const totalVar = variableCategories.reduce((s, c) => s + c.total, 0);
  if (variableCategories.length > 0 && totalVar > 0) {
    const top = variableCategories[0];
    const monthlyAvg = top.total / Math.max(1, months.length);
    const save15 = monthlyAvg * 0.15;
    insights.push({
      level: 'tip',
      title: `Top variable spend: ${top.name} (${Math.round((top.total / totalVar) * 100)}% of added expenses)`,
      detail: `Averaging ${formatINR(monthlyAvg)}/month across ${top.count} entry(ies). Trimming ${top.name} by 15% frees up ~${formatINR(save15)}/month (${formatINR(save15 * 12)}/year).`
    });
  }

  const discretionaryTotal = variableCategories
    .filter((c) => DISCRETIONARY_TYPES.has(c.name))
    .reduce((s, c) => s + c.total, 0);
  if (discretionaryTotal > 0 && totalVar > 0) {
    const share = Math.round((discretionaryTotal / totalVar) * 100);
    const monthlyAvg = discretionaryTotal / Math.max(1, months.length);
    if (share >= 20) {
      insights.push({
        level: 'warn',
        title: `Discretionary lifestyle spend is ${share}% of family additions`,
        detail: `Eating out, Shopping, Travel, and Gifts average ${formatINR(monthlyAvg)}/month. Setting a firm monthly cap of ${formatINR(monthlyAvg * 0.8)} saves ~${formatINR(monthlyAvg * 0.2 * 12)}/year.`
      });
    }
  }

  const cashRow = bankRows.find((b) => b.bank === 'Cash');
  const totalAllBanks = bankRows.reduce((s, b) => s + b.total, 0);
  if (cashRow && totalAllBanks > 0) {
    const cashShare = Math.round((cashRow.total / totalAllBanks) * 100);
    if (cashShare >= 20) {
      insights.push({
        level: 'tip',
        title: `Cash accounts for ${cashShare}% of total outflow (${formatINR(cashRow.total)})`,
        detail: 'High cash usage often hides small impulse purchases. Shifting routine spends to UPI/bank accounts or keeping a weekly cash envelope limit helps prevent untracked leakage.'
      });
    }
  }

  const unconfiguredFixed = fixedItems.filter((f) => Number(f.amount) === 0);
  if (unconfiguredFixed.length > 0) {
    insights.push({
      level: 'info',
      title: `${unconfiguredFixed.length} fixed monthly bill(s) are set to ₹0`,
      detail: `Update ${unconfiguredFixed.map((u) => u.expense_type).join(', ')} in the Fixed Bills panel below so your month-on-month totals reflect true committed outflows.`
    });
  } else if (fixedTotal > 0) {
    const sip = fixedItems.find((f) => f.expense_type.toLowerCase().includes('sip'));
    const sipAmt = sip ? Number(sip.amount) : 0;
    const committedConsumption = fixedTotal - sipAmt;
    insights.push({
      level: 'info',
      title: `Fixed monthly commitment: ${formatINR(fixedTotal)}/month`,
      detail: sipAmt > 0
        ? `Includes ${formatINR(sipAmt)} in wealth-building SIP; true fixed living costs are ${formatINR(committedConsumption)}/month.`
        : 'Review utility, fuel, and recurring bills quarterly to catch silent price creep.'
    });
  }

  return insights;
}

module.exports = async (req, res) => {
  try {
    await ensureSchema();

    const admin = verifyAdminSession(req);
    if (!admin) {
      return sendJson(res, 401, { error: 'Admin authentication required.' });
    }

    const sql = getSql();

    if (req.method === 'POST') {
      const body = await readJson(req);
      const id = Number(body.id);
      const amount = Number(body.amount);
      const bank = String(body.bank || '').trim();

      if (!Number.isInteger(id) || id <= 0) {
        return sendJson(res, 400, { error: 'Invalid recurring bill ID.' });
      }
      if (!Number.isFinite(amount) || amount < 0 || amount > 100000000) {
        return sendJson(res, 400, { error: 'Enter a valid non-negative amount.' });
      }
      if (!BANKS.includes(bank)) {
        return sendJson(res, 400, { error: 'Invalid bank or Cash selection.' });
      }

      const updated = await sql`
        UPDATE recurring
        SET amount = ${Math.round(amount * 100) / 100}, bank = ${bank}
        WHERE id = ${id}
        RETURNING id, expense_type, amount::float8 AS amount, bank, sort_order
      `;
      if (updated.length === 0) {
        return sendJson(res, 404, { error: 'Fixed bill not found.' });
      }
      return sendJson(res, 200, { recurring: updated[0] });
    }

    if (req.method === 'GET') {
      const selectedMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(req.query?.month || '')
        ? req.query.month
        : 'all';

      const [recurring, monthlyRaw, expenses] = await Promise.all([
        sql`
          SELECT id, expense_type, amount::float8 AS amount, bank, sort_order
          FROM recurring
          ORDER BY sort_order ASC, id ASC
        `,
        sql`
          SELECT
            TO_CHAR(expense_date, 'YYYY-MM') AS month,
            SUM(amount)::float8 AS variable_total,
            COUNT(*)::int AS entry_count
          FROM expenses
          GROUP BY 1
          ORDER BY 1 ASC
        `,
        selectedMonth === 'all'
          ? sql`
              SELECT
                id,
                TO_CHAR(expense_date, 'YYYY-MM') AS month,
                TO_CHAR(expense_date, 'YYYY-MM-DD') AS expense_date,
                expense_type,
                amount::float8 AS amount,
                bank,
                added_by
              FROM expenses
              ORDER BY expense_date DESC, id DESC
            `
          : sql`
              SELECT
                id,
                TO_CHAR(expense_date, 'YYYY-MM') AS month,
                TO_CHAR(expense_date, 'YYYY-MM-DD') AS expense_date,
                expense_type,
                amount::float8 AS amount,
                bank,
                added_by
              FROM expenses
              WHERE TO_CHAR(expense_date, 'YYYY-MM') = ${selectedMonth}
              ORDER BY expense_date DESC, id DESC
            `
      ]);

      const fixedTotal = recurring.reduce((s, r) => s + Number(r.amount), 0);

      const months = monthlyRaw.map((m, idx) => {
        const variableTotal = Number(m.variable_total);
        const total = fixedTotal + variableTotal;
        const prevTotal = idx > 0 ? fixedTotal + Number(monthlyRaw[idx - 1].variable_total) : null;
        const momDiff = prevTotal !== null ? total - prevTotal : null;
        const momPct = prevTotal && prevTotal > 0 ? ((total - prevTotal) / prevTotal) * 100 : null;
        return {
          month: m.month,
          fixedTotal,
          variableTotal,
          total,
          entryCount: Number(m.entry_count),
          momDiff,
          momPct
        };
      });

      const catMap = new Map();
      for (const e of expenses) {
        const prev = catMap.get(e.expense_type) || { name: e.expense_type, total: 0, count: 0, isFixed: false };
        prev.total += Number(e.amount);
        prev.count += 1;
        catMap.set(e.expense_type, prev);
      }
      const monthCountForFixed = selectedMonth === 'all' ? Math.max(1, months.length) : 1;
      for (const r of recurring) {
        const amt = Number(r.amount) * monthCountForFixed;
        if (amt <= 0) continue;
        const key = `${r.expense_type} (Fixed)`;
        catMap.set(key, { name: key, total: amt, count: monthCountForFixed, isFixed: true });
      }
      const categoryRows = Array.from(catMap.values()).sort((a, b) => b.total - a.total);

      const bankMap = new Map(BANKS.map((b) => [b, { bank: b, total: 0, variable: 0, fixed: 0 }]));
      for (const e of expenses) {
        const row = bankMap.get(e.bank) || { bank: e.bank, total: 0, variable: 0, fixed: 0 };
        row.variable += Number(e.amount);
        row.total += Number(e.amount);
        bankMap.set(e.bank, row);
      }
      for (const r of recurring) {
        const amt = Number(r.amount) * monthCountForFixed;
        const row = bankMap.get(r.bank) || { bank: r.bank, total: 0, variable: 0, fixed: 0 };
        row.fixed += amt;
        row.total += amt;
        bankMap.set(r.bank, row);
      }
      const bankRows = Array.from(bankMap.values()).sort((a, b) => b.total - a.total);

      const memberMap = new Map(MEMBERS.map((m) => [m, { name: m, total: 0, count: 0 }]));
      for (const e of expenses) {
        const row = memberMap.get(e.added_by) || { name: e.added_by, total: 0, count: 0 };
        row.total += Number(e.amount);
        row.count += 1;
        memberMap.set(e.added_by, row);
      }
      const memberRows = Array.from(memberMap.values()).sort((a, b) => b.total - a.total);

      const latestMonth = months.length > 0 ? months[months.length - 1] : null;
      const insights = buildInsights({
        months,
        categoryRows,
        bankRows,
        fixedTotal,
        fixedItems: recurring,
        latestMonth
      });

      return sendJson(res, 200, {
        adminEmail: admin.email,
        selectedMonth,
        availableMonths: months.map((m) => m.month).reverse(),
        fixedTotal,
        recurring,
        months,
        categoryRows,
        bankRows,
        memberRows,
        insights
      });
    }

    return sendJson(res, 405, { error: 'Method not allowed' });
  } catch (err) {
    console.error('dashboard error:', err);
    return sendJson(res, 500, { error: 'Server error' });
  }
};
EOF

cat <<'EOF' > public/index.html
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex,nofollow">
<meta name="theme-color" content="#0F5B4F">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Home Ledger">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<link rel="manifest" href="manifest.webmanifest">
<link rel="icon" type="image/png" sizes="192x192" href="icon-192.png">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
<title>Home Ledger</title>
<link rel="stylesheet" href="app.css">
</head>
<body>
<div class="wrap">

  <section id="loginView" class="login" hidden>
    <h1>Home Ledger</h1>
    <p class="muted">Enter the family PIN to continue.</p>
    <form id="loginForm" class="panel" autocomplete="off">
      <label for="pin">Family PIN
        <input id="pin" type="password" inputmode="numeric" autocomplete="off" maxlength="200" required>
      </label>
      <button class="primary" id="loginBtn" type="submit">Open ledger</button>
      <p class="status" id="loginStatus" role="status"></p>
    </form>
    <p class="center-link"><a class="textbtn" href="dashboard.html">Admin dashboard</a></p>
  </section>

  <section id="appView" hidden>
    <header class="top">
      <div class="brand">
        <h1>Home Ledger</h1>
        <p>Everything the family spends, across bank accounts &amp; cash.</p>
      </div>
      <div class="monthnav" role="group" aria-label="Choose month">
        <button class="iconbtn" id="prev" type="button" aria-label="Previous month">&#8249;</button>
        <div class="label" id="monthLabel" aria-live="polite"></div>
        <button class="iconbtn" id="next" type="button" aria-label="Next month">&#8250;</button>
        <a class="textbtn" href="dashboard.html">Admin</a>
        <button class="textbtn" id="logout" type="button">Lock</button>
      </div>
    </header>

    <p class="conn" id="conn" role="status" hidden></p>

    <section class="total" aria-label="Month total">
      <div><div class="k">Spent in <span id="kMonth"></span></div><div class="big" id="tTotal">₹0</div></div>
      <div><div class="k">Fixed monthly</div><div class="sub" id="tFixed">₹0</div></div>
      <div><div class="k">Added by family</div><div class="sub" id="tExtra">₹0</div></div>
    </section>

    <div class="cols">
      <div>
        <section class="panel">
          <h2>Add an expense</h2>
          <form id="addForm" autocomplete="off">
            <label for="edate">Date
              <input id="edate" type="date" required>
            </label>
            <label for="amount">Amount
              <div class="prefix"><span>₹</span><input class="amt" id="amount" inputmode="decimal" placeholder="0" required></div>
            </label>
            <label for="etype">Type of expense
              <select id="etype" required>
                <option value="">Choose expense type</option>
                <option>Groceries</option>
                <option>Medicines</option>
                <option>Electricity bill</option>
                <option>Water bill</option>
                <option>Gas cylinder</option>
                <option>School fees</option>
                <option>Eating out</option>
                <option>Travel</option>
                <option>Shopping</option>
                <option>Mobile recharge</option>
                <option>Repairs</option>
                <option>Gifts</option>
                <option>House help</option>
                <option value="__other__">Other (specify)</option>
              </select>
            </label>
            <label for="etypeCustom" id="etypeCustomWrap" hidden>Specify expense type
              <input id="etypeCustom" maxlength="60" placeholder="Enter expense type">
            </label>
            <label for="bank">Debited from
              <select id="bank" required>
                <option value="">Choose bank or Cash</option>
                <option>ICICI Bank</option>
                <option>SBI Bank</option>
                <option>Indian Bank</option>
                <option>Indian Overseas Bank</option>
                <option>Cash</option>
              </select>
            </label>
            <label for="who">Your name
              <select id="who" required>
                <option value="">Choose your name</option>
                <option>Kedharam</option>
                <option>Usha</option>
                <option>Raji</option>
                <option>Shankra</option>
              </select>
            </label>
            <button class="primary" id="save" type="submit">Add to ledger</button>
            <p class="status" id="status" role="status"></p>
          </form>
        </section>

        <section class="panel">
          <h2>By bank &amp; cash</h2>
          <div class="banks" id="banks"></div>
        </section>
      </div>

      <div>
        <section class="panel">
          <div class="sectionhead"><h2>Added this month</h2><span class="muted num" id="extraCount"></span></div>
          <ul class="list" id="extras"></ul>
          <div class="empty" id="extrasEmpty" hidden></div>
        </section>

        <section class="panel">
          <div class="sectionhead"><h2>Fixed every month</h2><span class="muted num" id="fixedSum"></span></div>
          <ul class="list" id="fixed"></ul>
          <p class="note">These are counted in every month automatically. Nobody needs to add them.</p>
        </section>
      </div>
    </div>
  </section>

</div>
<script src="app.js"></script>
</body>
</html>
EOF

cat <<'EOF' > public/dashboard.html
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex,nofollow">
<meta name="theme-color" content="#0F5B4F">
<link rel="icon" type="image/png" sizes="192x192" href="icon-192.png">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
<title>Admin Dashboard — Home Ledger</title>
<link rel="stylesheet" href="app.css">
</head>
<body>
<div class="wrap">

  <section id="adminLoginView" class="login" hidden>
    <h1>Admin Dashboard</h1>
    <p class="muted">Restricted to admin (<strong>shankranarayanan@gmail.com</strong>).</p>
    <form id="adminLoginForm" class="panel" autocomplete="off">
      <label for="adminEmail">Admin email
        <input id="adminEmail" type="email" autocomplete="email" placeholder="shankranarayanan@gmail.com" required>
      </label>
      <label for="adminPassword">Admin password
        <input id="adminPassword" type="password" autocomplete="current-password" required>
      </label>
      <button class="primary" id="adminLoginBtn" type="submit">Open dashboard</button>
      <p class="status" id="adminLoginStatus" role="status"></p>
    </form>
    <p class="center-link"><a class="textbtn" href="index.html">&#8592; Back to Home Ledger</a></p>
  </section>

  <section id="dashView" hidden>
    <header class="top">
      <div class="brand">
        <h1>Spending Dashboard</h1>
        <p>Signed in as <span id="adminBadge"></span></p>
      </div>
      <div class="monthnav">
        <select id="periodFilter" class="compact-select" aria-label="Filter period">
          <option value="all">All months combined</option>
        </select>
        <a class="textbtn" href="index.html">Ledger</a>
        <button class="textbtn" id="adminLogout" type="button">Sign out</button>
      </div>
    </header>

    <p class="conn" id="dashErr" role="status" hidden></p>

    <section class="total dash-kpis" aria-label="Summary">
      <div>
        <div class="k">Latest month total</div>
        <div class="big" id="kpiLatest">₹0</div>
        <div class="kpi-sub" id="kpiMom"></div>
      </div>
      <div>
        <div class="k">Monthly avg (variable)</div>
        <div class="sub" id="kpiAvgVar">₹0</div>
      </div>
      <div>
        <div class="k">Top spend category</div>
        <div class="sub" id="kpiTopCat">—</div>
      </div>
    </section>

    <section class="panel dash-block">
      <div class="sectionhead">
        <h2>What can be done to reduce spending</h2>
        <span class="muted">Live insights from your entries</span>
      </div>
      <div class="insights" id="insightsList"></div>
    </section>

    <section class="panel dash-block">
      <div class="sectionhead">
        <h2>Month-on-month expenses</h2>
        <span class="muted">Fixed + family added</span>
      </div>
      <div id="momBars" class="mom-bars"></div>
      <div class="table-wrap">
        <table class="dash-table">
          <thead>
            <tr>
              <th>Month</th>
              <th class="num">Fixed</th>
              <th class="num">Added</th>
              <th class="num">Total</th>
              <th class="num">MoM Change</th>
            </tr>
          </thead>
          <tbody id="momTableBody"></tbody>
        </table>
      </div>
    </section>

    <div class="cols dash-cols">
      <section class="panel">
        <div class="sectionhead">
          <h2>Where money goes (by category)</h2>
          <span class="muted num" id="catScopeLabel"></span>
        </div>
        <div class="banks" id="catBreakdown"></div>
      </section>

      <div>
        <section class="panel">
          <h2>By bank &amp; cash</h2>
          <div class="banks" id="dashBanks"></div>
        </section>

        <section class="panel">
          <h2>By family member (added)</h2>
          <div class="banks" id="memberBreakdown"></div>
        </section>
      </div>
    </div>

    <section class="panel dash-block">
      <div class="sectionhead">
        <h2>Manage fixed monthly bills</h2>
        <span class="muted">Changes apply automatically to every month</span>
      </div>
      <div id="recurringEditor" class="rec-editor"></div>
      <p class="status" id="recStatus" role="status"></p>
    </section>
  </section>

</div>
<script src="dashboard.js"></script>
</body>
</html>
EOF

cat <<'EOF' > public/app.css
:root{
  --bg:#EEF2F0; --surface:#FFFFFF; --ink:#16231F; --muted:#56665F; --line:#D3DDD8; --soft:#E3EBE7;
  --accent:#0F5B4F; --accent-ink:#FFFFFF; --warn:#B42318; --good:#0E7442;
  --b-icici:#C2410C; --b-sbi:#1D4ED8; --b-indian:#0E7490; --b-iob:#7E3AF2; --b-cash:#A16207;
  --display:ui-sans-serif,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
  --body:ui-sans-serif,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
  --mono:ui-monospace,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace;
  color-scheme:light;
}
@media (prefers-color-scheme: dark){
  :root{
    --bg:#0E1513; --surface:#161F1C; --ink:#E6EEEA; --muted:#93A59E; --line:#26332F; --soft:#1D2925;
    --accent:#4FC3A8; --accent-ink:#06211B; --warn:#F97066; --good:#4ADE80;
    --b-icici:#FB923C; --b-sbi:#7AA2FF; --b-indian:#4CC3DE; --b-iob:#B69CFF; --b-cash:#FACC15;
    color-scheme:dark;
  }
}
*{box-sizing:border-box}
[hidden]{display:none!important}
html,body{margin:0}
body{
  background:var(--bg); color:var(--ink); font-family:var(--body); font-size:15px; line-height:1.5;
  padding-top:max(24px, env(safe-area-inset-top, 0px));
  padding-bottom:max(56px, env(safe-area-inset-bottom, 0px));
  padding-left:max(16px, env(safe-area-inset-left, 0px));
  padding-right:max(16px, env(safe-area-inset-right, 0px));
}
.wrap{max-width:1040px;margin:0 auto}
h1,h2,h3{font-family:var(--display);margin:0;letter-spacing:-0.01em;text-wrap:balance}
.num{font-family:var(--mono);font-variant-numeric:tabular-nums;white-space:nowrap}
.muted{color:var(--muted)}

.login{max-width:360px;margin:10vh auto 0}
.login h1{font-size:30px;font-weight:700}
.login p.muted{margin:4px 0 18px}
.center-link{text-align:center;margin-top:14px}

header.top{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:16px 24px;margin-bottom:20px}
.brand h1{font-size:30px;font-weight:700}
.brand p{margin:2px 0 0;color:var(--muted);font-size:13px}
.monthnav{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.monthnav .label{font-family:var(--display);font-weight:600;font-size:18px;min-width:9.5ch;text-align:center}
.iconbtn{width:36px;height:36px;border:1px solid var(--line);background:var(--surface);color:var(--ink);border-radius:8px;font-size:18px;line-height:1;cursor:pointer}
.iconbtn:disabled{opacity:.35;cursor:default}
.textbtn{font:inherit;font-size:13px;border:0;background:none;color:var(--muted);cursor:pointer;margin-left:8px;text-decoration:underline;text-underline-offset:2px}
button:focus-visible,input:focus-visible,select:focus-visible,a:focus-visible{outline:2px solid var(--accent);outline-offset:2px}

.conn{margin:0 0 14px;padding:8px 12px;border-radius:8px;background:var(--soft);color:var(--warn);font-size:13px}

.total{background:var(--accent);color:var(--accent-ink);border-radius:14px;padding:20px 22px;display:grid;gap:14px;grid-template-columns:1.4fr 1fr 1fr;align-items:end;margin-bottom:20px}
.total .k{font-size:12px;letter-spacing:.08em;text-transform:uppercase;opacity:.8}
.total .big{font-family:var(--mono);font-variant-numeric:tabular-nums;font-size:34px;font-weight:500;line-height:1.15}
.total .sub{font-family:var(--mono);font-variant-numeric:tabular-nums;font-size:19px;font-weight:500}
.kpi-sub{font-size:12.5px;opacity:.9;margin-top:4px}

.cols{display:grid;grid-template-columns:minmax(0,340px) minmax(0,1fr);gap:20px;align-items:start}
.dash-cols{grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);margin-top:20px}
.panel{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:18px}
.panel+.panel{margin-top:20px}
.dash-block{margin-bottom:20px}
.panel h2{font-size:18px;font-weight:600;margin-bottom:12px}

form{display:grid;gap:12px}
label{display:grid;gap:4px;font-size:12px;font-weight:500;letter-spacing:.04em;text-transform:uppercase;color:var(--muted)}
input,select{font:inherit;font-size:15px;letter-spacing:0;text-transform:none;color:var(--ink);background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:10px 12px;width:100%;min-width:0}
select.compact-select{width:auto;padding:7px 10px;font-size:13.5px;background:var(--surface)}
input.amt{font-family:var(--mono);font-variant-numeric:tabular-nums}
.prefix{display:flex;align-items:center;gap:8px;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding-left:12px}
.prefix span{font-family:var(--mono);color:var(--muted);font-size:15px;text-transform:none;letter-spacing:0}
.prefix input{border:0;background:transparent;padding-left:0}
.prefix:focus-within{outline:2px solid var(--accent);outline-offset:2px}
.prefix input:focus-visible{outline:none}
.primary{font:inherit;font-weight:600;border:0;border-radius:8px;padding:11px 14px;background:var(--accent);color:var(--accent-ink);cursor:pointer}
.primary:disabled{opacity:.5;cursor:default}
.secondary{font:inherit;font-size:13.5px;font-weight:600;border:1px solid var(--line);border-radius:8px;padding:8px 12px;background:var(--bg);color:var(--ink);cursor:pointer}
.status{min-height:1.4em;font-size:13px;color:var(--muted);margin:0}
.status.err{color:var(--warn)}

.banks{display:grid;gap:14px}
.bank .row{display:flex;justify-content:space-between;gap:12px;align-items:baseline;font-size:14px}
.bank .row .name{display:flex;align-items:center;gap:8px;min-width:0}
.dot{width:10px;height:10px;border-radius:50%;flex:none;background:var(--c,var(--accent))}
.bar{height:6px;border-radius:3px;background:var(--soft);margin-top:6px;overflow:hidden}
.bar i{display:block;height:100%;background:var(--c,var(--accent));border-radius:3px;width:0}
.c-icici{--c:var(--b-icici)}.c-sbi{--c:var(--b-sbi)}.c-indian{--c:var(--b-indian)}.c-iob{--c:var(--b-iob)}.c-cash{--c:var(--b-cash)}

.list{list-style:none;margin:0;padding:0}
.item{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 14px;padding:11px 0;border-top:1px solid var(--line);align-items:center}
.item:first-child{border-top:0}
.item .t{font-weight:500;overflow-wrap:anywhere}
.item .m{grid-column:1;display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;font-size:12.5px;color:var(--muted)}
.item .a{grid-row:1;grid-column:2;text-align:right;font-size:15px}
.item .x{grid-column:2;grid-row:2;justify-self:end}
.chip{display:inline-flex;align-items:center;gap:6px;color:var(--ink)}
.rm{font:inherit;font-size:12px;border:0;background:none;color:var(--muted);cursor:pointer;padding:2px 0;text-decoration:underline;text-underline-offset:2px}
.rm.sure{color:var(--warn);font-weight:600}
.sectionhead{display:flex;justify-content:space-between;align-items:baseline;gap:12px;margin-bottom:8px;flex-wrap:wrap}
.sectionhead h2{margin:0}
.empty{padding:18px 0 6px;color:var(--muted);font-size:14px}
.note{margin:14px 0 0;font-size:12.5px;color:var(--muted)}

.insights{display:grid;gap:10px}
.insight{border:1px solid var(--line);border-left:4px solid var(--accent);border-radius:8px;padding:12px 14px;background:var(--bg)}
.insight.warn{border-left-color:var(--warn)}
.insight.good{border-left-color:var(--good)}
.insight.tip{border-left-color:var(--b-cash)}
.insight h3{font-size:14.5px;font-weight:600;margin-bottom:3px}
.insight p{margin:0;font-size:13.5px;color:var(--muted)}

.mom-bars{display:grid;gap:10px;margin:10px 0 18px}
.mom-bar-row{display:grid;grid-template-columns:84px 1fr 110px;gap:10px;align-items:center;font-size:13px}
.mom-track{height:14px;background:var(--soft);border-radius:4px;overflow:hidden;display:flex}
.mom-seg-fixed{height:100%;background:var(--muted);opacity:.55}
.mom-seg-var{height:100%;background:var(--accent)}

.table-wrap{overflow-x:auto}
.dash-table{width:100%;border-collapse:collapse;font-size:13.5px}
.dash-table th,.dash-table td{text-align:left;padding:9px 8px;border-top:1px solid var(--line)}
.dash-table thead th{border-top:0;font-size:11.5px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)}
.dash-table th.num,.dash-table td.num{text-align:right}
.delta-up{color:var(--warn);font-weight:600}
.delta-down{color:var(--good);font-weight:600}

.rec-editor{display:grid;gap:10px}
.rec-row{display:grid;grid-template-columns:1.2fr 1fr 1.2fr auto;gap:10px;align-items:center}

@media (max-width:820px){
  .cols,.dash-cols{grid-template-columns:minmax(0,1fr)}
  .total{grid-template-columns:1fr 1fr}
  .total>div:first-child{grid-column:1/-1}
  .total .big{font-size:30px}
  .rec-row{grid-template-columns:1fr 1fr}
  .mom-bar-row{grid-template-columns:70px 1fr 90px}
}
@media (prefers-reduced-motion:no-preference){
  .bar i{transition:width .35s ease}
}
EOF

cat <<'EOF' > public/app.js
(() => {
  'use strict';

  const BANKS = [
    { name: 'ICICI Bank', cls: 'c-icici' },
    { name: 'SBI Bank', cls: 'c-sbi' },
    { name: 'Indian Bank', cls: 'c-indian' },
    { name: 'Indian Overseas Bank', cls: 'c-iob' },
    { name: 'Cash', cls: 'c-cash' }
  ];
  const BANK_CLASS = new Map(BANKS.map((b) => [b.name, b.cls]));

  const $ = (id) => document.getElementById(id);

  function localTodayISO() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function currentMonthStr() {
    return localTodayISO().slice(0, 7);
  }

  function shiftMonth(ym, delta) {
    const [y, m] = ym.split('-').map(Number);
    const dt = new Date(y, m - 1 + delta, 1);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
  }

  function formatMonthLabel(ym) {
    const [y, m] = ym.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
  }

  function formatShortDate(isoDate) {
    const [y, m, d] = isoDate.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  }

  function formatINR(n) {
    return '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');
  }

  let activeMonth = currentMonthStr();
  let pollTimer = null;
  let pendingDeleteId = null;
  let pendingDeleteTimer = null;

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function showView(isLoggedIn) {
    $('loginView').hidden = isLoggedIn;
    $('appView').hidden = !isLoggedIn;
    if (isLoggedIn) startPolling();
    else stopPolling();
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function startPolling() {
    stopPolling();
    pollTimer = setInterval(() => {
      if (!document.hidden && !$('appView').hidden) {
        loadMonth(true);
      }
    }, 20000);
  }

  function renderLedger(data) {
    const fixed = data.recurring || [];
    const extras = data.expenses || [];

    const fixedSum = fixed.reduce((s, r) => s + Number(r.amount), 0);
    const extraSum = extras.reduce((s, e) => s + Number(e.amount), 0);
    const total = fixedSum + extraSum;

    $('monthLabel').textContent = formatMonthLabel(activeMonth);
    $('kMonth').textContent = formatMonthLabel(activeMonth);
    $('tTotal').textContent = formatINR(total);
    $('tFixed').textContent = formatINR(fixedSum);
    $('tExtra').textContent = formatINR(extraSum);
    $('next').disabled = activeMonth >= currentMonthStr();

    const totalsByBank = new Map(BANKS.map((b) => [b.name, 0]));
    for (const r of fixed) {
      totalsByBank.set(r.bank, (totalsByBank.get(r.bank) || 0) + Number(r.amount));
    }
    for (const e of extras) {
      totalsByBank.set(e.bank, (totalsByBank.get(e.bank) || 0) + Number(e.amount));
    }

    const maxBank = Math.max(1, ...Array.from(totalsByBank.values()));
    const banksEl = $('banks');
    banksEl.textContent = '';

    for (const b of BANKS) {
      const amt = totalsByBank.get(b.name) || 0;
      const wrap = document.createElement('div');
      wrap.className = `bank ${b.cls}`;

      const row = document.createElement('div');
      row.className = 'row';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'name';
      const dot = document.createElement('i');
      dot.className = 'dot';
      nameSpan.appendChild(dot);
      nameSpan.appendChild(document.createTextNode(b.name));

      const amtSpan = document.createElement('span');
      amtSpan.className = 'num';
      amtSpan.textContent = formatINR(amt);

      row.appendChild(nameSpan);
      row.appendChild(amtSpan);

      const bar = document.createElement('div');
      bar.className = 'bar';
      const fill = document.createElement('i');
      fill.style.width = `${Math.round((amt / maxBank) * 100)}%`;
      bar.appendChild(fill);

      wrap.appendChild(row);
      wrap.appendChild(bar);
      banksEl.appendChild(wrap);
    }

    $('extraCount').textContent = `${extras.length} ${extras.length === 1 ? 'entry' : 'entries'}`;
    const extrasEl = $('extras');
    const emptyEl = $('extrasEmpty');
    extrasEl.textContent = '';

    if (extras.length === 0) {
      emptyEl.hidden = false;
      emptyEl.textContent = `No extra expenses added in ${formatMonthLabel(activeMonth)} yet.`;
    } else {
      emptyEl.hidden = true;
      for (const e of extras) {
        const li = document.createElement('li');
        li.className = 'item';

        const title = document.createElement('div');
        title.className = 't';
        title.textContent = e.expense_type;

        const meta = document.createElement('div');
        meta.className = 'm';

        const dateSpan = document.createElement('span');
        dateSpan.textContent = formatShortDate(e.expense_date);
        meta.appendChild(dateSpan);

        const chip = document.createElement('span');
        chip.className = `chip ${BANK_CLASS.get(e.bank) || ''}`;
        const dot = document.createElement('i');
        dot.className = 'dot';
        chip.appendChild(dot);
        chip.appendChild(document.createTextNode(e.bank));
        meta.appendChild(chip);

        const whoSpan = document.createElement('span');
        whoSpan.textContent = `by ${e.added_by}`;
        meta.appendChild(whoSpan);

        const amt = document.createElement('div');
        amt.className = 'a num';
        amt.textContent = formatINR(e.amount);

        const actions = document.createElement('div');
        actions.className = 'x';
        const rmBtn = document.createElement('button');
        rmBtn.type = 'button';
        rmBtn.className = pendingDeleteId === e.id ? 'rm sure' : 'rm';
        rmBtn.textContent = pendingDeleteId === e.id ? 'Tap again to remove' : 'Remove';
        rmBtn.addEventListener('click', () => handleRemove(e.id));
        actions.appendChild(rmBtn);

        li.appendChild(title);
        li.appendChild(meta);
        li.appendChild(amt);
        li.appendChild(actions);
        extrasEl.appendChild(li);
      }
    }

    $('fixedSum').textContent = formatINR(fixedSum);
    const fixedEl = $('fixed');
    fixedEl.textContent = '';
    for (const r of fixed) {
      const li = document.createElement('li');
      li.className = 'item';

      const title = document.createElement('div');
      title.className = 't';
      title.textContent = r.expense_type;

      const meta = document.createElement('div');
      meta.className = 'm';
      const chip = document.createElement('span');
      chip.className = `chip ${BANK_CLASS.get(r.bank) || ''}`;
      const dot = document.createElement('i');
      dot.className = 'dot';
      chip.appendChild(dot);
      chip.appendChild(document.createTextNode(r.bank));
      meta.appendChild(chip);

      const amt = document.createElement('div');
      amt.className = 'a num';
      amt.textContent = formatINR(r.amount);

      li.appendChild(title);
      li.appendChild(meta);
      li.appendChild(amt);
      fixedEl.appendChild(li);
    }
  }

  async function loadMonth(silent = false) {
    try {
      const data = await api(`/api/ledger?month=${encodeURIComponent(activeMonth)}`);
      $('conn').hidden = true;
      renderLedger(data);
    } catch (err) {
      if (err.status === 401) {
        showView(false);
        return;
      }
      if (!silent) {
        $('conn').hidden = false;
        $('conn').textContent = err.message || 'Could not reach server.';
      }
    }
  }

  async function handleRemove(id) {
    if (pendingDeleteId !== id) {
      pendingDeleteId = id;
      clearTimeout(pendingDeleteTimer);
      pendingDeleteTimer = setTimeout(() => {
        pendingDeleteId = null;
        loadMonth(true);
      }, 4000);
      loadMonth(true);
      return;
    }

    pendingDeleteId = null;
    clearTimeout(pendingDeleteTimer);
    try {
      await api(`/api/ledger?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      await loadMonth();
    } catch (err) {
      $('conn').hidden = false;
      $('conn').textContent = err.message;
    }
  }

  function initForm() {
    $('edate').value = localTodayISO();

    const savedWho = localStorage.getItem('hl_who');
    if (savedWho && Array.from($('who').options).some((o) => o.value === savedWho)) {
      $('who').value = savedWho;
    }

    $('who').addEventListener('change', () => {
      if ($('who').value) localStorage.setItem('hl_who', $('who').value);
    });

    $('etype').addEventListener('change', () => {
      const isOther = $('etype').value === '__other__';
      $('etypeCustomWrap').hidden = !isOther;
      $('etypeCustom').required = isOther;
      if (isOther) $('etypeCustom').focus();
      else $('etypeCustom').value = '';
    });

    $('addForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const status = $('status');
      status.className = 'status';
      status.textContent = '';

      const expenseDate = $('edate').value;
      const amount = Number($('amount').value);
      const etypeVal = $('etype').value;
      const expenseType = etypeVal === '__other__' ? $('etypeCustom').value.trim() : etypeVal;
      const bank = $('bank').value;
      const who = $('who').value;

      if (!expenseDate || !Number.isFinite(amount) || amount <= 0 || !expenseType || !bank || !who) {
        status.className = 'status err';
        status.textContent = 'Please complete all fields with a valid amount.';
        return;
      }

      $('save').disabled = true;
      try {
        await api('/api/ledger', {
          method: 'POST',
          body: JSON.stringify({
            expense_date: expenseDate,
            amount,
            expense_type: expenseType,
            bank,
            added_by: who
          })
        });

        localStorage.setItem('hl_who', who);
        $('amount').value = '';
        $('etype').value = '';
        $('etypeCustom').value = '';
        $('etypeCustomWrap').hidden = true;
        $('etypeCustom').required = false;
        $('bank').value = '';
        $('edate').value = localTodayISO();

        activeMonth = expenseDate.slice(0, 7);
        status.textContent = 'Added to ledger.';
        await loadMonth();
      } catch (err) {
        if (err.status === 401) {
          showView(false);
          return;
        }
        status.className = 'status err';
        status.textContent = err.message;
      } finally {
        $('save').disabled = false;
      }
    });
  }

  function initNavAndAuth() {
    $('prev').addEventListener('click', () => {
      activeMonth = shiftMonth(activeMonth, -1);
      loadMonth();
    });

    $('next').addEventListener('click', () => {
      if (activeMonth < currentMonthStr()) {
        activeMonth = shiftMonth(activeMonth, 1);
        loadMonth();
      }
    });

    $('logout').addEventListener('click', async () => {
      await api('/api/auth?scope=family', { method: 'DELETE' }).catch(() => {});
      $('pin').value = '';
      showView(false);
    });

    $('loginForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const status = $('loginStatus');
      status.className = 'status';
      status.textContent = '';
      $('loginBtn').disabled = true;

      try {
        await api('/api/auth', {
          method: 'POST',
          body: JSON.stringify({ mode: 'family', pin: $('pin').value })
        });
        $('pin').value = '';
        showView(true);
        await loadMonth();
      } catch (err) {
        status.className = 'status err';
        status.textContent = err.message;
      } finally {
        $('loginBtn').disabled = false;
      }
    });
  }

  async function boot() {
    initForm();
    initNavAndAuth();

    try {
      const session = await api('/api/auth');
      if (session.familyAuthenticated) {
        showView(true);
        await loadMonth();
      } else {
        showView(false);
      }
    } catch {
      showView(false);
    }
  }

  boot();
})();
EOF

cat <<'EOF' > public/dashboard.js
(() => {
  'use strict';

  const BANKS = ['ICICI Bank', 'SBI Bank', 'Indian Bank', 'Indian Overseas Bank', 'Cash'];
  const BANK_CLASS = new Map([
    ['ICICI Bank', 'c-icici'],
    ['SBI Bank', 'c-sbi'],
    ['Indian Bank', 'c-indian'],
    ['Indian Overseas Bank', 'c-iob'],
    ['Cash', 'c-cash']
  ]);

  const $ = (id) => document.getElementById(id);

  function formatINR(n) {
    return '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');
  }

  function formatMonthLabel(ym) {
    const [y, m] = ym.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function showDash(isAdmin) {
    $('adminLoginView').hidden = isAdmin;
    $('dashView').hidden = !isAdmin;
  }

  function renderProgressList(containerEl, items, getLabel, getValue, getMeta, getClass) {
    containerEl.textContent = '';
    if (items.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'No expenses recorded yet for this period.';
      containerEl.appendChild(empty);
      return;
    }

    const maxVal = Math.max(1, ...items.map(getValue));
    const totalVal = items.reduce((s, x) => s + getValue(x), 0);

    for (const item of items) {
      const val = getValue(item);
      const pctOfMax = Math.round((val / maxVal) * 100);
      const share = totalVal > 0 ? Math.round((val / totalVal) * 100) : 0;

      const wrap = document.createElement('div');
      wrap.className = `bank ${getClass ? getClass(item) : ''}`;

      const row = document.createElement('div');
      row.className = 'row';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'name';
      const dot = document.createElement('i');
      dot.className = 'dot';
      nameSpan.appendChild(dot);
      nameSpan.appendChild(document.createTextNode(`${getLabel(item)}${getMeta ? getMeta(item) : ''}`));

      const amtSpan = document.createElement('span');
      amtSpan.className = 'num';
      amtSpan.textContent = `${formatINR(val)} (${share}%)`;

      row.appendChild(nameSpan);
      row.appendChild(amtSpan);

      const bar = document.createElement('div');
      bar.className = 'bar';
      const fill = document.createElement('i');
      fill.style.width = `${pctOfMax}%`;
      bar.appendChild(fill);

      wrap.appendChild(row);
      wrap.appendChild(bar);
      containerEl.appendChild(wrap);
    }
  }

  function renderDashboard(data) {
    $('adminBadge').textContent = data.adminEmail || 'shankranarayanan@gmail.com';

    const filter = $('periodFilter');
    const prevSel = data.selectedMonth || 'all';
    filter.textContent = '';
    const allOpt = document.createElement('option');
    allOpt.value = 'all';
    allOpt.textContent = 'All months combined';
    filter.appendChild(allOpt);
    for (const ym of data.availableMonths || []) {
      const opt = document.createElement('option');
      opt.value = ym;
      opt.textContent = formatMonthLabel(ym);
      filter.appendChild(opt);
    }
    filter.value = prevSel;

    const months = data.months || [];
    if (months.length > 0) {
      const latest = months[months.length - 1];
      $('kpiLatest').textContent = `${formatINR(latest.total)} (${formatMonthLabel(latest.month)})`;
      if (latest.momPct !== null) {
        const sign = latest.momDiff >= 0 ? '+' : '';
        $('kpiMom').textContent = `${sign}${latest.momPct.toFixed(1)}% (${sign}${formatINR(latest.momDiff)}) vs prior month`;
      } else {
        $('kpiMom').textContent = 'First active month';
      }
      const avgVar = months.reduce((s, m) => s + m.variableTotal, 0) / months.length;
      $('kpiAvgVar').textContent = formatINR(avgVar);
    } else {
      $('kpiLatest').textContent = formatINR(data.fixedTotal);
      $('kpiMom').textContent = 'No family expenses logged yet';
      $('kpiAvgVar').textContent = '₹0';
    }

    const topVar = (data.categoryRows || []).find((c) => !c.isFixed);
    $('kpiTopCat').textContent = topVar ? `${topVar.name} (${formatINR(topVar.total)})` : '—';

    const insightsEl = $('insightsList');
    insightsEl.textContent = '';
    for (const ins of data.insights || []) {
      const card = document.createElement('div');
      card.className = `insight ${ins.level || 'info'}`;
      const h = document.createElement('h3');
      h.textContent = ins.title;
      const p = document.createElement('p');
      p.textContent = ins.detail;
      card.appendChild(h);
      card.appendChild(p);
      insightsEl.appendChild(card);
    }

    const momBars = $('momBars');
    const momBody = $('momTableBody');
    momBars.textContent = '';
    momBody.textContent = '';

    if (months.length === 0) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = 'No variable expenses recorded yet. Fixed monthly total is ' + formatINR(data.fixedTotal) + '.';
      momBars.appendChild(p);
    } else {
      const maxMonthTotal = Math.max(1, ...months.map((m) => m.total));
      for (const m of months) {
        const row = document.createElement('div');
        row.className = 'mom-bar-row';

        const lbl = document.createElement('span');
        lbl.textContent = formatMonthLabel(m.month);

        const track = document.createElement('div');
        track.className = 'mom-track';
        const fixedBar = document.createElement('div');
        fixedBar.className = 'mom-seg-fixed';
        fixedBar.style.width = `${Math.round((m.fixedTotal / maxMonthTotal) * 100)}%`;
        const varBar = document.createElement('div');
        varBar.className = 'mom-seg-var';
        varBar.style.width = `${Math.round((m.variableTotal / maxMonthTotal) * 100)}%`;
        track.appendChild(fixedBar);
        track.appendChild(varBar);

        const amt = document.createElement('span');
        amt.className = 'num';
        amt.textContent = formatINR(m.total);

        row.appendChild(lbl);
        row.appendChild(track);
        row.appendChild(amt);
        momBars.appendChild(row);
      }

      for (const m of [...months].reverse()) {
        const tr = document.createElement('tr');
        const tdMonth = document.createElement('td');
        tdMonth.textContent = formatMonthLabel(m.month);

        const tdFixed = document.createElement('td');
        tdFixed.className = 'num';
        tdFixed.textContent = formatINR(m.fixedTotal);

        const tdVar = document.createElement('td');
        tdVar.className = 'num';
        tdVar.textContent = `${formatINR(m.variableTotal)} (${m.entryCount})`;

        const tdTot = document.createElement('td');
        tdTot.className = 'num';
        tdTot.textContent = formatINR(m.total);

        const tdMom = document.createElement('td');
        tdMom.className = 'num';
        if (m.momDiff === null) {
          tdMom.textContent = '—';
        } else {
          const sign = m.momDiff >= 0 ? '+' : '';
          tdMom.textContent = `${sign}${formatINR(m.momDiff)} (${sign}${m.momPct.toFixed(1)}%)`;
          tdMom.classList.add(m.momDiff > 0 ? 'delta-up' : 'delta-down');
        }

        tr.appendChild(tdMonth);
        tr.appendChild(tdFixed);
        tr.appendChild(tdVar);
        tr.appendChild(tdTot);
        tr.appendChild(tdMom);
        momBody.appendChild(tr);
      }
    }

    $('catScopeLabel').textContent = prevSel === 'all' ? 'All months' : formatMonthLabel(prevSel);
    renderProgressList(
      $('catBreakdown'),
      data.categoryRows || [],
      (c) => c.name,
      (c) => c.total,
      (c) => (c.isFixed ? '' : ` · ${c.count}x`),
      null
    );

    renderProgressList(
      $('dashBanks'),
      data.bankRows || [],
      (b) => b.bank,
      (b) => b.total,
      null,
      (b) => BANK_CLASS.get(b.bank) || ''
    );

    renderProgressList(
      $('memberBreakdown'),
      data.memberRows || [],
      (m) => m.name,
      (m) => m.total,
      (m) => ` · ${m.count} entries`,
      null
    );

    const recEl = $('recurringEditor');
    recEl.textContent = '';
    for (const r of data.recurring || []) {
      const row = document.createElement('div');
      row.className = 'rec-row';

      const name = document.createElement('strong');
      name.textContent = r.expense_type;

      const amtInput = document.createElement('input');
      amtInput.type = 'number';
      amtInput.min = '0';
      amtInput.step = '1';
      amtInput.className = 'amt';
      amtInput.value = Number(r.amount);
      amtInput.setAttribute('aria-label', `${r.expense_type} amount`);

      const bankSelect = document.createElement('select');
      bankSelect.setAttribute('aria-label', `${r.expense_type} bank`);
      for (const b of BANKS) {
        const opt = document.createElement('option');
        opt.value = b;
        opt.textContent = b;
        bankSelect.appendChild(opt);
      }
      bankSelect.value = r.bank;

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'secondary';
      saveBtn.textContent = 'Save';
      saveBtn.addEventListener('click', async () => {
        const recStatus = $('recStatus');
        recStatus.className = 'status';
        recStatus.textContent = '';
        saveBtn.disabled = true;
        try {
          await api('/api/dashboard', {
            method: 'POST',
            body: JSON.stringify({
              id: r.id,
              amount: Number(amtInput.value),
              bank: bankSelect.value
            })
          });
          recStatus.textContent = `Updated ${r.expense_type}.`;
          await loadDashboard();
        } catch (err) {
          recStatus.className = 'status err';
          recStatus.textContent = err.message;
        } finally {
          saveBtn.disabled = false;
        }
      });

      row.appendChild(name);
      row.appendChild(amtInput);
      row.appendChild(bankSelect);
      row.appendChild(saveBtn);
      recEl.appendChild(row);
    }
  }

  async function loadDashboard() {
    const month = $('periodFilter').value || 'all';
    try {
      const data = await api(`/api/dashboard?month=${encodeURIComponent(month)}`);
      $('dashErr').hidden = true;
      renderDashboard(data);
    } catch (err) {
      if (err.status === 401) {
        showDash(false);
        return;
      }
      $('dashErr').hidden = false;
      $('dashErr').textContent = err.message;
    }
  }

  function initEvents() {
    $('periodFilter').addEventListener('change', loadDashboard);

    $('adminLogout').addEventListener('click', async () => {
      await api('/api/auth?scope=admin', { method: 'DELETE' }).catch(() => {});
      showDash(false);
    });

    $('adminLoginForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const status = $('adminLoginStatus');
      status.className = 'status';
      status.textContent = '';
      $('adminLoginBtn').disabled = true;

      try {
        await api('/api/auth', {
          method: 'POST',
          body: JSON.stringify({
            mode: 'admin',
            email: $('adminEmail').value,
            password: $('adminPassword').value
          })
        });
        $('adminPassword').value = '';
        showDash(true);
        await loadDashboard();
      } catch (err) {
        status.className = 'status err';
        status.textContent = err.message;
      } finally {
        $('adminLoginBtn').disabled = false;
      }
    });
  }

  async function boot() {
    initEvents();
    try {
      const session = await api('/api/auth');
      if (session.adminAuthenticated) {
        showDash(true);
        await loadDashboard();
      } else {
        showDash(false);
      }
    } catch {
      showDash(false);
    }
  }

  boot();
})();
EOF

OUT_ZIP="../home-ledger-vercel-v2.zip"
rm -f "$OUT_ZIP"

if command -v zip >/dev/null 2>&1; then
  zip -r "$OUT_ZIP" . -x "node_modules/*" ".vercel/*" ".git/*"
elif command -v python3 >/dev/null 2>&1; then
  python3 -c '
import os, zipfile
with zipfile.ZipFile("../home-ledger-vercel-v2.zip", "w", zipfile.ZIP_DEFLATED) as z:
  for root, dirs, files in os.walk("."):
    dirs[:] = [d for d in dirs if d not in ("node_modules", ".vercel", ".git")]
    for f in files:
      p = os.path.join(root, f)
      z.write(p, os.path.relpath(p, "."))
'
else
  echo "Files written! Zip the folder manually (zip/python3 not found)."
  exit 0
fi

echo "Created $OUT_ZIP successfully."

