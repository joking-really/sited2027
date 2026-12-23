// Main Express application entry point & dynamic HTML page renderer.
// Changes: Added production in-memory HTML template caching (readPublicTemplate) before dynamic token/track-card substitution.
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
const committee = require('./lib/committee');
const conferenceSettings = require('./lib/conferenceSettings');
const siteContent = require('./lib/siteContent');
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
app.use('/api/staff/site-content', express.json({ limit: '512kb' }));
app.use(express.json({ limit: '50kb' }));

app.use('/api', require('./routes/submissions'));
app.use('/api', require('./routes/contact'));
app.use('/api/auth', require('./routes/auth'));
app.use('/api/staff', require('./routes/staff'));
app.use('/api/chatbot/admin', require('./routes/chatbotAdmin'));
app.use('/api/chatbot', require('./routes/chatbot'));
app.get('/api/committee', (req, res) => res.json(committee.getActiveCommittee()));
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

function committeeInitials(name) {
  const cleaned = String(name || '').replace(/^(?:prof\.?|dr\.?|engr\.?|mr\.?|ms\.?|mrs\.?)\s+/gi, '').trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (!parts.length) return 'OC';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function committeeCards() {
  const active = committee.getActiveCommittee();
  if (!active.length) {
    return '<p class="muted">Organizing committee details will be announced soon.</p>';
  }
  const featured = active.filter(m => m.featured);
  const members = active.filter(m => !m.featured);

  const featuredHtml = featured.map(m => {
    const photoHtml = m.photo
      ? `<img src="${esc(m.photo)}" alt="${esc(m.name)}" class="vc-card__photo" loading="lazy">`
      : `<div class="vc-card__initials" aria-hidden="true">${esc(committeeInitials(m.name))}</div>`;
    return `<div class="vc-card">
          <div class="vc-card__photo-wrap">
            ${photoHtml}
          </div>
          <div class="vc-card__content">
            <span class="vc-card__badge">${esc(m.badge || 'Patron-in-Chief')}</span>
            <h3 class="vc-card__name">${esc(m.name)}</h3>
            ${m.role ? `<p class="vc-card__title">${esc(m.role)}</p>` : ''}
            ${m.quote ? `<blockquote class="vc-card__quote">&ldquo;${esc(m.quote)}&rdquo;</blockquote>` : ''}
            ${m.credentials ? `<p class="vc-card__credentials">${esc(m.credentials)}</p>` : ''}
          </div>
        </div>`;
  }).join('\n        ');

  const membersHtml = members.length
    ? `<div class="committee-grid">
${members.map(m => {
        const photoHtml = m.photo
          ? `<img src="${esc(m.photo)}" alt="${esc(m.name)}" class="committee-card__photo" loading="lazy">`
          : `<div class="committee-card__initials" aria-hidden="true">${esc(committeeInitials(m.name))}</div>`;
        const badgeCls = m.badgeStyle === 'chair' ? 'committee-card__badge committee-card__badge--chair' : 'committee-card__badge';
        return `          <article class="committee-card">
            <div class="committee-card__photo-wrap">
              ${photoHtml}
            </div>
            <div class="committee-card__badge-wrap">
              <span class="${badgeCls}">${esc(m.badge || 'Member')}</span>
            </div>
            <h3 class="committee-card__name">${esc(m.name)}</h3>
            ${(m.role || m.department) ? `<div class="committee-card__affiliation">
              ${m.role ? `<p class="committee-card__role">${esc(m.role)}</p>` : ''}
              ${m.department ? `<p class="committee-card__dept">${esc(m.department)}</p>` : ''}
            </div>` : ''}
            ${m.trackTitle ? `<div class="committee-card__track">
              <span class="committee-card__badge committee-card__badge--chair">Track Chair</span>
              <p class="committee-card__dept committee-card__track-name">${esc(m.trackTitle)}</p>
            </div>` : ''}
          </article>`;
      }).join('\n')}
        </div>`
    : '';

  return [featuredHtml, membersHtml].filter(Boolean).join('\n\n        ');
}

function safeHref(url, fallback = '#') {
  const raw = String(url || '').trim();
  if (!raw) return fallback;
  if (raw.startsWith('/') || raw.startsWith('#')) return raw;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:' || parsed.protocol === 'tel:') {
      return raw;
    }
  } catch { /* ignore */ }
  return fallback;
}

