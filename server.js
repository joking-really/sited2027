const path = require('path');
const fs = require('fs');
const dns = require('dns');
const net = require('net');

// Avoid Node 22's 250ms Happy Eyeballs timeout aborting IPv4 connections to Google OAuth/SMTP on hosts without IPv6.
if (typeof dns.setDefaultResultOrder === 'function') {
  dns.setDefaultResultOrder('ipv4first');
}
if (typeof net.setDefaultAutoSelectFamilyAttemptTimeout === 'function') {
  net.setDefaultAutoSelectFamilyAttemptTimeout(5000);
}

// Load .env before the lib/ modules read their settings. Tests set env vars themselves.
if (require.main === module) {
  try {
    process.loadEnvFile(path.join(__dirname, '.env'));
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn(`Could not read .env: ${err.message}`);
  }
}

const express = require('express');
const { accounts, readSession } = require('./lib/auth');
const { discard } = require('./lib/upload');
const tracks = require('./lib/tracks');
const conferenceSettings = require('./lib/conferenceSettings');
const mailer = require('./lib/mailer');
const { logActivity } = require('./lib/activityLogger');

const app = express();
const PUBLIC = path.join(__dirname, 'public');
const PAGES = ['index', 'guidelines', 'dates-fees', 'venue', 'committee', 'contact', 'submit', 'tracker', 'login', 'dashboard'];

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  'frame-src https://www.google.com https://maps.google.com',
  "connect-src 'self'",
  "form-action 'self'",
  "base-uri 'self'",
  "frame-ancestors 'self'"
].join('; ');

app.disable('x-powered-by');
app.set('trust proxy', 'loopback');
app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'SAMEORIGIN'
  });
  next();
});
app.use(express.json({ limit: '50kb' }));

app.use('/api', require('./routes/submissions'));
app.use('/api', require('./routes/contact'));
app.use('/api/auth', require('./routes/auth'));
app.use('/api/staff', require('./routes/staff'));
app.use('/api/chatbot/admin', require('./routes/chatbotAdmin'));
app.use('/api/chatbot', require('./routes/chatbot'));
app.use('/api', (req, res) => res.status(404).json({ error: 'No such API endpoint.' }));

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Home page track cards, dynamically loaded and sorted by Track No (01 to 10).
function trackCards() {
  const active = tracks.getActiveTracks();
  const sorted = [...active].sort((a, b) => Number(a.no || 0) - Number(b.no || 0));
  return sorted.map(t => {
    const cleanTitle = esc(String(t.title || '').replace(/^track\s*\d+[\.\:\-]?\s*/i, '').replace(/^\d+[\.\:\-]?\s*/, '').trim());
    return `<a class="theme-card" href="/tracks/${t.slug}">
          <div class="theme-card__thumb"><img src="${t.image || '/images/hero-home.jpg'}" alt="${cleanTitle}" class="theme-card__img" loading="lazy"></div>
          <span class="theme-card__no">${t.no}</span>
          <h3>${cleanTitle}</h3>
          <p class="theme-card__chair"><span>Track Chair</span><strong>${esc(t.chair)}</strong></p>
          <span class="theme-card__hint">View track</span>
        </a>`;
  }).join('\n        ');
}

