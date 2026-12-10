const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');
const { safeWriteJsonSync } = require('./fsSafe');
const { httpError, isEmail } = require('./validate');
const conferenceSettings = require('./conferenceSettings');

function getSettingsFilePath() {
  const dataDir = path.resolve(__dirname, '..', process.env.DATA_DIR || 'data');
  return path.join(dataDir, 'smtp_settings.json');
}

function readStoredSettings() {
  const file = getSettingsFilePath();
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) || {};
  } catch (err) {
    console.error('Failed to read smtp_settings.json:', err.message);
    return {};
  }
}

function parseBool(val, fallback = false) {
  if (val === true || val === false) return val;
  if (typeof val === 'string') {
    const low = val.trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(low)) return true;
    if (['false', '0', 'no', 'off'].includes(low)) return false;
  }
  return fallback;
}

function getEffectiveConfig() {
  const stored = readStoredSettings();
  const conf = conferenceSettings.getSettings();

  const host = String(stored.host || process.env.SMTP_HOST || '').trim();
  const port = Number(stored.port || process.env.SMTP_PORT || 587) || 587;
  const secure = stored.secure !== undefined
    ? Boolean(stored.secure)
    : parseBool(process.env.SMTP_SECURE, port === 465);
  const user = String(stored.user || process.env.SMTP_USER || '').trim();
  const pass = String(stored.pass || process.env.SMTP_PASS || '');
  const fromName = String(stored.fromName || process.env.SMTP_FROM_NAME || conf.conferenceName || 'SITED 2027').trim();
  const fromEmail = String(
    stored.fromEmail ||
    process.env.SMTP_FROM_EMAIL ||
    process.env.SMTP_FROM ||
    user ||
    conf.contactEmail ||
    'sited@ptut.edu.pk'
  ).trim();
  const adminEmail = String(stored.adminEmail || process.env.SMTP_ADMIN_EMAIL || '').trim();
  const baseUrl = String(stored.baseUrl || process.env.APP_BASE_URL || 'https://sited.ptut.edu.pk')
    .trim()
    .replace(/\/+$/, '');

  let enabled;
  if (stored.enabled !== undefined) {
    enabled = Boolean(stored.enabled);
  } else if (process.env.SMTP_ENABLED !== undefined) {
    enabled = parseBool(process.env.SMTP_ENABLED, false);
  } else {
    enabled = Boolean(host && (user || fromEmail));
  }

  return {
    enabled,
    host,
    port,
    secure,
    user,
    pass,
    fromName,
    fromEmail,
    adminEmail,
    baseUrl
  };
}

let cachedTransporter = null;
let cachedKey = '';
let customTestTransport = null;
const pendingQueue = new Set();
const stats = {
  sent: 0,
  failed: 0,
  skipped: 0,
  lastSentAt: null,
  lastError: null,
  recent: []
};

function pushRecent(entry) {
  stats.recent.unshift(entry);
  if (stats.recent.length > 25) stats.recent.length = 25;
}

function getTransporter(cfg) {
  if (customTestTransport) {
    return typeof customTestTransport === 'function'
      ? { sendMail: customTestTransport, verify: async () => true }
      : nodemailer.createTransport(customTestTransport);
  }
  if (!cfg.enabled || !cfg.host) return null;

  const key = JSON.stringify([cfg.host, cfg.port, cfg.secure, cfg.user, cfg.pass]);
  if (cachedTransporter && cachedKey === key) {
    return cachedTransporter;
  }

  const options = {
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000
  };
  if (cfg.user || cfg.pass) {
    options.auth = { user: cfg.user, pass: cfg.pass };
  }

  cachedTransporter = nodemailer.createTransport(options);
  cachedKey = key;
  return cachedTransporter;
}

function resetTransporter() {
  cachedTransporter = null;
  cachedKey = '';
}

function setTransportForTests(transportOrFn) {
  customTestTransport = transportOrFn || null;
  resetTransporter();
}

function isConfigured() {
  if (customTestTransport) return true;
  const cfg = getEffectiveConfig();
  return Boolean(cfg.enabled && cfg.host && cfg.fromEmail);
}