function formatHeroLeadHtml(raw) {
  const escaped = esc(raw || '1st International Conference on');
  return escaped.replace(/^(\d+)(st|nd|rd|th)\b/i, '$1<sup>$2</sup>');
}

function replaceSiteBlock(html, blockName, replacementHtml) {
  const startTag = `<!-- @site:${blockName}:start -->`;
  const endTag = `<!-- @site:${blockName}:end -->`;
  const startIdx = html.indexOf(startTag);
  if (startIdx === -1) return html;
  const endIdx = html.indexOf(endTag, startIdx + startTag.length);
  if (endIdx === -1) return html;
  return html.slice(0, startIdx) + replacementHtml + html.slice(endIdx + endTag.length);
}

function linkifyText(raw) {
  const str = String(raw || '');
  const parts = str.split(/(https?:\/\/[^\s<]+|visa\.nadra\.gov\.pk)/gi);
  return parts.map(part => {
    if (/^https?:\/\//i.test(part)) {
      const href = safeHref(part, '');
      const display = part.replace(/^https?:\/\//i, '');
      return href ? `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(display)}</a>` : esc(part);
    }
    if (/^visa\.nadra\.gov\.pk$/i.test(part)) {
      return `<a href="https://visa.nadra.gov.pk" target="_blank" rel="noopener">${esc(part)}</a>`;
    }
    return esc(part);
  }).join('');
}

function renderSiteBlocks(html, sc, d) {
  const g = sc.general || {};
  const home = sc.home || {};
  const fees = sc.fees || {};
  const gl = sc.guidelines || {};
  const vn = sc.venue || {};
  const ct = sc.contact || {};

  // Hero title lines
  const heroLines = (g.heroTitleLines || ['Science, Innovation,', 'Technology, Engineering', 'and Development'])
    .map(line => `<span class="hero__title-line">${esc(line)}</span>`)
    .join('\n            ');
  html = replaceSiteBlock(html, 'hero-title', heroLines);

  // Home page blocks
  html = replaceSiteBlock(html, 'home-about',
    (home.aboutParagraphs || []).map(p => `<p>${esc(p)}</p>`).join('\n            '));
  html = replaceSiteBlock(html, 'home-contributions',
    (home.contributionsList || []).map(item => `<li>${esc(item)}</li>`).join('\n              '));
  const feeCats = fees.categories || {};
  const feeOrder = ['local-author', 'local-student', 'international-author', 'international-student'];
  html = replaceSiteBlock(html, 'home-fees', feeOrder.map(key => {
    const f = feeCats[key] || {};
    return `<div class="fee-tile">
            <div class="fee-tile__who">${esc(f.label || key)}</div>
            <div class="fee-tile__amount">${esc(f.amount || '')}</div>
          </div>`;
  }).join('\n          '));

  // Dates & fees page blocks
  html = replaceSiteBlock(html, 'dates-fees-table', feeOrder.map(key => {
    const f = feeCats[key] || {};
    return `                <tr>
                  <td>${esc(f.label || key)}</td>
                  <td><strong>${esc(f.amount || '')}</strong></td>
                </tr>`;
  }).join('\n'));
  html = replaceSiteBlock(html, 'dates-fees-notes',
    (fees.registrationNotes || []).map(n => `              <li>${esc(n)}</li>`).join('\n'));

  // Submit page fee summary sidebar
  html = replaceSiteBlock(html, 'submit-fees', feeOrder.map((key, idx) => {
    const f = feeCats[key] || {};
    const labelTitle = String(f.label || key).replace(/\b\w/g, c => c.toUpperCase());
    return `                <li class="fee-summary-item${idx === 0 ? ' is-active' : ''}" data-fee-key="${esc(key)}">
                  <span>${esc(labelTitle)}</span>
                  <strong>${esc(f.amount || '')}</strong>
                </li>`;
  }).join('\n'));

  // Guidelines page blocks
  html = replaceSiteBlock(html, 'guidelines-hero',
    `<h1>${esc(gl.heroTitle || 'Call for papers')}</h1>\n      <p>${esc(gl.heroSubtitle || '')}</p>`);
  html = replaceSiteBlock(html, 'guidelines-templates',
    `<p>${esc(gl.templatesIntro || '')}</p>`);
  html = replaceSiteBlock(html, 'guidelines-naming',
    `<p>File names: <span class="naming">${esc(gl.fileExamplePrimary || 'Theme_Surname_Abstract.docx')}</span>, e.g. <span class="naming">${esc(gl.fileExampleSecondary || '7_Khan_Abstract.docx')}</span>.</p>`);
  const stageDeadlines = {
    abstractDeadline: '%%SHORT_ABSTRACT_DEADLINE%%',
    fullPaperDeadline: '%%SHORT_FULL_PAPER_DEADLINE%%',
    cameraReadyDeadline: '%%SHORT_CAMERA_READY%%'
  };
  html = replaceSiteBlock(html, 'guidelines-stages', (gl.stages || []).map(st => {
    const dl = st.deadlineText || stageDeadlines[st.deadlineKey] || '';
    return `              <tr><td><strong>${esc(st.stage)}</strong></td><td>${esc(st.submit)}</td><td>${esc(dl)}</td></tr>`;
  }).join('\n'));
  html = replaceSiteBlock(html, 'guidelines-abstract',
    (gl.abstractRules || []).map(r => `          <li>${esc(r)}</li>`).join('\n'));
  html = replaceSiteBlock(html, 'guidelines-fullpaper', (gl.fullPaperSpecs || []).map(sp =>
    `              <tr><th scope="row">${esc(sp.label)}</th><td>${esc(sp.value)}</td></tr>`).join('\n'));
  html = replaceSiteBlock(html, 'guidelines-review', (gl.reviewPolicy || []).map(item => {
    const isTurnitin = /turnitin/i.test(item);
    let rendered = esc(item).replace(/(18% or less|5% or less)/gi, '<strong>$1</strong>');
    return `          <li${isTurnitin ? ' id="ethics"' : ''}>${rendered}</li>`;
  }).join('\n'));
  html = replaceSiteBlock(html, 'guidelines-checklist', (gl.checklist || []).map(c =>
    `          <li><label><input type="checkbox"> ${esc(c)}</label></li>`).join('\n'));

  // Venue page blocks
  html = replaceSiteBlock(html, 'venue-hero',
    `<h1>${esc(vn.heroTitle || 'Venue & travel')}</h1>\n        <p>${esc(vn.heroLocation || 'Lahore, Pakistan')} &middot; %%DATE_CONFERENCE_RANGE%%</p>`);
  html = replaceSiteBlock(html, 'venue-facts', `        <div class="fact"><svg class="icon">
            <use href="#i-calendar" />
          </svg>
          <div><strong>%%DATE_CONFERENCE_RANGE%%</strong><span>${esc(vn.factsDurationLabel || 'Two days')}</span></div>
        </div>
        <div class="fact"><svg class="icon">
            <use href="#i-sun" />
          </svg>
          <div><strong>${esc(vn.weatherTemp || '20–32°C')}</strong><span>${esc(vn.weatherLabel || 'Typical April weather')}</span></div>
        </div>

        <div class="fact"><svg class="icon">
            <use href="#i-monitor" />
          </svg>
          <div><strong>${esc(vn.modeValue || 'Hybrid')}</strong><span>${esc(vn.modeLabel || 'Online option')}</span></div>
        </div>`);
  html = replaceSiteBlock(html, 'venue-host', `          <article class="card venue-card">
            <iframe class="map-frame" title="Map of ${esc(vn.hostName || 'Conference Venue')}" loading="lazy"
              referrerpolicy="no-referrer-when-downgrade"
              src="${esc(safeHref(vn.mapEmbedUrl, 'https://maps.google.com/maps?q=Punjab%20Tianjin%20University%20of%20Technology%2C%20Sector%20C-II%2C%20Township%2C%20Lahore&z=16&output=embed'))}"></iframe>
            <div class="venue-card__body">
              <span class="tag"><svg class="icon">
                  <use href="#i-pin" />
                </svg>${esc(vn.hostTag || 'Host venue')}</span>
              <h3>${esc(vn.hostName || 'Punjab Tianjin University of Technology')}</h3>
              <p class="muted">${esc(vn.hostAddress || '')}</p>
              <a class="link-arrow" href="${esc(safeHref(vn.directionsUrl, 'https://maps.google.com'))}"
                target="_blank" rel="noopener">Directions</a>
            </div>
          </article>`);
  html = replaceSiteBlock(html, 'venue-routes', (vn.routes || []).map(rt => {
    const allowedIcons = new Set(['plane', 'car', 'train', 'map', 'pin', 'globe']);
    const iconName = allowedIcons.has(rt.icon) ? rt.icon : 'map';
    return `          <div class="route"><svg class="icon">
              <use href="#i-${iconName}" />
            </svg>
            <h3>${esc(rt.title)}</h3>
            <p>${esc(rt.description)}</p>
          </div>`;
  }).join('\n'));
  const accomCards = (vn.accommodations || []).map(ac => `          <div class="card card--flat stay-card">
            <h3><svg class="icon">
                <use href="#i-building" />
              </svg>${esc(ac.name)}</h3>
            <p class="muted">${esc(ac.details)}</p>
          </div>`).join('\n');
  const noteTextHtml = esc(vn.accommodationNoteText || '').replace(/\bsecretariat\b/i, '<a href="/contact">$&</a>');
  const stayNote = `          <div class="note-card stay-card">
            <h3><svg class="icon">
                <use href="#i-clock" />
              </svg>${esc(vn.accommodationNoteTitle || 'Book early')}</h3>
            <p>${noteTextHtml}</p>
          </div>`;
  html = replaceSiteBlock(html, 'venue-stay', [accomCards, stayNote].filter(Boolean).join('\n'));
  html = replaceSiteBlock(html, 'venue-visa',
    (vn.visaItems || []).map(item => `            <li>${linkifyText(item)}</li>`).join('\n'));
  html = replaceSiteBlock(html, 'venue-explore', (vn.sights || []).map(sg => `          <div class="sight">
            <h3>${esc(sg.name)}</h3>
            <p>${esc(sg.description)}</p>
          </div>`).join('\n'));

  // Contact page blocks
  const addrHtml = (ct.addressLines || []).map(l => esc(l)).join('<br>\n            ');
  const phoneDigits = String(ct.phoneDisplay || '+92 42 9933 2438').replace(/[^\d+]/g, '');
  html = replaceSiteBlock(html, 'contact-secretariat', `        <div class="card secretariat">
          <h2>${esc(ct.secretariatTitle || 'SITED Secretariat')}</h2>
          <address>
            ${addrHtml}
          </address>
          <dl>
            <dt>Phone</dt>
            <dd><a href="tel:${esc(phoneDigits)}">${esc(ct.phoneDisplay || '+92 42 9933 2438')}</a> ${esc(ct.phoneExt || '')}</dd>
            <dt>Email</dt>
            <dd>${esc(ct.email || g.contactEmail || 'sited@ptut.edu.pk')}</dd>
          </dl>
          <a class="btn btn--primary" href="/tracker">Track a paper</a>
        </div>
        <iframe class="map-frame map-frame--tall" title="Map of ${esc(vn.hostName || 'Conference Venue')}" loading="lazy"
          referrerpolicy="no-referrer-when-downgrade"
          src="${esc(safeHref(ct.mapEmbedUrl || vn.mapEmbedUrl))}"></iframe>`);

  html = replaceSiteBlock(html, 'contact-organisers', (ct.organisers || []).map(o => {
    const mailHref = o.mailtoEmail || o.email;
    const linkHtml = o.linkUrl && o.linkLabel
      ? `\n            <a class="contact-line" href="${esc(safeHref(o.linkUrl))}" target="_blank"\n              rel="noopener noreferrer"><svg class="icon">\n                <use href="#i-globe" />\n              </svg>${esc(o.linkLabel)}</a>`
      : '';
    const phoneHtml = o.phone
      ? `\n            <a class="contact-line" href="tel:${esc(String(o.phone).split(',')[0].replace(/[^\d+]/g, ''))}"><svg class="icon">\n                <use href="#i-phone" />\n              </svg>${esc(o.phone)}</a>`
      : '';
    const affilHtml = esc(o.affiliation).replace('Associate Professor &amp; Chairperson', 'Associate Professor & Chairperson');
    return `          <article class="card card--hover contact-card">
            <h3>${esc(o.name)}</h3>
            <p class="person__role">${esc(o.role)}</p>
            <p class="muted">${affilHtml}</p>${o.note ? `\n            <p class="small muted" style="margin-top:0.25rem;">${esc(o.note)}</p>` : ''}${o.email ? `\n            <a class="contact-line" href="mailto:${esc(mailHref)}"><svg class="icon">\n                <use href="#i-mail" />\n              </svg>${esc(o.email)}</a>` : ''}${linkHtml}${phoneHtml}
          </article>`;
  }).join('\n'));

  return html;
}

// Pages share one header, footer and <head> block, stitched in here so each page stays short.
const _templateCache = new Map();
function readPublicTemplate(file) {
  const fullPath = path.join(PUBLIC, file);
  if (process.env.NODE_ENV === 'production' && _templateCache.has(fullPath)) {
    return _templateCache.get(fullPath);
  }
  const content = fs.readFileSync(fullPath, 'utf8');
  if (process.env.NODE_ENV === 'production') {
    _templateCache.set(fullPath, content);
  }
  return content;
}

function renderPage(name, fill = {}) {
  const read = readPublicTemplate;
  let html = read(`${name}.html`)
    .replace('<!-- @head -->', read('partials/head.html'))
    .replace('<!-- @header -->', read('partials/header.html'))
    .replace('<!-- @footer -->', read('partials/footer.html'))
    .replace('<!-- @committee-members -->', committeeCards())
    .replace('<!-- @track-cards -->', trackCards());

  const sc = siteContent.getSiteContent();
  const settings = conferenceSettings.getSettings();
  const d = sc.dates || settings.dates || {};
  const g = sc.general || {};
  const home = sc.home || {};
  const gl = sc.guidelines || {};
  const vn = sc.venue || {};
  const ct = sc.contact || {};

  html = renderSiteBlocks(html, sc, d);

  const contactPhoneDisplay = ct.phoneDisplay || '+92 42 9933 2438';
  const contactPhoneHref = contactPhoneDisplay.replace(/[^\d+]/g, '');
  const creditLinkUrl = safeHref(g.footerCreditLinkUrl || 'https://astc.ptut.edu.pk');

  const dynamicTokens = {
    CONFERENCE_NAME: esc(g.conferenceName || settings.conferenceName || 'SITED 2027'),
    CONFERENCE_FULL_TITLE: esc(g.fullTitle || settings.fullTitle || '1st International Conference on Science, Innovation, Technology, Engineering and Development'),
    CONFERENCE_VENUE: esc(g.venue || settings.venue || 'Punjab Tianjin University of Technology, Lahore'),
    SHORT_LOCATION: esc(g.shortLocation || 'PTUT Lahore'),
    HERO_LEAD_HTML: formatHeroLeadHtml(g.heroLead || '1st International Conference on'),
    CONTACT_EMAIL: esc(ct.email || g.contactEmail || settings.contactEmail || 'sited@ptut.edu.pk'),
    CONTACT_PHONE_DISPLAY: esc(contactPhoneDisplay),
    CONTACT_PHONE_HREF: esc(contactPhoneHref),
    FOOTER_PHONE_EXT: esc(ct.footerPhoneExt || '(Ext. 304)'),
    FOOTER_ADDRESS: esc(ct.footerAddress || 'Punjab Tianjin University of Technology, Civil Defence Road, Block 1, Sector C-II, Township, Lahore 54770'),
    FOOTER_COPYRIGHT: esc(g.footerCopyright || '© 2026 Punjab Tianjin University of Technology, Lahore.'),
    FOOTER_CREDIT_HTML: `<b>${esc(g.footerCreditText || 'Developed and maintained by Academic Support and Training Center.')} <a href="${esc(creditLinkUrl)}">${esc(g.footerCreditLinkLabel || '(ASTC)')}</a></b>`,
    DEADLINE_NOTE: esc(d.deadlineNote || 'All deadlines close at 23:59 PKT (UTC+5).'),
    HOME_ABOUT_HEADING: esc(home.aboutHeading || 'About the conference'),
    HOME_CONTRIBUTIONS_HEADING: esc(home.contributionsHeading || 'Contributions invited'),
    HOME_CONTRIBUTIONS_NOTE: esc(home.contributionsNote || 'Submissions are in English and follow three stages: abstract, full paper and camera-ready paper.'),
    HOME_TIMELINE_HEADING: esc(home.timelineHeading || 'Submission timeline'),
    HOME_TRACKS_HEADING: esc(home.tracksHeading || 'Conference Tracks'),
    HOME_TRACKS_SUBHEADING: esc(home.tracksSubheading || 'Select a track to view its full scope, topics, and chair details.'),
    HOME_FEES_HEADING: esc(home.feesHeading || 'Registration fees'),
    HOME_FEES_SUBHEADING: esc(home.feesSubheading || 'Per paper. At least one author registers by %%DATE_EARLY_BIRD%%.'),
    HOME_COMMITTEE_HEADING: esc(home.committeeHeading || 'Organizing Committee'),
    HOME_COMMITTEE_SUBHEADING: esc(home.committeeSubheading || 'Distinguished leadership and academic committee guiding SITED 2027.'),
    HOME_CTA_HEADING: esc(home.ctaHeading || 'Submit your abstract'),
    GUIDELINES_STAGES_FOOTNOTE: esc(gl.stagesFootnote || 'Deadlines: 23:59 PKT (UTC+5). English only. Maximum two papers per presenting author.'),
    VENUE_SECTION_HEADING: esc(vn.venueSectionHeading || 'Conference Venue'),
    VENUE_TRAVEL_HEADING: esc(vn.travelHeading || 'Getting here'),
    VENUE_STAY_HEADING: esc(vn.stayHeading || 'Accommodation'),
    VENUE_VISA_HEADING: esc(vn.visaHeading || 'Visas & invitation letters'),
    VENUE_EXPLORE_HEADING: esc(vn.exploreHeading || 'Around Lahore'),
    CONTACT_HERO_TITLE: esc(ct.heroTitle || 'Contact us'),
    CONTACT_HERO_SUBTITLE: esc(ct.heroSubtitle || 'Please include your Submission ID in all correspondence.'),
    CONTACT_ORGANISERS_HEADING: esc(ct.organisersHeading || 'Organizers'),
    CONTACT_ORGANIZERS_HEADING: esc(ct.organisersHeading || 'Organizers'),
    QUERY_SECTION_TITLE: esc(ct.querySectionTitle || 'Send Us a Query'),
    QUERY_SECTION_INTRO: esc(ct.querySectionIntro || 'Have a question, lost your Submission ID, or need to correct a submitted detail? Write to us below.'),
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

  // Run two passes so tokens embedded inside dynamic content (e.g. %%DATE_EARLY_BIRD%% in feesSubheading) resolve too.
  for (let pass = 0; pass < 2; pass++) {
    for (const [key, value] of Object.entries(dynamicTokens)) {
      html = html.replaceAll(`%%${key}%%`, () => value);
    }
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