// Pages share one header, footer and <head> block, stitched in here so each page stays short.
function renderPage(name, fill = {}) {
  const read = file => fs.readFileSync(path.join(PUBLIC, file), 'utf8');
  let html = read(`${name}.html`)
    .replace('<!-- @head -->', read('partials/head.html'))
    .replace('<!-- @header -->', read('partials/header.html'))
    .replace('<!-- @footer -->', read('partials/footer.html'))
    .replace('<!-- @committee-members -->', read('partials/committee-members.html'))
    .replace('<!-- @track-cards -->', trackCards());

  const settings = conferenceSettings.getSettings();
  const d = settings.dates || {};
  const dynamicTokens = {
    CONFERENCE_NAME: esc(settings.conferenceName || 'SITED 2027'),
    CONFERENCE_VENUE: esc(settings.venue || 'Punjab Tianjin University of Technology, Lahore'),
    CONTACT_EMAIL: esc(settings.contactEmail || 'sited@ptut.edu.pk'),
    ISO_ABSTRACT_DEADLINE: esc(d.abstractDeadline || '2026-12-31'),
    ISO_ABSTRACT_DECISIONS: esc(d.abstractDecisions || '2027-01-07'),
    ISO_FULL_PAPER_DEADLINE: esc(d.fullPaperDeadline || '2027-01-31'),
    ISO_EARLY_BIRD: esc(d.earlyBird || '2027-02-10'),
    ISO_PAPER_DECISIONS: esc(d.paperDecisions || '2027-02-14'),
    ISO_CAMERA_READY: esc(d.cameraReadyDeadline || '2027-02-27'),
    ISO_ONSITE_REG: esc(d.onsiteRegistration || '2027-04-08'),
    ISO_CONFERENCE_START: esc(d.conferenceStart || '2027-04-08'),
    ISO_CONFERENCE_END: esc(d.conferenceEnd || '2027-04-09'),
    DATE_ABSTRACT_DEADLINE: esc(conferenceSettings.formatHumanDate(d.abstractDeadline || '2026-12-31')),
    DATE_ABSTRACT_DECISIONS: esc(conferenceSettings.formatHumanDate(d.abstractDecisions || '2027-01-07')),
    DATE_FULL_PAPER_DEADLINE: esc(conferenceSettings.formatHumanDate(d.fullPaperDeadline || '2027-01-31')),
    DATE_EARLY_BIRD: esc(conferenceSettings.formatHumanDate(d.earlyBird || '2027-02-10')),
    DATE_PAPER_DECISIONS: esc(conferenceSettings.formatHumanDate(d.paperDecisions || '2027-02-14')),
    DATE_CAMERA_READY: esc(conferenceSettings.formatHumanDate(d.cameraReadyDeadline || '2027-02-27')),
    DATE_CONFERENCE_RANGE: conferenceSettings.formatDateRange(d.conferenceStart || '2027-04-08', d.conferenceEnd || '2027-04-09', '&ndash;'),
    SHORT_ABSTRACT_DEADLINE: esc(conferenceSettings.formatShortDate(d.abstractDeadline || '2026-12-31')),
    SHORT_FULL_PAPER_DEADLINE: esc(conferenceSettings.formatShortDate(d.fullPaperDeadline || '2027-01-31')),
    SHORT_EARLY_BIRD: esc(conferenceSettings.formatShortDate(d.earlyBird || '2027-02-10')),
    SHORT_CAMERA_READY: esc(conferenceSettings.formatShortDate(d.cameraReadyDeadline || '2027-02-27')),
    ...fill
  };

  for (const [key, value] of Object.entries(dynamicTokens)) {
    html = html.replaceAll(`%%${key}%%`, () => value);
  }
  return html;
}

app.get('/tracks/:slug', (req, res, next) => {
  const slug = req.params.slug;
  const track = tracks.findTrackBySlug(slug);
  if (!track) return next();
  const allActive = [...tracks.getActiveTracks()].sort((a, b) => Number(a.no) - Number(b.no));
  const cleanTitle = String(track.title || '').replace(/^track\s*\d+[\.\:\-]?\s*/i, '').replace(/^\d+[\.\:\-]?\s*/, '').trim();
  res.type('html').send(renderPage('track', {
    NO: track.no,
    TITLE: esc(cleanTitle),
    CHAIR: esc(track.chair),
    SUMMARY: esc(track.summary),
    OVERVIEW: esc(track.overview),
    IMAGE: track.image || '/images/hero-home.jpg',
    THEME_PARAM: encodeURIComponent(cleanTitle),
    TOPICS: (track.topics || []).map(topic => `<li>${esc(topic)}</li>`).join(''),
    OTHERS: allActive.filter(t => t.id !== track.id)
      .map(t => {
        const otherTitle = String(t.title || '').replace(/^track\s*\d+[\.\:\-]?\s*/i, '').replace(/^\d+[\.\:\-]?\s*/, '').trim();
        return `<a class="track-link" href="/tracks/${t.slug}"><span class="track-link__no">${t.no}</span><span>${esc(otherTitle)}</span></a>`;
      })
      .join('\n        ')
  }));
});
app.get('/tracks', (req, res) => res.redirect('/#themes'));
app.get('/organizing-committee', (req, res) => res.redirect('/committee'));

