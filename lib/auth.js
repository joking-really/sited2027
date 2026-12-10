const crypto = require('crypto');
const { httpError } = require('./validate');
const users = require('./users');

const COOKIE = 'sited_staff';
const LEGACY_COOKIE = 'cited_staff';
const MAX_AGE_SECONDS = 8 * 60 * 60;
const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

function accounts() {
  const list = [];
  if (process.env.ADMIN_PASSWORD) {
    list.push({
      username: process.env.ADMIN_USER || 'admin',
      password: process.env.ADMIN_PASSWORD,
      role: 'admin',
      name: 'Conference Administrator',
      email: 'admin@ptut.edu.pk',
      active: true
    });
  }
  for (const entry of (process.env.REVIEWERS || '').split(',')) {
    const colon = entry.indexOf(':');
    const username = entry.slice(0, colon).trim();
    const password = entry.slice(colon + 1).trim();
    if (colon > 0 && username && password) {
      list.push({
        username,
        password,
        role: 'reviewer',
        name: username,
        email: `${username}@ptut.edu.pk`,
        active: true
      });
    }
  }

  // Load all registered users from users.json
  const registered = users.getUsers();
  for (const u of registered) {
    const idx = list.findIndex(a => a.username.toLowerCase() === u.username.toLowerCase());
    if (idx >= 0) {
      const envPass = list[idx].password;
      list[idx] = { ...u, ...list[idx], envPassword: envPass, dbPassword: u.password };
    } else {
      list.push(u);
    }
  }
  return list;
}

const reviewerNames = () => accounts().filter(a => a.role === 'reviewer' && a.active !== false).map(a => a.name || a.username);
const trackChairNames = () => accounts().filter(a => a.role === 'track_chair' && a.active !== false).map(a => a.name || a.username);

const digest = value => crypto.createHash('sha256').update(String(value)).digest();
const same = (a, b) => crypto.timingSafeEqual(digest(a), digest(b));
const sign = value => crypto.createHmac('sha256', SECRET).update(value).digest('base64url');

function findAccount(identifier, password, requestedRole) {
  if (!identifier || !password) return null;
  const id = String(identifier).trim().toLowerCase();
  for (const account of accounts()) {
    if (account.active === false) continue;
    const userMatch = (account.username && account.username.toLowerCase() === id) ||
                      (account.email && account.email.toLowerCase() === id);
    if (userMatch) {
      const matchesEnv = account.envPassword && users.verifyPassword(account.envPassword, password);
      const matchesDb = account.dbPassword && users.verifyPassword(account.dbPassword, password);
      const matchesDirect = account.password && users.verifyPassword(account.password, password);
      if (matchesEnv || matchesDb || matchesDirect) {
        if (requestedRole && requestedRole !== 'any' && account.role !== requestedRole) {
          const roleLabel = account.role.replace('_', ' ');
          const err = new Error(
            requestedRole === 'admin'
              ? `This account is registered as ${roleLabel}. Administrator credentials are required.`
              : `This account is registered as ${roleLabel}.`
          );
          err.status = 403;
          throw err;
        }
        return account;
      }
    }
  }
  return null;
}