function getMaskedSettings() {
  const cfg = getEffectiveConfig();
  return {
    enabled: cfg.enabled,
    configured: isConfigured(),
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    user: cfg.user,
    hasPassword: Boolean(cfg.pass),
    fromName: cfg.fromName,
    fromEmail: cfg.fromEmail,
    adminEmail: cfg.adminEmail,
    baseUrl: cfg.baseUrl,
    stats: {
      sent: stats.sent,
      failed: stats.failed,
      skipped: stats.skipped,
      lastSentAt: stats.lastSentAt,
      lastError: stats.lastError,
      recent: stats.recent.slice(0, 10)
    }
  };
}

function saveSettings(payload = {}, actor = null) {
  const current = readStoredSettings();
  const effective = getEffectiveConfig();

  const port = payload.port !== undefined && payload.port !== '' ? Number(payload.port) : effective.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw httpError(400, 'SMTP port must be a valid integer between 1 and 65535.');
  }

  const host = payload.host !== undefined ? String(payload.host).trim() : effective.host;
  const enabled = payload.enabled !== undefined ? Boolean(payload.enabled) : effective.enabled;
  if (enabled && !host) {
    throw httpError(400, 'SMTP host is required when SMTP email notifications are enabled.');
  }

  const fromEmail = payload.fromEmail !== undefined ? String(payload.fromEmail).trim() : effective.fromEmail;
  if (fromEmail && !isEmail(fromEmail)) {
    throw httpError(400, 'Please enter a valid From email address.');
  }

  const adminEmailRaw = payload.adminEmail !== undefined ? String(payload.adminEmail).trim() : effective.adminEmail;
  if (adminEmailRaw) {
    const parts = adminEmailRaw.split(',').map(s => s.trim()).filter(Boolean);
    for (const part of parts) {
      if (!isEmail(part)) {
        throw httpError(400, `Invalid admin notification email address: ${part}`);
      }
    }
  }

  const rawPass = payload.pass;
  const nextPass = (typeof rawPass === 'string' && rawPass !== '' && !/^\*+$/.test(rawPass))
    ? rawPass
    : (current.pass ?? undefined);

  const next = {
    enabled,
    host,
    port,
    secure: payload.secure !== undefined ? Boolean(payload.secure) : effective.secure,
    user: payload.user !== undefined ? String(payload.user).trim() : effective.user,
    ...(nextPass !== undefined ? { pass: nextPass } : {}),
    fromName: payload.fromName !== undefined ? String(payload.fromName).trim() : effective.fromName,
    fromEmail,
    adminEmail: adminEmailRaw,
    baseUrl: payload.baseUrl !== undefined
      ? String(payload.baseUrl).trim().replace(/\/+$/, '')
      : effective.baseUrl,
    updatedAt: new Date().toISOString(),
    updatedBy: actor ? (actor.username || actor.name || 'admin') : current.updatedBy
  };

  safeWriteJsonSync(getSettingsFilePath(), next);
  resetTransporter();
  return getMaskedSettings();
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function resolveActionUrl(baseUrl, link) {
  if (!link) return '';
  const trimmed = String(link).trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (!baseUrl) return '';
  return `${baseUrl}${trimmed.startsWith('/') ? '' : '/'}${trimmed}`;
}

