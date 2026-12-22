// Changes: Added notifyTrackReportShared email builder and export for Admin-to-Track-Chair report sharing.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dns = require('dns');
const net = require('net');
const nodemailer = require('nodemailer');

if (typeof dns.setDefaultResultOrder === 'function') {
  dns.setDefaultResultOrder('ipv4first');
}
if (typeof net.setDefaultAutoSelectFamilyAttemptTimeout === 'function') {
  net.setDefaultAutoSelectFamilyAttemptTimeout(5000);
}
const C = require('./conference');
const users = require('./users');
const tracks = require('./tracks');
const conferenceSettings = require('./conferenceSettings');
const { safeWriteJsonSync } = require('./fsSafe');
const { isEmail } = require('./validate');

const PROJECT_TEST_DIR = path.resolve(__dirname, '..', 'test') + path.sep;
const GOOGLE_OAUTH_AUTH_URL = 'https://accounts.google.com/o/oauth2/auth';
const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_OAUTH_USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo';
const GOOGLE_OAUTH_SCOPES = 'https://mail.google.com/ https://www.googleapis.com/auth/userinfo.email';
const OAUTH_STATE_TTL_MS = 24 * 60 * 60 * 1000;

// Synthetic accounts created by automated audit/test scripts in shared data/users.json
// must never receive operational emails or pollute admin/track-chair recipient lists.
const TEST_ACCOUNT_PREFIX_RE = /^(?:reg_(?:admin|track_chair|reviewer|author)_|reg_admin_test$|audit_(?:admin|track_chair|reviewer|author|adm_tc|adm_rev)_|auditor_|rev_test_|test_reviewer|unauth_(?:tc|rev)_|reviewer_\d+|adm_(?:chair|rev)_|admin_(?:rev|tc|track_chair|reviewer)_|legit_rev_|public_(?:reviewer|track_chair|author)_|adv_chair_)/i;

const DECISION_LABELS = {
  accept: 'Accepted',
  accepted: 'Accepted — Camera-Ready Submission Invited',
  minor: 'Minor Revision Requested',
  minor_revision: 'Minor Revision Requested',
  major: 'Major Revision Requested',
  major_revision: 'Major Revision Requested',
  reject: 'Not Accepted',
  rejected: 'Not Accepted',
  approve: 'Approved',
  approved: 'Approved',
  decline: 'Not Accepted',
  declined: 'Not Accepted',
  abstract_declined: 'Abstract Not Accepted',
  full_paper_due: 'Abstract Approved — Full Paper Invited',
  revision: 'Revision Requested',
  request_corrections: 'Camera-Ready Corrections Requested',
  request_revision: 'Revision Requested',
  confirm: 'Confirmed for Conference Proceedings',
  confirmed: 'Confirmed for Conference Proceedings'
};

const UPLOAD_TYPE_LABELS = {
  initial_abstract: 'Initial Abstract / Paper Submission',
  abstract: 'Initial Abstract Submission',
  'initial-pdf': 'Initial Paper Submission',
  full_paper: 'Full Paper Manuscript Upload',
  revision: 'Revised Manuscript Upload',
  camera_ready: 'Camera-Ready Package & Fee Proof Upload'
};

let customTransport = null;
let captureHook = null;
let builtInCaptureEnabled = false;
let capturedEmails = [];
let cachedTransport = null;
let cachedTransportKey = '';

function isTruthyEnv(val) {
  return ['true', '1', 'yes', 'on'].includes(String(val || '').trim().toLowerCase());
}

/**
 * Strip CR/LF control characters from header fields to prevent SMTP header injection.
 */
function sanitizeHeader(value) {
  return String(value ?? '').replace(/[\r\n\0]+/g, ' ').trim();
}

/**
 * Escape HTML special characters so untrusted submission/user text cannot inject markup.
 */
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[ch]));
}

function validEmail(value) {
  const email = sanitizeHeader(value).toLowerCase();
  return email && isEmail(email) ? email : '';
}

function normalizeTrackTitle(raw) {
  return String(raw || '')
    .replace(/^track\s*\d+[\.\:\-\)]?\s*/i, '')
    .replace(/^\d+[\.\:\-\)]?\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Match two track identifiers/titles while tolerating stale numeric prefixes
 * (e.g., "2. Artificial Intelligence..." vs "Artificial Intelligence...").
 */
function trackTitlesMatch(trackA, trackB) {
  const rawA = String(trackA || '').trim().toLowerCase();
  const rawB = String(trackB || '').trim().toLowerCase();
  if (!rawA || !rawB) return false;
  if (rawA === rawB) return true;

  const cleanA = normalizeTrackTitle(rawA);
  const cleanB = normalizeTrackTitle(rawB);
  if (!cleanA || !cleanB) return false;
  if (cleanA === cleanB) return true;

  // Guard short labels like "others" against accidental substring matches.
  if (cleanA.length >= 8 && cleanB.length >= 8) {
    return cleanA.includes(cleanB) || cleanB.includes(cleanA);
  }
  return false;
}

function isTestAccount(user) {
  if (!user || !user.username) return false;
  return TEST_ACCOUNT_PREFIX_RE.test(String(user.username).trim());
}

function isActiveUser(user) {
  return Boolean(user && user.active !== false && user.approved !== false);
}

/**
 * Detect automated test runs so npm test / node --test never dispatch real external SMTP emails.
 */
function isTestEnvironment() {
  if (isTruthyEnv(process.env.SMTP_DISABLED) || isTruthyEnv(process.env.SMTP_TEST_MODE)) {
    return true;
  }
  if (String(process.env.NODE_ENV || '').trim().toLowerCase() === 'test') {
    return true;
  }
  if (process.env.NODE_TEST_CONTEXT) {
    return true;
  }
  if (Array.isArray(process.execArgv) && process.execArgv.includes('--test')) {
    return true;
  }
  if (require.main?.filename && path.resolve(require.main.filename).startsWith(PROJECT_TEST_DIR)) {
    return true;
  }
  return false;
}

function getOAuthStorePath() {
  const dataDir = path.resolve(__dirname, '..', process.env.DATA_DIR || 'data');
  return path.join(dataDir, 'smtp_oauth.json');
}

function getSmtpConfigStorePath() {
  const dataDir = path.resolve(__dirname, '..', process.env.DATA_DIR || 'data');
  return path.join(dataDir, 'smtp_config.json');
}

