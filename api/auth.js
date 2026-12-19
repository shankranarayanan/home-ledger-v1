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