function buildEmailContent({ subject, title, message, link = '', type = 'info', details = null, submission = null }) {
  const conf = conferenceSettings.getSettings();
  const cfg = getEffectiveConfig();
  const confName = conf.conferenceName || 'SITED 2027';
  const venue = conf.venue || 'Punjab Tianjin University of Technology (PTUT), Lahore, Pakistan';
  const contactEmail = conf.contactEmail || 'sited@ptut.edu.pk';
  const contactPhone = conf.contactPhone || '+92 42 9933 2438 (Ext. 304)';

  const detailRows = [];
  if (submission?.id) detailRows.push(['Submission ID', submission.id]);
  if (submission?.title) detailRows.push(['Paper Title', submission.title]);
  if (submission?.theme) detailRows.push(['Conference Track', submission.theme]);
  if (submission?.paperType) detailRows.push(['Paper Type', submission.paperType]);
  if (details && typeof details === 'object') {
    for (const [k, v] of Object.entries(details)) {
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        detailRows.push([k, String(v)]);
      }
    }
  }

  const actionUrl = resolveActionUrl(cfg.baseUrl, link);
  const fullSubject = subject || `[${confName}] ${title}`;

  const textLines = [
    `${confName} — Notification`,
    '',
    title,
    '',
    message,
    ''
  ];
  if (detailRows.length) {
    textLines.push('Details:');
    for (const [k, v] of detailRows) {
      textLines.push(`- ${k}: ${v}`);
    }
    textLines.push('');
  }
  if (actionUrl) {
    textLines.push(`Open Portal: ${actionUrl}`);
    textLines.push('');
  }
  textLines.push(`--`);
  textLines.push(`${confName} · ${venue}`);
  textLines.push(`Secretariat: ${contactEmail} | ${contactPhone}`);

  const badgeColors = {
    success: { bg: '#dcfce7', fg: '#166534', label: 'Confirmed' },
    warning: { bg: '#fef3c7', fg: '#92400e', label: 'Attention' },
    action: { bg: '#dbeafe', fg: '#1e40af', label: 'Action Required' },
    info: { bg: '#f1f5f9', fg: '#334155', label: 'Update' }
  };
  const badge = badgeColors[type] || badgeColors.info;

  const detailsHtml = detailRows.length
    ? `<table role="presentation" style="width:100%;border-collapse:collapse;margin:16px 0;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;">
        ${detailRows.map(([k, v]) => `<tr><td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;font-size:13px;color:#475569;width:36%;font-weight:600;">${escapeHtml(k)}</td><td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;font-size:13px;color:#0f172a;">${escapeHtml(v)}</td></tr>`).join('')}
      </table>`
    : '';

  const ctaHtml = actionUrl
    ? `<p style="margin:20px 0 8px;"><a href="${escapeHtml(actionUrl)}" style="display:inline-block;padding:10px 18px;background:#0f2d52;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;font-size:14px;">Open in ${escapeHtml(confName)} Portal</a></p>
       <p style="margin:0;font-size:12px;color:#64748b;word-break:break-all;">Or visit: ${escapeHtml(actionUrl)}</p>`
    : '';

  const html = `<!doctype html>
<html>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#0f172a;">
  <table role="presentation" style="width:100%;padding:24px 12px;">
    <tr><td align="center">
      <table role="presentation" style="width:100%;max-width:600px;background:#ffffff;border:1px solid #cbd5e1;border-radius:10px;overflow:hidden;">
        <tr>
          <td style="background:#0f2d52;padding:18px 24px;color:#ffffff;">
            <div style="font-size:18px;font-weight:700;letter-spacing:0.3px;">${escapeHtml(confName)}</div>
            <div style="font-size:12px;color:#cbd5e1;margin-top:2px;">${escapeHtml(venue)}</div>
          </td>
        </tr>
        <tr>
          <td style="padding:24px;">
            <span style="display:inline-block;padding:3px 10px;border-radius:999px;font-size:11px;font-weight:700;background:${badge.bg};color:${badge.fg};">${escapeHtml(badge.label)}</span>
            <h2 style="margin:12px 0 10px;font-size:18px;color:#0f172a;">${escapeHtml(title)}</h2>
            <p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#334155;">${escapeHtml(message).replace(/\n/g, '<br>')}</p>
            ${detailsHtml}
            ${ctaHtml}
          </td>
        </tr>
        <tr>
          <td style="background:#f8fafc;padding:14px 24px;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b;">
            ${escapeHtml(confName)} Conference Secretariat &middot; ${escapeHtml(contactEmail)} &middot; ${escapeHtml(contactPhone)}
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

  return { subject: fullSubject, text: textLines.join('\n'), html };
}

function normalizeEmailList(to) {
  const arr = Array.isArray(to) ? to : (to ? [to] : []);
  const seen = new Set();
  const out = [];
  for (const raw of arr) {
    const cleaned = String(raw || '').trim();
    if (!cleaned) continue;
    for (const part of cleaned.split(',')) {
      const addr = part.trim().toLowerCase();
      if (addr && isEmail(addr) && !seen.has(addr)) {
        seen.add(addr);
        out.push(addr);
      }
    }
  }
  return out;
}