function readOAuthStore() {
  const storePath = getOAuthStorePath();
  try {
    if (!fs.existsSync(storePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (err) {
    console.warn(`[mailer] Could not read ${storePath}: ${err.message}`);
    return {};
  }
}

function writeOAuthStore(data) {
  safeWriteJsonSync(getOAuthStorePath(), data);
}

function readSmtpConfigStore() {
  const storePath = getSmtpConfigStorePath();
  try {
    if (!fs.existsSync(storePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (err) {
    console.warn(`[mailer] Could not read ${storePath}: ${err.message}`);
    return {};
  }
}

function writeSmtpConfigStore(data) {
  safeWriteJsonSync(getSmtpConfigStorePath(), data);
}

/**
 * Persist SMTP / OAuth2 configuration saved from the Admin Panel (overrides process.env defaults when present).
 */
function updateSmtpConfig(payload = {}) {
  const current = readSmtpConfigStore();
  const next = { ...current };

  if (payload.host !== undefined) next.host = sanitizeHeader(payload.host);
  if (payload.port !== undefined && String(payload.port).trim() !== '') {
    const p = Number(payload.port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      const err = new Error('SMTP port must be a valid port number between 1 and 65535.');
      err.status = 400;
      throw err;
    }
    next.port = p;
  }
  if (payload.secure !== undefined) next.secure = Boolean(payload.secure);
  if (payload.user !== undefined) next.user = sanitizeHeader(payload.user);
  if (payload.clearPassword === true) {
    delete next.pass;
  } else if (typeof payload.pass === 'string' && payload.pass !== '') {
    next.pass = payload.pass;
  }
  if (payload.from !== undefined) next.from = sanitizeHeader(payload.from);
  if (payload.disabled !== undefined) next.disabled = Boolean(payload.disabled);

  const clientIdInput = payload.oauthClientId !== undefined ? payload.oauthClientId : payload.clientId;
  if (clientIdInput !== undefined) next.oauthClientId = sanitizeHeader(clientIdInput);

  const secretInput = payload.oauthClientSecret !== undefined ? payload.oauthClientSecret : payload.clientSecret;
  if (payload.clearOAuthSecret === true) {
    delete next.oauthClientSecret;
  } else if (typeof secretInput === 'string' && secretInput.trim() !== '') {
    next.oauthClientSecret = secretInput.trim();
  }

  const redirectInput = payload.oauthRedirectUri !== undefined ? payload.oauthRedirectUri : payload.redirectUri;
  if (redirectInput !== undefined) {
    const cleanRedirect = sanitizeHeader(redirectInput);
    if (cleanRedirect) {
      try {
        const parsed = new URL(cleanRedirect);
        if (!['http:', 'https:'].includes(parsed.protocol)) {
          throw new Error('bad protocol');
        }
      } catch {
        const err = new Error('OAuth2 Redirect URI must be a valid http:// or https:// URL.');
        err.status = 400;
        throw err;
      }
    }
    next.oauthRedirectUri = cleanRedirect;
  }

  next.updatedAt = new Date().toISOString();
  writeSmtpConfigStore(next);
  cachedTransport = null;
  cachedTransportKey = '';
  return getSafeSmtpConfig();
}

/**
 * Read SMTP settings dynamically from smtp_config.json, process.env, and smtp_oauth.json.
 */
function getSmtpConfig() {
  const settings = conferenceSettings.getSettings();
  const saved = readSmtpConfigStore();

  const host = sanitizeHeader(saved.host !== undefined ? saved.host : (process.env.SMTP_HOST || ''));
  const rawPort = saved.port !== undefined ? saved.port : process.env.SMTP_PORT;
  const portRaw = Number(rawPort);
  const secureExplicit = saved.secure !== undefined || (process.env.SMTP_SECURE !== undefined && String(process.env.SMTP_SECURE).trim() !== '');
  const secureExplicitVal = saved.secure !== undefined ? Boolean(saved.secure) : isTruthyEnv(process.env.SMTP_SECURE);
  const port = Number.isFinite(portRaw) && portRaw > 0 ? portRaw : (secureExplicit && !secureExplicitVal ? 587 : 465);
  const secure = secureExplicit ? secureExplicitVal : port === 465;
  const user = sanitizeHeader(saved.user !== undefined ? saved.user : (process.env.SMTP_USER || ''));
  const pass = String(saved.pass !== undefined ? saved.pass : (process.env.SMTP_PASS || ''));
  const fallbackFrom = user ? `${sanitizeHeader(settings.conferenceName || 'SITED 2027')} <${user}>` : '';
  const from = sanitizeHeader(saved.from !== undefined && saved.from !== '' ? saved.from : (process.env.SMTP_FROM || '')) || fallbackFrom;
  const disabled = saved.disabled !== undefined ? Boolean(saved.disabled) : isTruthyEnv(process.env.SMTP_DISABLED);

  const oauthStore = readOAuthStore();
  const oauthClientId = sanitizeHeader(saved.oauthClientId !== undefined ? saved.oauthClientId : (process.env.SMTP_OAUTH_CLIENT_ID || ''));
  const oauthClientSecret = String(saved.oauthClientSecret !== undefined ? saved.oauthClientSecret : (process.env.SMTP_OAUTH_CLIENT_SECRET || '')).trim();
  const oauthRedirectUri = sanitizeHeader(saved.oauthRedirectUri !== undefined ? saved.oauthRedirectUri : (process.env.SMTP_OAUTH_REDIRECT_URI || ''));
  const oauthRefreshToken = String(process.env.SMTP_OAUTH_REFRESH_TOKEN || '').trim() || String(oauthStore.refreshToken || '').trim();
  const oauthAuthorizedEmail = validEmail(oauthStore.user || '') || null;
  const oauthUpdatedAt = String(oauthStore.updatedAt || '').trim() || null;

  const authMode = (oauthClientId && oauthClientSecret && oauthRefreshToken)
    ? 'oauth2'
    : (pass ? 'password' : 'none');
  const configured = Boolean(host && port && user && authMode !== 'none');

  return {
    host,
    port,
    secure,
    user,
    pass,
    from,
    disabled,
    isTestMode: isTestEnvironment(),
    authMode,
    oauthClientId,
    oauthClientSecret,
    oauthRedirectUri,
    oauthRefreshToken,
    oauthAuthorizedEmail,
    oauthUpdatedAt,
    configured
  };
}

function getSafeSmtpConfig() {
  const { pass, oauthClientSecret, oauthRefreshToken, ...safe } = getSmtpConfig();
  return {
    ...safe,
    hasPassword: Boolean(pass),
    hasOAuthClient: Boolean(safe.oauthClientId && oauthClientSecret),
    hasOAuthRefreshToken: Boolean(oauthRefreshToken)
  };
}

function isSmtpConfigured() {
  const cfg = getSmtpConfig();
  return cfg.configured && !cfg.disabled;
}

function createSmtpTransport(overrideConfig = {}) {
  const cfg = { ...getSmtpConfig(), ...overrideConfig };
  const effectiveAuthMode = overrideConfig.authMode || (
    (cfg.oauthClientId && cfg.oauthClientSecret && cfg.oauthRefreshToken)
      ? 'oauth2'
      : (cfg.pass ? 'password' : 'none')
  );

  const auth = effectiveAuthMode === 'oauth2'
    ? {
        type: 'OAuth2',
        user: cfg.user,
        clientId: cfg.oauthClientId,
        clientSecret: cfg.oauthClientSecret,
        refreshToken: cfg.oauthRefreshToken
      }
    : {
        user: cfg.user,
        pass: cfg.pass
      };

  return nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: Boolean(cfg.secure),
    auth,
    connectionTimeout: Number(process.env.SMTP_CONNECTION_TIMEOUT_MS) || 10000,
    greetingTimeout: Number(process.env.SMTP_GREETING_TIMEOUT_MS) || 10000,
    socketTimeout: Number(process.env.SMTP_SOCKET_TIMEOUT_MS) || 15000
  });
}

function getOrCreateTransport() {
  if (customTransport) return customTransport;
  const cfg = getSmtpConfig();
  const key = JSON.stringify([
    cfg.host,
    cfg.port,
    cfg.secure,
    cfg.user,
    cfg.authMode,
    cfg.pass,
    cfg.oauthClientId,
    cfg.oauthClientSecret,
    cfg.oauthRefreshToken
  ]);
  if (!cachedTransport || cachedTransportKey !== key) {
    cachedTransport = createSmtpTransport(cfg);
    cachedTransportKey = key;
  }
  return cachedTransport;
}

/**
 * Inject a mock/test transport implementing sendMail(mailOptions) and optional verify().
 */
function setTransport(transport) {
  customTransport = transport || null;
  cachedTransport = null;
  cachedTransportKey = '';
}

/**
 * Register a capture callback for tests; pass null to clear.
 */
function setCaptureHook(fn) {
  captureHook = typeof fn === 'function' ? fn : null;
}

function enableTestCapture(enabled = true) {
  builtInCaptureEnabled = Boolean(enabled);
}

function getCapturedEmails() {
  return [...capturedEmails];
}

function clearCapturedEmails() {
  capturedEmails = [];
}

function resetMailer() {
  customTransport = null;
  captureHook = null;
  builtInCaptureEnabled = false;
  capturedEmails = [];
  cachedTransport = null;
  cachedTransportKey = '';
}

/**
 * Verify SMTP connectivity and credentials without sending any email.
 */
async function verifySmtp(options = {}) {
  const safeConfig = getSafeSmtpConfig();
  if (customTransport) {
    try {
      const ok = typeof customTransport.verify === 'function' ? await customTransport.verify() : true;
      return { ok: Boolean(ok), configured: safeConfig.configured, mocked: true, config: safeConfig };
    } catch (err) {
      return {
        ok: false,
        configured: safeConfig.configured,
        mocked: true,
        error: err.message,
        code: err.code || null,
        responseCode: err.responseCode || null,
        response: err.response || null,
        config: safeConfig
      };
    }
  }

  if (safeConfig.disabled || (!options.force && safeConfig.isTestMode)) {
    return {
      ok: false,
      skipped: true,
      configured: safeConfig.configured,
      reason: safeConfig.disabled ? 'smtp_disabled' : 'test_mode',
      config: safeConfig
    };
  }

  if (!safeConfig.configured) {
    return {
      ok: false,
      skipped: true,
      configured: false,
      reason: 'smtp_not_configured',
      config: safeConfig
    };
  }

  try {
    const transporter = createSmtpTransport();
    const result = await transporter.verify();
    return { ok: Boolean(result), configured: true, config: safeConfig };
  } catch (err) {
    return {
      ok: false,
      configured: true,
      error: err.message,
      code: err.code || null,
      responseCode: err.responseCode || null,
      response: err.response || null,
      config: safeConfig
    };
  }
}

function dedupeUsersByEmail(userList) {
  const byEmail = new Map();
  for (const u of userList) {
    const email = validEmail(u?.email);
    if (!email || byEmail.has(email)) continue;
    byEmail.set(email, {
      username: String(u.username || '').trim(),
      name: String(u.name || u.username || '').trim() || email,
      email,
      role: String(u.role || '').trim()
    });
  }
  const resolved = [...byEmail.values()];
  return {
    emails: resolved.map(u => u.email),
    users: resolved
  };
}

/**
 * Resolve active admin email recipients from lib/users.js plus conference contactEmail and SMTP_USER (if valid), deduplicated.
 */
function resolveAdminRecipients() {
  const allUsers = users.getUsers();
  const admins = allUsers.filter(u =>
    u.role === 'admin' &&
    isActiveUser(u) &&
    !isTestAccount(u) &&
    validEmail(u.email)
  );

  const settings = conferenceSettings.getSettings();
  const secretariatName = settings.conferenceName ? `${settings.conferenceName} Secretariat` : 'Conference Secretariat';
  const extraEmails = [validEmail(settings.contactEmail), validEmail(process.env.SMTP_USER)].filter(Boolean);
  const combined = [
    ...admins,
    ...extraEmails.map(email => ({
      username: 'secretariat',
      name: secretariatName,
      email,
      role: 'admin'
    }))
  ];

  const deduped = dedupeUsersByEmail(combined);
  return {
    ...deduped,
    usedFallback: admins.length === 0 && deduped.emails.length > 0
  };
}

function isTrackRecord(obj) {
  return Boolean(
    obj &&
    typeof obj === 'object' &&
    !('theme' in obj) &&
    !('abstract' in obj) &&
    ('slug' in obj || 'chairUsername' in obj || 'no' in obj) &&
    obj.id &&
    obj.title
  );
}

function findTrackForInput(trackOrTheme) {
  if (!trackOrTheme) return null;
  if (typeof trackOrTheme === 'object') {
    if (isTrackRecord(trackOrTheme)) return trackOrTheme;
    const raw = trackOrTheme.theme || trackOrTheme.track || trackOrTheme.slug || trackOrTheme.title || trackOrTheme.id;
    return findTrackForInput(raw);
  }

  const raw = String(trackOrTheme).trim();
  if (!raw) return null;
  const allTracks = tracks.getTracks();
  const rawLower = raw.toLowerCase();

  return allTracks.find(t =>
    String(t.id || '').toLowerCase() === rawLower ||
    String(t.no || '').toLowerCase() === rawLower ||
    String(t.slug || '').toLowerCase() === rawLower ||
    (Array.isArray(t.aliases) && t.aliases.some(a => String(a || '').toLowerCase() === rawLower)) ||
    trackTitlesMatch(t.title, raw)
  ) || null;
}

function getUserAssignedTracks(user) {
  const list = [];
  if (Array.isArray(user.tracks)) list.push(...user.tracks);
  if (Array.isArray(user.assignedTracks)) list.push(...user.assignedTracks);
  if (typeof user.track === 'string' && user.track.trim()) list.push(user.track);
  return list.map(t => String(t || '').trim()).filter(Boolean);
}

/**
 * Resolve track chair email recipients for a track or submission theme.
 * Matches via track.chairUsername, track.chair name, and track_chair assigned tracks (id/slug/aliases/title).
 */
function resolveTrackChairRecipients(trackOrTheme) {
  const rawTheme = typeof trackOrTheme === 'object'
    ? String(trackOrTheme?.theme || trackOrTheme?.track || (isTrackRecord(trackOrTheme) ? trackOrTheme.title : '') || '').trim()
    : String(trackOrTheme || '').trim();
  const matchedTrack = findTrackForInput(trackOrTheme);
  if (!rawTheme && !matchedTrack) {
    return { track: null, emails: [], users: [] };
  }

  const allUsers = users.getUsers();
  const activeChairs = allUsers.filter(u =>
    u.role === 'track_chair' &&
    isActiveUser(u) &&
    !isTestAccount(u) &&
    validEmail(u.email)
  );

  const matchedUsers = [];
  const chairUsername = String(matchedTrack?.chairUsername || '').trim().toLowerCase();
  const chairName = String(matchedTrack?.chair || '').trim().toLowerCase();

  for (const chairUser of activeChairs) {
    const uNameLower = String(chairUser.username || '').trim().toLowerCase();
    const uDisplayLower = String(chairUser.name || '').trim().toLowerCase();

    if (chairUsername && uNameLower === chairUsername) {
      matchedUsers.push(chairUser);
      continue;
    }

    if (chairName && uDisplayLower === chairName) {
      matchedUsers.push(chairUser);
      continue;
    }

    const assigned = getUserAssignedTracks(chairUser);
    const matchesAssigned = assigned.some(ct => {
      if (rawTheme && trackTitlesMatch(ct, rawTheme)) return true;
      if (!matchedTrack) return false;
      const ctLower = ct.toLowerCase();
      return (
        ctLower === String(matchedTrack.id || '').toLowerCase() ||
        ctLower === String(matchedTrack.slug || '').toLowerCase() ||
        (Array.isArray(matchedTrack.aliases) && matchedTrack.aliases.some(a => String(a || '').toLowerCase() === ctLower)) ||
        trackTitlesMatch(ct, matchedTrack.title)
      );
    });

    if (matchesAssigned) {
      matchedUsers.push(chairUser);
    }
  }

  return {
    track: matchedTrack,
    ...dedupeUsersByEmail(matchedUsers)
  };
}

function resolveSubmissionStaffRecipients(submissionOrTheme) {
  const adminRes = resolveAdminRecipients();
  const chairRes = resolveTrackChairRecipients(submissionOrTheme);
  const combined = new Set([...adminRes.emails, ...chairRes.emails]);

  return {
    adminEmails: adminRes.emails,
    trackChairEmails: chairRes.emails,
    allEmails: [...combined],
    track: chairRes.track
  };
}

function resolveReviewerRecipient(reviewerOrIdentifier) {
  if (!reviewerOrIdentifier) return null;

  if (typeof reviewerOrIdentifier === 'object') {
    const directEmail = validEmail(reviewerOrIdentifier.email);
    const lookup = reviewerOrIdentifier.username ? users.findUser(reviewerOrIdentifier.username) : null;
    if (lookup && !isActiveUser(lookup)) return null;
    const email = directEmail || validEmail(lookup?.email);
    if (!email) return null;
    return {
      username: String(reviewerOrIdentifier.username || lookup?.username || '').trim(),
      name: String(reviewerOrIdentifier.name || lookup?.name || reviewerOrIdentifier.username || 'Reviewer').trim(),
      email
    };
  }

  const identifier = String(reviewerOrIdentifier).trim();
  if (!identifier) return null;
  const user = users.findUser(identifier);
  if (user) {
    if (!isActiveUser(user)) return null;
    const email = validEmail(user.email);
    if (!email) return null;
    return {
      username: user.username,
      name: String(user.name || user.username).trim(),
      email
    };
  }

  const email = validEmail(identifier);
  if (!email) return null;
  return { username: '', name: email, email };
}

function resolveAuthorRecipient(submission) {
  if (!submission) return null;
  const userRecord = submission.authorUsername ? users.findUser(submission.authorUsername) : null;
  const candidates = [
    submission.contact?.email,
    submission.contactEmail,
    userRecord?.email,
    submission.presenter?.email
  ];
  const email = candidates.map(validEmail).find(Boolean) || '';
  if (!email) return null;

  const name = String(
    submission.contact?.name ||
    userRecord?.name ||
    submission.presenter?.name ||
    'Author'
  ).trim();

  return { email, name };
}

function normalizeRecipientList(to) {
  const rawList = Array.isArray(to) ? to : String(to || '').split(/[;,]+/);
  const unique = new Set();
  for (const item of rawList) {
    const email = validEmail(item);
    if (email) unique.add(email);
  }
  return [...unique];
}

function renderEmailLayout({ title, subtitle, badge, badgeColor = '#0f4c81', intro, rows = [], sections = [], footerNote }) {
  const settings = conferenceSettings.getSettings();
  const confName = settings.conferenceName || 'SITED 2027';
  const organizer = settings.organizer || 'Punjab Tianjin University of Technology (PTUT), Lahore';
  const contactEmail = settings.contactEmail || 'sited@ptut.edu.pk';

  const rowHtml = rows
    .filter(r => r && r.value !== undefined && r.value !== null && String(r.value).trim() !== '')
    .map(r => `
      <tr>
        <td style="padding:8px 12px;border-bottom:1px solid #e5e7eb;font-weight:600;color:#374151;width:180px;vertical-align:top;">${escapeHtml(r.label)}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #e5e7eb;color:#111827;vertical-align:top;">${escapeHtml(r.value)}</td>
      </tr>
    `).join('');

  const sectionHtml = sections
    .filter(sec => sec && sec.body)
    .map(sec => `
      <div style="margin-top:16px;padding:12px 14px;background:#f8fafc;border-left:4px solid ${escapeHtml(badgeColor)};border-radius:4px;">
        ${sec.heading ? `<div style="font-weight:600;color:#1f2937;margin-bottom:6px;">${escapeHtml(sec.heading)}</div>` : ''}
        <div style="color:#374151;white-space:pre-line;line-height:1.5;">${escapeHtml(sec.body)}</div>
      </div>
    `).join('');

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:24px;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;color:#111827;">
  <div style="max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;">
    <div style="background:#0f2942;color:#ffffff;padding:18px 24px;">
      <div style="font-size:12px;letter-spacing:0.08em;text-transform:uppercase;opacity:0.85;">${escapeHtml(confName)} Portal Notification</div>
      <h1 style="margin:6px 0 0;font-size:20px;line-height:1.3;">${escapeHtml(title)}</h1>
      ${subtitle ? `<div style="margin-top:4px;font-size:13px;opacity:0.9;">${escapeHtml(subtitle)}</div>` : ''}
    </div>
    <div style="padding:20px 24px;">
      ${badge ? `<div style="display:inline-block;padding:4px 10px;border-radius:999px;background:${escapeHtml(badgeColor)};color:#ffffff;font-size:12px;font-weight:600;margin-bottom:14px;">${escapeHtml(badge)}</div>` : ''}
      ${intro ? `<p style="margin:0 0 16px;line-height:1.55;color:#1f2937;">${escapeHtml(intro)}</p>` : ''}
      ${rowHtml ? `<table style="width:100%;border-collapse:collapse;font-size:14px;border:1px solid #e5e7eb;">${rowHtml}</table>` : ''}
      ${sectionHtml}
      ${footerNote ? `<p style="margin:18px 0 0;font-size:13px;color:#4b5563;line-height:1.5;">${escapeHtml(footerNote)}</p>` : ''}
    </div>
    <div style="padding:14px 24px;background:#f9fafb;border-top:1px solid #e5e7eb;font-size:12px;color:#6b7280;">
      <div>${escapeHtml(confName)} — ${escapeHtml(organizer)}</div>
      <div style="margin-top:4px;">Support: ${escapeHtml(contactEmail)}</div>
    </div>
  </div>
</body>
</html>`;

  const textParts = [
    `${confName} — ${title}`,
    subtitle ? subtitle : '',
    badge ? `[${badge}]` : '',
    '',
    intro || '',
    ''
  ];

  for (const r of rows) {
    if (r && r.value !== undefined && r.value !== null && String(r.value).trim() !== '') {
      textParts.push(`${r.label}: ${r.value}`);
    }
  }
  for (const sec of sections) {
    if (sec && sec.body) {
      textParts.push('', sec.heading ? `${sec.heading}:` : '', String(sec.body));
    }
  }
  if (footerNote) textParts.push('', footerNote);
  textParts.push('', `---`, `${confName} (${contactEmail})`);

  return {
    html,
    text: textParts.filter(line => line !== undefined && line !== null).join('\n').trim()
  };
}

/**
 * Send inquiry notification to SITED secretariat/admins and acknowledgment to sender.
 */
async function notifyContactQuery(query = {}) {
  const settings = conferenceSettings.getSettings();
  const confName = settings.conferenceName || 'SITED 2027';
  const secretariatEmail = validEmail(settings.contactEmail) || 'sited@ptut.edu.pk';
  const adminRecipients = resolveAdminRecipients();
  const adminEmails = Array.isArray(adminRecipients?.emails) ? adminRecipients.emails : [];
  const staffTargets = [...new Set([secretariatEmail, ...adminEmails].filter(Boolean))];

  const staffMail = renderEmailLayout({
    title: `New Website Inquiry: ${query.category || 'General Query'}`,
    subtitle: `Query Reference: ${query.id || 'N/A'}`,
    badge: 'Contact Form Query',
    badgeColor: '#1a56a8',
    intro: `A visitor submitted an inquiry via the ${confName} Contact Us page.`,
    rows: [
      { label: 'Query ID', value: query.id },
      { label: 'Full Name', value: query.name },
      { label: 'Email Address', value: query.email },
      { label: 'Submission ID', value: query.submissionId || 'Not provided' },
      { label: 'Inquiry Category', value: query.category }
    ],
    sections: [{ heading: 'Message / Query', body: query.message }],
    footerNote: 'You can reply directly to this email to respond to the sender.'
  });

  const staffResult = await sendMail({
    to: staffTargets,
    replyTo: query.email,
    subject: `[${confName}] Contact Query (${query.id}): ${query.category}`,
    html: staffMail.html,
    text: staffMail.text,
    meta: { kind: 'contact_query_staff', queryId: query.id }
  });

  let senderResult = null;
  if (validEmail(query.email)) {
    const ackMail = renderEmailLayout({
      title: `We Received Your Query (${query.id})`,
      subtitle: `${confName} Secretariat`,
      badge: 'Query Received',
      badgeColor: '#126348',
      intro: `Dear ${query.name || 'Author'}, thank you for contacting the ${confName} Secretariat. Your inquiry has been logged and our team will respond shortly.`,
      rows: [
        { label: 'Query Reference', value: query.id },
        { label: 'Submission ID', value: query.submissionId || 'Not provided' },
        { label: 'Category', value: query.category }
      ],
      sections: [{ heading: 'Your Message', body: query.message }],
      footerNote: `For urgent assistance, contact ${secretariatEmail}.`
    });
    senderResult = await sendMail({
      to: query.email,
      subject: `[${confName}] Query Confirmation (${query.id})`,
      html: ackMail.html,
      text: ackMail.text,
      meta: { kind: 'contact_query_ack', queryId: query.id }
    });
  }

  return { ok: Boolean(staffResult?.ok), staffResult, senderResult };
}

/**
 * Send an administrator reply/resolution email to the sender of a Contact Us query.
 */
async function notifyContactQueryReply({ query = {}, replyMessage = '', status = '', adminUser = {} } = {}) {
  const recipient = validEmail(query.email);
  if (!recipient) {
    return { ok: false, reason: 'missing_recipient' };
  }
  const settings = conferenceSettings.getSettings();
  const confName = settings.conferenceName || 'SITED 2027';
  const secretariatEmail = validEmail(settings.contactEmail) || 'sited@ptut.edu.pk';
  const statusLabels = {
    open: 'Open',
    in_progress: 'In Progress',
    resolved: 'Resolved',
    closed: 'Closed'
  };
  const statusLabel = statusLabels[status] || statusLabels[query.status] || 'Updated';
  const responder = adminUser?.name || adminUser?.username || `${confName} Secretariat`;

  const mail = renderEmailLayout({
    title: `Response to Your Inquiry (${query.id || 'N/A'})`,
    subtitle: `${confName} Secretariat`,
    badge: `Status: ${statusLabel}`,
    badgeColor: status === 'resolved' || status === 'closed' ? '#126348' : '#1a56a8',
    intro: `Dear ${query.name || 'Researcher'}, our team has reviewed your inquiry regarding "${query.category || 'Conference Inquiry'}" and provided the following response.`,
    rows: [
      { label: 'Query Reference', value: query.id },
      { label: 'Inquiry Category', value: query.category },
      ...(query.submissionId ? [{ label: 'Submission ID', value: query.submissionId }] : []),
      { label: 'Current Status', value: statusLabel },
      { label: 'Handled By', value: responder }
    ],
    sections: [
      { heading: 'Secretariat Response', body: replyMessage },
      ...(query.message ? [{ heading: 'Your Original Inquiry', body: query.message }] : [])
    ],
    footerNote: `If you need further assistance, reply to this email or contact ${secretariatEmail}.`
  });

  return sendMail({
    to: recipient,
    replyTo: secretariatEmail,
    subject: `[${confName}] Re: ${query.category || 'Inquiry'} (${query.id})`,
    html: mail.html,
    text: mail.text,
    meta: { kind: 'contact_query_reply', queryId: query.id, status: status || query.status }
  });
}

/**
 * Send an email resiliently. Never throws or rejects on SMTP/network failures.
 */
async function sendMail(mailOptions = {}) {
  const cfg = getSmtpConfig();
  const recipients = normalizeRecipientList(mailOptions.to);
  if (recipients.length === 0) {
    return { ok: false, skipped: true, reason: 'no_recipients', subject: sanitizeHeader(mailOptions.subject || '') };
  }

  const from = sanitizeHeader(mailOptions.from || cfg.from || (cfg.user ? `SITED 2027 <${cfg.user}>` : 'SITED 2027 <sited@ptut.edu.pk>'));
  const subject = sanitizeHeader(mailOptions.subject || 'SITED 2027 Notification');
  const payload = {
    from,
    to: recipients.join(', '),
    subject,
    text: String(mailOptions.text || ''),
    html: mailOptions.html ? String(mailOptions.html) : undefined,
    ...(mailOptions.replyTo && validEmail(mailOptions.replyTo) ? { replyTo: validEmail(mailOptions.replyTo) } : {})
  };

  if (customTransport) {
    try {
      const info = await customTransport.sendMail(payload);
      if (builtInCaptureEnabled) capturedEmails.push({ ...payload, recipients, meta: mailOptions.meta || null });
      if (captureHook) await captureHook({ ...payload, recipients, meta: mailOptions.meta || null });
      return {
        ok: true,
        mocked: true,
        messageId: info?.messageId || `mock-${Date.now()}`,
        to: recipients,
        subject
      };
    } catch (err) {
      console.error(`[mailer] Custom transport send failed (${subject}): ${err.message}`);
      return { ok: false, mocked: true, error: err.message, code: err.code || null, to: recipients, subject };
    }
  }

  if (captureHook || builtInCaptureEnabled) {
    try {
      const capturedPayload = { ...payload, recipients, meta: mailOptions.meta || null };
      if (builtInCaptureEnabled) capturedEmails.push(capturedPayload);
      if (captureHook) await captureHook(capturedPayload);
      return {
        ok: true,
        captured: true,
        messageId: `captured-${Date.now()}`,
        to: recipients,
        subject
      };
    } catch (err) {
      console.error(`[mailer] Capture hook failed (${subject}): ${err.message}`);
      return { ok: false, captured: true, error: err.message, to: recipients, subject };
    }
  }

  if (cfg.disabled || cfg.isTestMode || !cfg.configured) {
    return {
      ok: true,
      skipped: true,
      reason: cfg.disabled ? 'smtp_disabled' : cfg.isTestMode ? 'test_mode' : 'smtp_not_configured',
      to: recipients,
      subject
    };
  }

  try {
    const transporter = getOrCreateTransport();
    const info = await transporter.sendMail(payload);
    return {
      ok: true,
      messageId: info?.messageId || null,
      accepted: info?.accepted || recipients,
      to: recipients,
      subject
    };
  } catch (err) {
    console.error(`[mailer] SMTP send failed (${subject} -> ${payload.to}): ${err.message}`);
    return {
      ok: false,
      error: err.message,
      code: err.code || null,
      responseCode: err.responseCode || null,
      to: recipients,
      subject
    };
  }
}

function summarizeUploadedFiles(submission, files) {
  const sourceFiles = Array.isArray(files) && files.length > 0
    ? files
    : (Array.isArray(submission?.files) ? submission.files.slice(-5) : []);

  return sourceFiles
    .filter(Boolean)
    .map(f => {
      const kind = f.kind || f.fieldname || 'file';
      const name = f.originalName || f.originalname || f.storedName || 'unnamed';
      return `${kind}: ${name}`;
    });
}

/**
 * Execute a notification builder safely so lookup or formatting errors never reject or crash routes.
 */
async function safeNotify(label, fn) {
  try {
    return await fn();
  } catch (err) {
    console.error(`[mailer] Notification failed (${label}): ${err.message}`);
    return { ok: false, error: err.message };
  }
}

function buildUploadSummary({ submission, uploadType = 'initial_abstract', files = null, isRevision = false }) {
  const resolvedType = isRevision && uploadType === 'full_paper' ? 'revision' : uploadType;
  const uploadLabel = UPLOAD_TYPE_LABELS[resolvedType] || String(resolvedType || 'Submission Upload');
  const trackLabel = submission.theme || submission.track || 'Unspecified Track';
  const fileSummary = summarizeUploadedFiles(submission, files);
  const baseRows = [
    { label: 'Submission ID', value: submission.id },
    { label: 'Paper Title', value: submission.title },
    { label: 'Track / Theme', value: trackLabel },
    { label: 'Upload Type', value: uploadLabel }
  ];
  return { resolvedType, uploadLabel, trackLabel, fileSummary, baseRows };
}

/**
 * Notify all admins and matching track chair(s) when an author submits or uploads files.
 */
function notifyAuthorUpload({ submission, uploadType = 'initial_abstract', files = null, isRevision = false } = {}) {
  return safeNotify('notifyAuthorUpload', async () => {
    if (!submission) return { ok: false, skipped: true, reason: 'missing_submission' };

    const { resolvedType, uploadLabel, trackLabel, fileSummary, baseRows } = buildUploadSummary({
      submission, uploadType, files, isRevision
    });
    const { allEmails, adminEmails, trackChairEmails } = resolveSubmissionStaffRecipients(submission);

    if (allEmails.length === 0) {
      return { ok: false, skipped: true, reason: 'no_staff_recipients' };
    }

    const authorName = submission.contact?.name || submission.presenter?.name || 'Author';
    const authorEmail = submission.contact?.email || submission.presenter?.email || '';

    const rows = [
      ...baseRows,
      { label: 'Corresponding Author', value: authorEmail ? `${authorName} (${authorEmail})` : authorName },
      { label: 'Round', value: submission.round !== undefined ? String(submission.round) : '' },
      { label: 'Uploaded File(s)', value: fileSummary.join('; ') }
    ];

    if (submission.presenter?.email && submission.presenter.email !== authorEmail) {
      rows.push({
        label: 'Presenting Author',
        value: `${submission.presenter.name || ''} (${submission.presenter.email})`.trim()
      });
    }

    const { html, text } = renderEmailLayout({
      title: `${uploadLabel}: ${submission.id}`,
      subtitle: `Track: ${trackLabel}`,
      badge: uploadLabel,
      badgeColor: '#0f4c81',
      intro: `${authorName} submitted/uploaded ${uploadLabel.toLowerCase()} in track "${trackLabel}". Please review the submission in the SITED 2027 Staff Dashboard.`,
      rows,
      footerNote: 'Sign in to the SITED 2027 portal dashboard to inspect uploaded files and proceed with screening or reviewer assignment.'
    });

    return sendMail({
      to: allEmails,
      subject: `[SITED 2027] ${uploadLabel}: ${submission.id} — ${submission.title || 'Submission'}`,
      html,
      text,
      meta: {
        kind: 'author_upload',
        submissionId: submission.id,
        uploadType: resolvedType,
        adminEmails,
        trackChairEmails
      }
    });
  });
}

const AUTHOR_UPLOAD_NEXT_STEPS = {
  initial_abstract: 'Your submission is now queued for Track Chair abstract screening. You can monitor its status anytime in the SITED 2027 Tracker or Author Dashboard using your Submission ID and corresponding email.',
  full_paper: 'Your full paper manuscript has been logged for double-blind peer review. You will be notified once reviews and an editorial decision are published.',
  revision: 'Your revised manuscript and response to reviewers have been recorded for follow-up editorial evaluation.',
  camera_ready: 'Your camera-ready files and payment proof have been received for Track Chair formatting verification and final Admin proceedings confirmation.'
};

/**
 * Send a receipt confirmation email to the corresponding author after any submission or upload.
 */
function notifyAuthorSubmissionConfirmation({ submission, uploadType = 'initial_abstract', files = null, isRevision = false } = {}) {
  return safeNotify('notifyAuthorSubmissionConfirmation', async () => {
    if (!submission) return { ok: false, skipped: true, reason: 'missing_submission' };

    const author = resolveAuthorRecipient(submission);
    if (!author) {
      return { ok: false, skipped: true, reason: 'no_author_email' };
    }

    const { resolvedType, uploadLabel, trackLabel, fileSummary, baseRows } = buildUploadSummary({
      submission, uploadType, files, isRevision
    });
    const statusLabel = C.STATUS[submission.status]?.label || submission.status || 'Received';

    const rows = [
      ...baseRows,
      { label: 'Current Status', value: statusLabel },
      { label: 'Round', value: submission.round !== undefined ? String(submission.round) : '' },
      { label: 'Uploaded File(s)', value: fileSummary.join('; ') }
    ];

    const nextSteps = AUTHOR_UPLOAD_NEXT_STEPS[resolvedType] ||
      'You can monitor your submission progress anytime in the SITED 2027 Tracker or Author Dashboard.';

    const { html, text } = renderEmailLayout({
      title: `Submission Received: ${submission.id}`,
      subtitle: uploadLabel,
      badge: 'Confirmation Receipt',
      badgeColor: '#15803d',
      intro: `Dear ${author.name}, we have successfully received your ${uploadLabel.toLowerCase()} for "${submission.title}" (${submission.id}).`,
      rows,
      sections: [{ heading: 'Next Steps', body: nextSteps }],
      footerNote: 'Please retain your Submission ID for future uploads and status tracking.'
    });

    return sendMail({
      to: author.email,
      subject: `[SITED 2027] Submission Confirmation: ${submission.id} — ${submission.title || 'Submission'}`,
      html,
      text,
      meta: {
        kind: 'author_submission_confirmation',
        submissionId: submission.id,
        uploadType: resolvedType
      }
    });
  });
}

/**
 * Notify an assigned reviewer without leaking any author PII or original filenames (double-blind).
 */
function notifyReviewerAssigned({ submission, reviewer, assignment = null, deadline = '', instructions = '', workType = '' } = {}) {
  return safeNotify('notifyReviewerAssigned', async () => {
    if (!submission) return { ok: false, skipped: true, reason: 'missing_submission' };

    const target = resolveReviewerRecipient(reviewer || assignment?.reviewerUsername);
    if (!target) {
      return { ok: false, skipped: true, reason: 'no_reviewer_email' };
    }

    const effectiveWorkType = workType || assignment?.type || assignment?.workType || 'formal_review';
    const workLabel = effectiveWorkType === 'screening_only' ? 'Preliminary Screening Only' : 'Formal Double-Blind Peer Review';
    const effectiveDeadline = deadline || assignment?.deadline || conferenceSettings.getSettings().dates?.paperDecisions || '2027-02-14';
    const effectiveInstructions = String(instructions || assignment?.instructions || '').trim();
    const trackLabel = submission.theme || submission.track || 'Conference Track';

    const rows = [
      { label: 'Submission ID', value: submission.id },
      { label: 'Paper Title', value: submission.title },
      { label: 'Track / Theme', value: trackLabel },
      { label: 'Paper Type', value: submission.paperType || '' },
      { label: 'Assignment Type', value: workLabel },
      { label: 'Review Deadline', value: effectiveDeadline }
    ];

    const sections = [
      {
        heading: 'Review Instructions',
        body: effectiveInstructions ||
          'Please sign in to the SITED 2027 portal Reviewer Workspace to download the anonymized manuscript and submit your evaluation before the deadline. This review follows strict double-blind confidentiality.'
      }
    ];

    const { html, text } = renderEmailLayout({
      title: `New Review Assignment: ${submission.id}`,
      subtitle: workLabel,
      badge: 'Double-Blind Review Assignment',
      badgeColor: '#1d4ed8',
      intro: `Dear ${target.name}, you have been assigned a manuscript in "${trackLabel}" for ${workLabel.toLowerCase()}.`,
      rows,
      sections,
      footerNote: 'Do not attempt to identify the authors. Please keep all manuscript materials strictly confidential.'
    });

    return sendMail({
      to: target.email,
      subject: `[SITED 2027] Review Assignment: ${submission.id} — ${submission.title || 'Manuscript'}`,
      html,
      text,
      meta: {
        kind: 'reviewer_assignment',
        submissionId: submission.id,
        reviewerUsername: target.username,
        workType: effectiveWorkType
      }
    });
  });
}

/**
 * Notify admin(s) and track chair(s) when a reviewer submits a formal review or screening for moderation.
 */
function notifyReviewSubmittedToStaff({ submission, review = null, reviewer = null, screeningResult = null, kind = 'formal_review' } = {}) {
  return safeNotify('notifyReviewSubmittedToStaff', async () => {
    if (!submission) return { ok: false, skipped: true, reason: 'missing_submission' };

    const { allEmails, adminEmails, trackChairEmails } = resolveSubmissionStaffRecipients(submission);
    if (allEmails.length === 0) {
      return { ok: false, skipped: true, reason: 'no_staff_recipients' };
    }

    const reviewerLabel = reviewer?.name || reviewer?.username || review?.reviewer || 'Assigned Reviewer';
    const rec = review?.recommendation || screeningResult?.recommendation || 'Submitted';
    const isScreening = kind === 'screening_only' || Boolean(screeningResult && !review);
    const trackLabel = submission.theme || submission.track || 'Conference Track';

    const rows = [
      { label: 'Submission ID', value: submission.id },
      { label: 'Paper Title', value: submission.title },
      { label: 'Track / Theme', value: trackLabel },
      { label: 'Reviewer', value: reviewerLabel },
      { label: 'Submission Type', value: isScreening ? 'Preliminary Screening' : 'Formal Peer Review' },
      { label: 'Recommendation', value: rec },
      { label: 'Average Score', value: review?.average !== undefined ? String(review.average) : '' },
      { label: 'Round', value: review?.round !== undefined ? String(review.round) : (submission.round !== undefined ? String(submission.round) : '') }
    ];

    const { html, text } = renderEmailLayout({
      title: `${isScreening ? 'Screening' : 'Formal Review'} Submitted: ${submission.id}`,
      subtitle: `Track: ${trackLabel}`,
      badge: isScreening ? 'Screening Submitted' : 'Moderation Required',
      badgeColor: '#7c3aed',
      intro: `${reviewerLabel} has submitted a ${isScreening ? 'preliminary screening assessment' : 'formal peer review'} for "${submission.title}". Please review and moderate remarks before issuing a decision to the author.`,
      rows,
      footerNote: 'Reviewer remarks remain hidden from authors until moderated and approved by the Track Chair.'
    });

    return sendMail({
      to: allEmails,
      subject: `[SITED 2027] ${isScreening ? 'Screening' : 'Review'} Submitted: ${submission.id} — ${submission.title || 'Submission'}`,
      html,
      text,
      meta: {
        kind: 'review_submitted_staff',
        submissionId: submission.id,
        adminEmails,
        trackChairEmails
      }
    });
  });
}

function addUserIdentityTokens(tokens, candidate, lookupUsers = true) {
  const val = String(candidate || '').trim();
  if (val.length >= 3) tokens.add(val);
  if (!lookupUsers || !val) return;
  const u = users.findUser(val);
  if (u?.name && String(u.name).trim().length >= 3) tokens.add(String(u.name).trim());
  if (u?.email && String(u.email).trim().length >= 3) tokens.add(String(u.email).trim());
}

function collectReviewerIdentityTokens(submission, explicitReviews = null) {
  const tokens = new Set();
  for (const r of (submission?.reviewers || [])) {
    addUserIdentityTokens(tokens, r, true);
  }
  for (const a of (submission?.reviewerAssignments || [])) {
    addUserIdentityTokens(tokens, a?.reviewerUsername, true);
    addUserIdentityTokens(tokens, a?.reviewerName, false);
    addUserIdentityTokens(tokens, a?.reviewerEmail, false);
  }
  const allReviews = [
    ...(Array.isArray(submission?.reviews) ? submission.reviews : []),
    ...(Array.isArray(explicitReviews) ? explicitReviews : [])
  ];
  for (const rev of allReviews) {
    if (!rev) continue;
    addUserIdentityTokens(tokens, rev.reviewer, true);
    addUserIdentityTokens(tokens, rev.reviewerUsername, true);
    addUserIdentityTokens(tokens, rev.reviewerName, false);
    addUserIdentityTokens(tokens, rev.reviewerEmail, false);
  }
  return [...tokens].sort((a, b) => b.length - a.length);
}

function sanitizeTextForAuthor(value, tokens) {
  let out = String(value || '').trim();
  if (!out) return '';
  for (const tok of tokens) {
    const escaped = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`, 'gi'), 'a peer reviewer');
  }
  return out;
}

function buildSanitizedReviewSection(submission, explicitReviews, tokens) {
  const source = Array.isArray(explicitReviews)
    ? explicitReviews
    : (Array.isArray(submission?.reviews) ? submission.reviews : []);

  const approved = source.filter(r => r && r.approved === true);
  if (approved.length === 0) return [];

  return approved.map((r, idx) => {
    const label = `Reviewer ${r.slot || idx + 1}`;
    const lines = [];
    if (r.recommendation) lines.push(`Recommendation: ${r.recommendation}`);
    if (r.average !== undefined && r.average !== null && r.average !== 0) lines.push(`Average Score: ${r.average}/10`);
    const strengths = sanitizeTextForAuthor(r.editedRemarks?.strengths ?? r.strengths, tokens);
    const weaknesses = sanitizeTextForAuthor(r.editedRemarks?.weaknesses ?? r.weaknesses, tokens);
    const comments = sanitizeTextForAuthor(r.editedRemarks?.comments ?? r.comments ?? r.authorComments, tokens);
    if (strengths) lines.push(`Strengths: ${strengths}`);
    if (weaknesses) lines.push(`Weaknesses: ${weaknesses}`);
    if (comments) lines.push(`Comments: ${comments}`);
    return {
      heading: `${label} Feedback`,
      body: lines.join('\n')
    };
  });
}

/**
 * Notify the author of a screening, editorial, or camera-ready decision without leaking reviewer identities.
 */
function notifyAuthorDecision({
  submission,
  stage = 'editorial_decision',
  decision = '',
  status = '',
  statusLabel = '',
  comments = '',
  note = '',
  deadline = '',
  reviews = null,
  includeApprovedReviews = false
} = {}) {
  return safeNotify('notifyAuthorDecision', async () => {
    if (!submission) return { ok: false, skipped: true, reason: 'missing_submission' };

    const author = resolveAuthorRecipient(submission);
    if (!author) {
      return { ok: false, skipped: true, reason: 'no_author_email' };
    }

    const key = String(decision || status || submission.status || '').trim().toLowerCase();
    const resolvedLabel = statusLabel || DECISION_LABELS[key] || String(decision || status || submission.status || 'Status Updated');
    const trackLabel = submission.theme || submission.track || 'Conference Track';
    const tokens = collectReviewerIdentityTokens(submission, reviews);
    const safeRemarks = sanitizeTextForAuthor(note || comments, tokens);

    const stageTitles = {
      abstract_screening: 'Abstract Screening Update',
      full_paper_request: 'Full Paper Invitation',
      editorial_decision: 'Editorial Decision',
      camera_ready: 'Camera-Ready Status Update'
    };
    const stageTitle = stageTitles[stage] || 'Submission Decision Update';

    const isNegative = ['reject', 'rejected', 'decline', 'declined', 'abstract_declined'].includes(key);
    const isPositive = ['accept', 'accepted', 'approve', 'approved', 'confirm', 'confirmed', 'full_paper_due'].includes(key);
    const badgeColor = isNegative ? '#b91c1c' : isPositive ? '#15803d' : '#b45309';

    const rows = [
      { label: 'Submission ID', value: submission.id },
      { label: 'Paper Title', value: submission.title },
      { label: 'Track / Theme', value: trackLabel },
      { label: 'Decision / Status', value: resolvedLabel },
      { label: 'Deadline', value: deadline }
    ];

    const sections = [];
    if (safeRemarks) {
      sections.push({
        heading: 'Editorial Comments / Remarks',
        body: safeRemarks
      });
    }

    if (includeApprovedReviews || Array.isArray(reviews)) {
      sections.push(...buildSanitizedReviewSection(submission, reviews, tokens));
    }

    const { html, text } = renderEmailLayout({
      title: `${stageTitle}: ${submission.id}`,
      subtitle: `Track: ${trackLabel}`,
      badge: resolvedLabel,
      badgeColor,
      intro: `Dear ${author.name}, there is an update regarding your submission "${submission.title}" (${submission.id}).`,
      rows,
      sections,
      footerNote: 'You can view full submission details and next steps in the SITED 2027 Tracker or Author Dashboard.'
    });

    return sendMail({
      to: author.email,
      subject: `[SITED 2027] ${stageTitle}: ${submission.id} — ${resolvedLabel}`,
      html,
      text,
      meta: {
        kind: 'author_decision',
        stage,
        submissionId: submission.id,
        decision: key
      }
    });
  });
}

/**
 * Send a follow-up reminder to a paper's corresponding author.
 * Preserves double-blind confidentiality when sent by an assigned reviewer.
 */
function notifyAuthorReminder({ submission, sender = {}, note = '' } = {}) {
  return safeNotify('notifyAuthorReminder', async () => {
    if (!submission) return { ok: false, skipped: true, reason: 'missing_submission' };

    const author = resolveAuthorRecipient(submission);
    if (!author) {
      return { ok: false, skipped: true, reason: 'no_author_email' };
    }

    const senderRole = String(sender.role || '').trim().toLowerCase();
    const isReviewer = senderRole === 'reviewer';
    const trackLabel = submission.theme || submission.track || 'Conference Track';
    const statusLabel = C.STATUS[submission.status]?.label || submission.status || 'Active';

    const tokenSet = new Set(collectReviewerIdentityTokens(submission));
    if (isReviewer) {
      addUserIdentityTokens(tokenSet, sender.username, true);
      addUserIdentityTokens(tokenSet, sender.name, false);
      addUserIdentityTokens(tokenSet, sender.email, false);
    }
    const tokens = [...tokenSet].sort((a, b) => b.length - a.length);
    const cleanNote = isReviewer
      ? sanitizeTextForAuthor(note, tokens)
      : String(note || '').trim();

    const senderDisplay = isReviewer
      ? 'Assigned Peer Reviewer (Double-Blind)'
      : senderRole === 'track_chair'
        ? `Track Chair (${sender.name || sender.username || 'Track Chair'})`
        : (sender.name || sender.username || 'Conference Committee');

    const intro = isReviewer
      ? `Dear ${author.name}, an assigned peer reviewer has sent a reminder regarding your submission "${submission.title}" (${submission.id}).`
      : senderRole === 'track_chair'
        ? `Dear ${author.name}, Track Chair ${sender.name || sender.username || ''} has sent a reminder regarding your submission "${submission.title}" (${submission.id}).`
        : `Dear ${author.name}, the conference committee has sent a reminder regarding your submission "${submission.title}" (${submission.id}).`;

    const rows = [
      { label: 'Submission ID', value: submission.id },
      { label: 'Paper Title', value: submission.title },
      { label: 'Track / Theme', value: trackLabel },
      { label: 'Current Status', value: statusLabel },
      { label: 'Sent By', value: senderDisplay }
    ];

    const sections = cleanNote
      ? [{ heading: 'Reminder Note', body: cleanNote }]
      : [{
          heading: 'Action Required / Follow-Up',
          body: 'Please sign in to the SITED 2027 Author Dashboard or Paper Tracker to check your submission status and complete any pending actions.'
        }];

    const { html, text } = renderEmailLayout({
      title: `Submission Reminder: ${submission.id}`,
      subtitle: `Track: ${trackLabel}`,
      badge: 'Submission Reminder',
      badgeColor: '#b45309',
      intro,
      rows,
      sections,
      footerNote: 'You can view submission details and respond via the SITED 2027 Author Dashboard or Tracker.'
    });

    return sendMail({
      to: author.email,
      replyTo: !isReviewer && validEmail(sender.email) ? validEmail(sender.email) : undefined,
      subject: `[SITED 2027] Reminder: ${submission.id} — ${submission.title || 'Submission'}`,
      html,
      text,
      meta: {
        kind: 'author_reminder',
        submissionId: submission.id,
        senderRole
      }
    });
  });
}

/**
 * Notify admin(s) when a Track Chair verifies and approves camera-ready files for final proceedings confirmation.
 */
function notifyAdminCameraReadyVerified({ submission, verifiedBy = '', comments = '' } = {}) {
  return safeNotify('notifyAdminCameraReadyVerified', async () => {
    if (!submission) return { ok: false, skipped: true, reason: 'missing_submission' };

    const adminRes = resolveAdminRecipients();
    if (adminRes.emails.length === 0) {
      return { ok: false, skipped: true, reason: 'no_admin_recipients' };
    }

    const trackLabel = submission.theme || submission.track || 'Conference Track';
    const rows = [
      { label: 'Submission ID', value: submission.id },
      { label: 'Paper Title', value: submission.title },
      { label: 'Track / Theme', value: trackLabel },
      { label: 'Verified By', value: verifiedBy || 'Track Chair' }
    ];

    const sections = comments ? [{ heading: 'Track Chair Notes', body: comments }] : [];

    const { html, text } = renderEmailLayout({
      title: `Camera-Ready Track Approved: ${submission.id}`,
      subtitle: `Track: ${trackLabel}`,
      badge: 'Awaiting Final Admin Confirmation',
      badgeColor: '#0f766e',
      intro: `Camera-ready files for "${submission.title}" have passed Track Chair verification and await final Admin fee and proceedings confirmation.`,
      rows,
      sections,
      footerNote: 'Open the SITED 2027 Admin Dashboard to verify payment proof and confirm for proceedings.'
    });

    return sendMail({
      to: adminRes.emails,
      subject: `[SITED 2027] Camera-Ready Track Approved: ${submission.id}`,
      html,
      text,
      meta: {
        kind: 'camera_ready_track_approved',
        submissionId: submission.id
      }
    });
  });
}

/**
 * Notify Track Chair(s) when an Admin shares or updates a Track Report.
 */
function notifyTrackReportShared({ track, report, share, recipientUser } = {}) {
  return safeNotify('notifyTrackReportShared', async () => {
    const email = validEmail(recipientUser?.email);
    if (!email || isTestAccount(recipientUser)) {
      return { ok: false, skipped: true, reason: 'no_chair_email' };
    }

    const st = report?.stats || {};
    const trackLabel = track?.no ? `Track ${track.no}: ${track.title}` : (track?.title || report?.trackTitle || 'Assigned Track');
    const actionLabel = share?.isUpdate ? 'Updated Track Report Shared' : 'New Track Report Shared';
    const rows = [
      { label: 'Track', value: trackLabel },
      { label: 'Track Chair', value: recipientUser.name || recipientUser.username || 'Track Chair' },
      { label: 'Total Authors / Papers', value: `${st.totalAuthors ?? 0} authors · ${st.totalPapers ?? 0} papers (${st.totalFullPapers ?? 0} full papers)` },
      { label: 'Submission Statuses', value: `${st.pendingPapers ?? 0} pending · ${st.underReviewPapers ?? 0} under review · ${st.approvedPapers ?? 0} approved · ${st.rejectedPapers ?? 0} rejected` },
      { label: 'Review Progress', value: `${st.totalReviewers ?? 0} reviewers · ${st.completedReviews ?? 0} completed · ${st.pendingReviews ?? 0} pending` }
    ];
    const sections = share?.note
      ? [{ heading: 'Message from Conference Admin', body: share.note }]
      : [];

    const { html, text } = renderEmailLayout({
      title: `${actionLabel}: ${trackLabel}`,
      subtitle: 'My Track Report · Track Chair Dashboard',
      badge: share?.isUpdate ? 'Report Updated' : 'Report Shared',
      badgeColor: '#0f4c81',
      intro: `Dear ${recipientUser.name || recipientUser.username || 'Track Chair'}, the Conference Admin has ${share?.isUpdate ? 'updated and re-shared' : 'shared'} the live report for ${trackLabel}. Sign in to open "My Track Report" or download the PDF.`,
      rows,
      sections,
      footerNote: 'Open your Track Chair Dashboard -> My Track Report to inspect live papers, author details, and download the PDF report.'
    });

    return sendMail({
      to: email,
      subject: `[SITED 2027] ${actionLabel}: ${trackLabel}`,
      html,
      text,
      meta: {
        kind: 'track_report_shared',
        trackId: track?.id || report?.trackId
      }
    });
  });
}

function hashOAuthState(state) {
  return crypto.createHash('sha256').update(String(state || '')).digest('hex');
}

function timingSafeHexEqual(hexA, hexB) {
  if (!hexA || !hexB || hexA.length !== hexB.length) return false;
  try {
    const bufA = Buffer.from(hexA, 'hex');
    const bufB = Buffer.from(hexB, 'hex');
    return bufA.length > 0 && bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

/**
 * Create a single-use Google OAuth 2.0 authorization URL and persist its hashed state in smtp_oauth.json.
 */
function createGoogleOAuthSession({ redirectUri } = {}) {
  const cfg = getSmtpConfig();
  if (!cfg.oauthClientId || !cfg.oauthClientSecret) {
    throw new Error('Google OAuth2 client credentials (SMTP_OAUTH_CLIENT_ID / SMTP_OAUTH_CLIENT_SECRET) are not configured.');
  }

  const effectiveRedirectUri = sanitizeHeader(redirectUri || cfg.oauthRedirectUri || 'https://sitedapp.ptut.edu.pk');
  let parsedRedirect;
  try {
    parsedRedirect = new URL(effectiveRedirectUri);
  } catch {
    throw new Error('Invalid OAuth2 redirect URI.');
  }
  if (!['http:', 'https:'].includes(parsedRedirect.protocol)) {
    throw new Error('OAuth2 redirect URI must use http or https.');
  }

  const state = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + OAUTH_STATE_TTL_MS).toISOString();
  const store = readOAuthStore();
  writeOAuthStore({
    ...store,
    pendingState: {
      stateHash: hashOAuthState(state),
      redirectUri: effectiveRedirectUri,
      expiresAt
    }
  });

  const params = new URLSearchParams({
    client_id: cfg.oauthClientId,
    redirect_uri: effectiveRedirectUri,
    response_type: 'code',
    scope: GOOGLE_OAUTH_SCOPES,
    access_type: 'offline',
    prompt: 'consent select_account',
    login_hint: cfg.user || 'sited@ptut.edu.pk',
    state
  });

  return {
    authUrl: `${GOOGLE_OAUTH_AUTH_URL}?${params.toString()}`,
    redirectUri: effectiveRedirectUri,
    expiresAt
  };
}

/**
 * Complete the one-time Google OAuth 2.0 callback, validate single-use state and account identity,
 * store the refresh token in smtp_oauth.json, reset the cached transport, and verify SMTP XOAUTH2.
 */
async function handleGoogleOAuthCallback({ code, state, error } = {}, { fetchImpl, verify } = {}) {
  const store = readOAuthStore();
  const pending = store.pendingState;

  const clearPendingState = () => {
    const { pendingState: _discard, ...rest } = store;
    writeOAuthStore(rest);
    return rest;
  };

  if (!pending || !pending.stateHash) {
    return { ok: false, status: 400, error: 'No pending Google OAuth authorization session exists. Start a new authorization from the Admin Dashboard.' };
  }

  const expiresMs = Date.parse(pending.expiresAt || '');
  const isExpired = !Number.isFinite(expiresMs) || Date.now() > expiresMs;

  if (!state || typeof state !== 'string') {
    clearPendingState();
    return { ok: false, status: 400, error: 'Missing OAuth state parameter. Please start a new authorization.' };
  }

  const stateMatches = timingSafeHexEqual(hashOAuthState(state), String(pending.stateHash));
  // Always clear pendingState on validation attempt so tokens/states are strictly single-use.
  const baseStore = clearPendingState();

  if (!stateMatches) {
    return { ok: false, status: 400, error: 'Invalid or already-used OAuth state parameter. Please start a new authorization.' };
  }
  if (isExpired) {
    return { ok: false, status: 400, error: 'The Google OAuth authorization link has expired. Please generate a new one.' };
  }
  if (error) {
    return { ok: false, status: 400, error: `Google OAuth authorization denied or failed: ${sanitizeHeader(error)}` };
  }
  if (!code || typeof code !== 'string') {
    return { ok: false, status: 400, error: 'Missing Google OAuth authorization code.' };
  }

  const cfg = getSmtpConfig();
  if (!cfg.oauthClientId || !cfg.oauthClientSecret) {
    return { ok: false, status: 500, error: 'Google OAuth2 client credentials are not configured on the server.' };
  }

  const fetchFn = fetchImpl || globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    return { ok: false, status: 500, error: 'Fetch API is unavailable to complete OAuth token exchange.' };
  }

  const redirectUri = sanitizeHeader(pending.redirectUri || cfg.oauthRedirectUri || 'https://sitedapp.ptut.edu.pk');
  let tokenData;
  try {
    const tokenRes = await fetchFn(GOOGLE_OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: String(code),
        client_id: cfg.oauthClientId,
        client_secret: cfg.oauthClientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code'
      }).toString()
    });
    tokenData = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || tokenData.error || !tokenData.access_token) {
      const msg = tokenData?.error_description || tokenData?.error || `HTTP ${tokenRes.status}`;
      return { ok: false, status: 400, error: `Google OAuth token exchange failed: ${msg}` };
    }
  } catch (err) {
    const detail = err?.cause?.message || err?.cause?.code || err.message;
    console.error(`[mailer] Google OAuth token request failed: ${detail}`);
    return { ok: false, status: 502, error: `Google OAuth token request failed: ${detail}` };
  }

  const expectedEmail = validEmail(cfg.user);
  let authorizedEmail = expectedEmail;
  if (tokenData.access_token) {
    try {
      const infoRes = await fetchFn(GOOGLE_OAUTH_USERINFO_URL, {
        headers: { Authorization: `Bearer ${tokenData.access_token}` }
      });
      if (infoRes.ok) {
        const infoData = await infoRes.json().catch(() => ({}));
        if (infoData?.email) {
          authorizedEmail = validEmail(infoData.email);
          if (!authorizedEmail) {
            return { ok: false, status: 403, error: 'Google account returned an invalid email address.' };
          }
          if (expectedEmail && authorizedEmail !== expectedEmail) {
            return {
              ok: false,
              status: 403,
              error: `Signed-in Google account (${authorizedEmail}) does not match configured SMTP_USER (${expectedEmail}). Please authorize using ${expectedEmail}.`
            };
          }
        }
      } else if (infoRes.status === 401 || infoRes.status === 403) {
        return { ok: false, status: 403, error: 'Unable to verify the signed-in Google account email.' };
      }
    } catch (err) {
      const detail = err?.cause?.message || err?.cause?.code || err.message;
      console.error(`[mailer] Failed to verify Google account email: ${detail}`);
      return { ok: false, status: 502, error: `Failed to verify Google account email: ${detail}` };
    }
  }

  const existingRefresh = (baseStore.user && validEmail(baseStore.user) === authorizedEmail)
    ? String(baseStore.refreshToken || '').trim()
    : '';
  const refreshToken = String(tokenData.refresh_token || '').trim() || existingRefresh;

  if (!refreshToken) {
    return {
      ok: false,
      status: 400,
      error: 'Google did not return a refresh_token. Please revoke previous access or re-authorize with consent prompt enabled.'
    };
  }

  writeOAuthStore({
    user: authorizedEmail,
    refreshToken,
    scope: String(tokenData.scope || baseStore.scope || ''),
    updatedAt: new Date().toISOString()
  });
  cachedTransport = null;
  cachedTransportKey = '';

  let verifyResult = null;
  let smtpVerified = false;
  if (verify !== false) {
    verifyResult = await verifySmtp({ force: true });
    smtpVerified = Boolean(verifyResult?.ok);
  }

  return {
    ok: true,
    status: 200,
    email: authorizedEmail,
    smtpVerified,
    verifyResult,
    error: verifyResult && !verifyResult.ok ? (verifyResult.error || verifyResult.reason || null) : null
  };
}