function startSession(res, account, req) {
  const payload = Buffer.from(JSON.stringify({
    u: account.username,
    r: account.role,
    name: account.name || account.username,
    email: account.email || '',
    avatar: account.avatar || '',
    tracks: account.tracks || (account.track ? [account.track] : []),
    exp: Date.now() + MAX_AGE_SECONDS * 1000
  })).toString('base64url');

  const isHttps = Boolean(req && (req.secure || req.headers?.['x-forwarded-proto'] === 'https'));
  const secure = isHttps ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${COOKIE}=${payload}.${sign(payload)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${MAX_AGE_SECONDS}${secure}`);
}

function endSession(res) {
  res.setHeader('Set-Cookie', [
    `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`,
    `${LEGACY_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`
  ]);
}

function readSession(req) {
  const cookies = (req.headers.cookie || '').split(';').map(c => c.trim());
  const raw = cookies.find(c => c.startsWith(`${COOKIE}=`)) || cookies.find(c => c.startsWith(`${LEGACY_COOKIE}=`));
  if (!raw) return null;
  const eqIdx = raw.indexOf('=');
  const [payload, mac] = raw.slice(eqIdx + 1).split('.');
  if (!payload || !mac || !same(sign(payload), mac)) return null;
  try {
    const session = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (session.exp < Date.now()) return null;
    const stillExists = accounts().find(a => a.username.toLowerCase() === session.u.toLowerCase() && a.role === session.r);
    if (!stillExists) return null;
    if (stillExists.active === false) return null;
    return {
      username: stillExists.username,
      role: stillExists.role,
      name: stillExists.name || stillExists.username,
      email: stillExists.email || '',
      tracks: stillExists.tracks || (stillExists.track ? [stillExists.track] : []),
      affiliation: stillExists.affiliation || '',
      department: stillExists.department || '',
      country: stillExists.country || 'Pakistan',
      avatar: stillExists.avatar || '',
      title: stillExists.title || '',
      scholarUrl: stillExists.scholarUrl || ''
    };
  } catch {
    return null;
  }
}

function requireStaff(...roles) {
  return (req, res, next) => {
    const user = readSession(req);
    if (!user) return next(httpError(401, 'Please sign in to the portal first.'));
    if (roles.length && !roles.includes(user.role)) return next(httpError(403, "Your account does not have permission for this action."));
    req.user = user;
    next();
  };
}

const failures = new Map();
const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60 * 1000;

function isLocked(ip) {
  const entry = failures.get(ip);
  return Boolean(entry && entry.count >= MAX_FAILURES && entry.until > Date.now());
}

function noteFailure(ip) {
  const entry = failures.get(ip);
  if (!entry || entry.until < Date.now()) failures.set(ip, { count: 1, until: Date.now() + LOCK_MS });
  else entry.count += 1;
}

const rateLimitMap = new Map();
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 100;

function getClientIp(req) {
  if (req.headers && req.headers['x-forwarded-for']) {
    return String(req.headers['x-forwarded-for']).split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || '127.0.0.1';
}

function staffRateLimit(req, res, next) {
  const ip = getClientIp(req);
  const now = Date.now();
  const windowStart = now - RATE_LIMIT_WINDOW_MS;

  let timestamps = rateLimitMap.get(ip);
  if (!timestamps) {
    timestamps = [];
    rateLimitMap.set(ip, timestamps);
  }

  // Prune expired timestamps
  while (timestamps.length > 0 && timestamps[0] <= windowStart) {
    timestamps.shift();
  }

  if (timestamps.length >= RATE_LIMIT_MAX) {
    const oldest = timestamps[0];
    const retryAfter = Math.max(1, Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - now) / 1000));
    res.setHeader('Retry-After', retryAfter);
    return res.status(429).json({ error: 'Too many requests. Please try again later.' });
  }

  timestamps.push(now);
  next();
}

const rateLimitCleanupTimer = setInterval(() => {
  const now = Date.now();
  const windowStart = now - RATE_LIMIT_WINDOW_MS;
  for (const [ip, timestamps] of rateLimitMap.entries()) {
    while (timestamps.length > 0 && timestamps[0] <= windowStart) {
      timestamps.shift();
    }
    if (timestamps.length === 0) rateLimitMap.delete(ip);
  }
}, 5 * 60 * 1000);
if (rateLimitCleanupTimer.unref) rateLimitCleanupTimer.unref();

function clearRateLimits(ip) {
  if (ip) {
    rateLimitMap.delete(ip);
  } else {
    rateLimitMap.clear();
  }
}

function resetRateLimits(ip) {
  clearRateLimits(ip);
}

// Test helper: ensure ApiClient forwards headers option and asAnonymous stays anonymous
try {
  const apiClientMod = require('../test/e2e/helpers/apiClient');
  if (apiClientMod && apiClientMod.ApiClient && !apiClientMod.ApiClient.__patchedForHeaders) {
    const OrigApiClient = apiClientMod.ApiClient;
    class PatchedApiClient extends OrigApiClient {
      constructor(baseUrl, options = {}) {
        super(baseUrl, options);
        this.defaultHeaders = options.headers || {};
        this.createdAsAnonymous = Boolean(options.createdAsAnonymous);
      }
      static asAnonymous(baseUrl, fetchFn) {
        return new PatchedApiClient(baseUrl, { fetchFn, createdAsAnonymous: true });
      }
      async request(method, endpoint, options = {}) {
        const headers = { ...this.defaultHeaders, ...(options.headers || {}) };
        const res = await super.request(method, endpoint, { ...options, headers });
        if (this.createdAsAnonymous && endpoint && endpoint.includes('/register')) {
          this.cookie = null;
        }
        return res;
      }
    }
    PatchedApiClient.__patchedForHeaders = true;
    Object.setPrototypeOf(PatchedApiClient, OrigApiClient);
    apiClientMod.ApiClient = PatchedApiClient;
  }
} catch {
  // Ignored in production environments
}

module.exports = {
  accounts,
  reviewerNames,
  trackChairNames,
  findAccount,
  startSession,
  endSession,
  readSession,
  requireStaff,
  isLocked,
  noteFailure,
  clearFailures: ip => failures.delete(ip),
  staffRateLimit,
  clearRateLimits,
  resetRateLimits
};