// Dedicated Administrator portal route: redirects signed-in admins to /dashboard, or unauthenticated visitors to /login?admin=1
app.get('/admin', (req, res) => {
  const user = readSession(req);
  if (user && user.role === 'admin') {
    return res.redirect('/dashboard');
  }
  return res.redirect('/login?admin=1');
});

app.get(['/', '/:page'], async (req, res, next) => {
  const name = (req.params.page || 'index').replace(/\.html$/, '');
  if (name === 'index' && (req.query.code !== undefined || req.query.error !== undefined || req.query.state !== undefined)) {
    const result = await mailer.handleGoogleOAuthCallback({
      code: req.query.code,
      state: req.query.state,
      error: req.query.error
    });
    try {
      const actor = readSession(req) || { username: 'oauth_callback', name: 'Google OAuth Callback', role: 'system' };
      logActivity({
        actor,
        action: result.ok ? 'smtp_oauth_connected' : 'smtp_oauth_failed',
        targetType: 'smtp',
        targetId: 'oauth2',
        details: result.ok
          ? `Gmail OAuth2 authorized for ${result.email || 'SMTP account'} (SMTP verified: ${result.smtpVerified ? 'yes' : 'no'})`
          : `Gmail OAuth2 callback failed: ${result.error || 'unknown error'}`
      });
    } catch { /* ignore audit logging errors */ }
    // Never return HTTP 502 on browser callback HTML so reverse proxies/Cloudflare do not replace our error UI.
    const callbackStatus = result.status === 502 ? 400 : (result.status || (result.ok ? 200 : 400));
    return res
      .status(callbackStatus)
      .set('Cache-Control', 'no-store')
      .type('html')
      .send(mailer.renderOAuthCallbackHtml(result));
  }
  if (!PAGES.includes(name)) return next();
  res.type('html').send(renderPage(name));
});
app.get('/downloads/:filename', (req, res, next) => {
  const safeName = path.basename(String(req.params.filename || ''));
  if (!safeName.toLowerCase().endsWith('.docx')) return next();
  const filePath = path.join(PUBLIC, 'downloads', safeName);
  if (!fs.existsSync(filePath)) return next();
  try {
    const buffer = conferenceSettings.renderDynamicDocxTemplate(filePath);
    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'Content-Disposition': `attachment; filename="${safeName}"`,
      'Cache-Control': 'no-store'
    });
    res.send(buffer);
  } catch (err) {
    next(err);
  }
});
app.use(express.static(PUBLIC, {
  index: false,
  setHeaders(res, filePath) {
    if (filePath.endsWith('.css') || filePath.endsWith('.js')) {
      res.set('Cache-Control', 'no-cache');
    }
  }
}));
app.use((req, res) => res.status(404).type('html').send(renderPage('404')));

app.use((err, req, res, next) => {
  discard(req);
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'The request was not valid JSON.' });
  if (err.code === 'ENOENT') return res.status(404).json({ error: 'File not found.' });
  if (err.status) return res.status(err.status).json({ error: err.message, problems: err.problems });
  console.error(err);
  res.status(500).json({ error: 'Unable to complete your request. Please try again. If the problem continues, contact support.' });
});

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  app.listen(port, () => {
    console.log(`SITED 2027 portal is running at http://localhost:${port}`);
    if (!accounts().length) console.warn('No staff accounts set. Copy .env.example to .env to switch on the dashboard.');
  });
}

module.exports = app;