/**
 * Render an HTML response page for the Google OAuth 2.0 redirect callback without inline scripts.
 */
function renderOAuthCallbackHtml(result = {}) {
  const settings = conferenceSettings.getSettings();
  const safeCfg = getSafeSmtpConfig();
  const confName = settings.conferenceName || 'SITED 2027';
  const ok = Boolean(result.ok);
  const title = ok ? 'Gmail OAuth2 Connected' : 'Gmail OAuth2 Authorization Failed';
  const badgeColor = ok ? (result.smtpVerified ? '#15803d' : '#b45309') : '#b91c1c';
  const badgeText = ok
    ? (result.smtpVerified ? 'OAuth2 Saved & SMTP Verified' : 'OAuth2 Saved — Verification Pending')
    : 'Authorization Error';

  const returnParams = new URLSearchParams({
    tab: 'settings',
    oauth: ok ? 'success' : 'error',
    smtpVerified: result.smtpVerified ? '1' : '0'
  });
  if (result.error) {
    returnParams.set('oauthError', String(result.error).slice(0, 240));
  }
  const settingsHref = `/dashboard?${returnParams.toString()}`;

  const smtpServerLabel = safeCfg.host
    ? `${safeCfg.host}:${safeCfg.port} (${safeCfg.secure ? 'SSL/TLS' : 'STARTTLS'})`
    : 'Not configured';
  const authModeLabel = safeCfg.authMode === 'oauth2'
    ? 'Gmail OAuth2 (XOAUTH2)'
    : (safeCfg.authMode === 'password' ? 'SMTP Password' : 'Not configured');
  const handshakeText = result.smtpVerified
    ? 'Verified successfully'
    : `Not verified${result.error ? ` (${result.error})` : ''}`;

  const detailsHtml = ok
    ? `
      <p style="margin:0 0 14px;line-height:1.55;color:#1f2937;">
        Authorized Gmail account: <strong>${escapeHtml(result.email || safeCfg.oauthAuthorizedEmail || safeCfg.user || 'sited@ptut.edu.pk')}</strong>.
      </p>
      <table style="width:100%;border-collapse:collapse;font-size:14px;border:1px solid #e5e7eb;margin-bottom:14px;">
        <tr>
          <td style="padding:8px 12px;border-bottom:1px solid #e5e7eb;font-weight:600;color:#374151;width:180px;">Authentication Mode</td>
          <td style="padding:8px 12px;border-bottom:1px solid #e5e7eb;color:#111827;">${escapeHtml(authModeLabel)}</td>
        </tr>
        <tr>
          <td style="padding:8px 12px;border-bottom:1px solid #e5e7eb;font-weight:600;color:#374151;">SMTP Server</td>
          <td style="padding:8px 12px;border-bottom:1px solid #e5e7eb;color:#111827;">${escapeHtml(smtpServerLabel)}</td>
        </tr>
        <tr>
          <td style="padding:8px 12px;font-weight:600;color:#374151;">SMTP XOAUTH2 Handshake</td>
          <td style="padding:8px 12px;color:#111827;"><strong>${escapeHtml(handshakeText)}</strong></td>
        </tr>
      </table>
      <p style="margin:0;font-size:13px;color:#4b5563;">The portal will now use OAuth2 automatically for outgoing emails without needing an App Password.</p>
    `
    : `
      <p style="margin:0 0 14px;line-height:1.55;color:#991b1b;">
        ${escapeHtml(result.error || 'Could not complete Google OAuth authorization.')}
      </p>
      <p style="margin:0;font-size:13px;color:#4b5563;">Return to Admin SMTP Settings to review the status or click Connect Gmail to try again.</p>
    `;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(title)} — ${escapeHtml(confName)}</title>