async function sendNotificationEmail({ to, subject, title, message, link = '', type = 'info', details = null, submission = null }) {
  const recipients = normalizeEmailList(to);
  if (!recipients.length) {
    stats.skipped += 1;
    return { skipped: true, reason: 'no_valid_recipients' };
  }

  const cfg = getEffectiveConfig();
  const transporter = getTransporter(cfg);
  if (!transporter) {
    stats.skipped += 1;
    return { skipped: true, reason: 'smtp_not_configured', recipients };
  }

  const fromEmail = cfg.fromEmail || cfg.user || 'noreply@ptut.edu.pk';
  const fromHeader = cfg.fromName ? `"${cfg.fromName.replace(/"/g, '')}" <${fromEmail}>` : fromEmail;
  const content = buildEmailContent({ subject, title, message, link, type, details, submission });

  const results = [];
  for (const addr of recipients) {
    try {
      const info = await transporter.sendMail({
        from: fromHeader,
        to: addr,
        subject: content.subject,
        text: content.text,
        html: content.html
      });
      stats.sent += 1;
      stats.lastSentAt = new Date().toISOString();
      stats.lastError = null;
      pushRecent({
        at: stats.lastSentAt,
        to: addr,
        subject: content.subject,
        status: 'sent',
        messageId: info?.messageId || null
      });
      results.push({ to: addr, ok: true, messageId: info?.messageId || null });
    } catch (err) {
      stats.failed += 1;
      stats.lastError = err.message;
      pushRecent({
        at: new Date().toISOString(),
        to: addr,
        subject: content.subject,
        status: 'failed',
        error: err.message
      });
      console.error(`[SMTP] Failed sending "${content.subject}" to ${addr}:`, err.message);
      results.push({ to: addr, ok: false, error: err.message });
    }
  }

  return { ok: results.some(r => r.ok), recipients, results };
}

function queueNotificationEmail(payload) {
  const recipients = normalizeEmailList(payload?.to);
  if (!recipients.length) return null;
  if (!customTestTransport) {
    const cfg = getEffectiveConfig();
    if (!cfg.enabled || !cfg.host) return null;
  }

  const promise = Promise.resolve()
    .then(() => sendNotificationEmail({ ...payload, to: recipients }))
    .catch(err => {
      console.error('[SMTP] Queued email failure:', err.message);
      return { ok: false, error: err.message };
    })
    .finally(() => {
      pendingQueue.delete(promise);
    });

  pendingQueue.add(promise);
  return promise;
}

async function flush() {
  while (pendingQueue.size > 0) {
    await Promise.allSettled([...pendingQueue]);
  }
}

async function sendTestEmail(toEmail) {
  const targets = normalizeEmailList(toEmail);
  if (!targets.length) {
    throw httpError(400, 'Please enter a valid recipient email address for the test email.');
  }

  const cfg = getEffectiveConfig();
  if (!customTestTransport && (!cfg.enabled || !cfg.host)) {
    throw httpError(400, 'SMTP is currently disabled or missing an SMTP host. Save valid SMTP settings first.');
  }

  const transporter = getTransporter(cfg);
  if (!transporter) {
    throw httpError(400, 'Could not initialize SMTP transporter.');
  }

  try {
    if (typeof transporter.verify === 'function') {
      await transporter.verify();
    }
  } catch (err) {
    throw httpError(502, `SMTP connection/authentication failed: ${err.message}`);
  }

  const res = await sendNotificationEmail({
    to: targets,
    title: 'SMTP Configuration Test Successful',
    message: `This is a test email verifying that SMTP email delivery is working for SITED 2027 (${cfg.host}:${cfg.port}).`,
    link: '/dashboard',
    type: 'success',
    details: {
      'SMTP Host': `${cfg.host}:${cfg.port}`,
      'TLS/SSL': cfg.secure ? 'SSL/TLS' : 'STARTTLS',
      'Sender': cfg.fromEmail
    }
  });

  if (!res.ok) {
    const firstErr = res.results?.find(r => !r.ok)?.error || 'Unknown SMTP send error';
    throw httpError(502, `SMTP test email could not be sent: ${firstErr}`);
  }

  return res;
}

module.exports = {
  getEffectiveConfig,
  getMaskedSettings,
  saveSettings,
  isConfigured,
  buildEmailContent,
  sendNotificationEmail,
  queueNotificationEmail,
  sendTestEmail,
  flush,
  setTransportForTests,
  resetTransporter
};