</head>
<body style="margin:0;padding:32px 16px;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;color:#111827;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:10px;overflow:hidden;box-shadow:0 2px 10px rgba(0,0,0,0.05);">
    <div style="background:#0f2942;color:#ffffff;padding:18px 24px;">
      <div style="font-size:12px;letter-spacing:0.08em;text-transform:uppercase;opacity:0.85;">${escapeHtml(confName)} Mail Configuration</div>
      <h1 style="margin:6px 0 0;font-size:20px;">${escapeHtml(title)}</h1>
    </div>
    <div style="padding:22px 24px;">
      <div style="display:inline-block;padding:4px 10px;border-radius:999px;background:${badgeColor};color:#ffffff;font-size:12px;font-weight:600;margin-bottom:14px;">${escapeHtml(badgeText)}</div>
      ${detailsHtml}
      <div style="margin-top:20px;">
        <a href="${escapeHtml(settingsHref)}" style="display:inline-block;padding:10px 16px;background:#0f4c81;color:#ffffff;text-decoration:none;border-radius:6px;font-size:14px;font-weight:600;">Return to SMTP Settings</a>
        <a href="/" style="display:inline-block;margin-left:10px;padding:10px 16px;background:#e5e7eb;color:#111827;text-decoration:none;border-radius:6px;font-size:14px;font-weight:600;">Portal Home</a>
      </div>
    </div>
  </div>
</body>
</html>`;
}

module.exports = {
  getSmtpConfig,
  getSafeSmtpConfig,
  updateSmtpConfig,
  isSmtpConfigured,
  isTestEnvironment,
  isTestAccount,
  createSmtpTransport,
  verifySmtp,
  setTransport,
  setCaptureHook,
  enableTestCapture,
  getCapturedEmails,
  clearCapturedEmails,
  resetMailer,
  createGoogleOAuthSession,
  handleGoogleOAuthCallback,
  renderOAuthCallbackHtml,
  resolveAdminRecipients,
  resolveTrackChairRecipients,
  resolveSubmissionStaffRecipients,
  resolveReviewerRecipient,
  resolveAuthorRecipient,
  sendMail,
  notifyAuthorUpload,
  sendSubmissionUploadNotification: notifyAuthorUpload,
  notifyAuthorSubmissionConfirmation,
  sendAuthorSubmissionConfirmation: notifyAuthorSubmissionConfirmation,
  notifyReviewerAssigned,
  sendReviewerAssignmentNotification: notifyReviewerAssigned,
  notifyReviewSubmittedToStaff,
  notifyAuthorDecision,
  sendDecisionNotification: notifyAuthorDecision,
  notifyAuthorReminder,
  notifyAdminCameraReadyVerified,
  notifyTrackReportShared,
  notifyContactQuery,
  notifyContactQueryReply,
  escapeHtml,
  sanitizeHeader,
  trackTitlesMatch
};
