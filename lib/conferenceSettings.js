const fs = require('fs');
const path = require('path');
const { safeWriteJsonSync } = require('./fsSafe');
const { httpError } = require('./validate');

const DATA_DIR = path.resolve(__dirname, '..', process.env.DATA_DIR || 'data');
const SETTINGS_FILE = path.join(DATA_DIR, 'conference_settings.json');

const DEFAULT_SETTINGS = {
  conferenceName: 'SITED 2027',
  fullTitle: '1st International Conference on Science, Innovation, Technology, Engineering & Development',
  acronym: 'SITED 2027',
  organizer: 'Punjab Tianjin University of Technology (PTUT), Lahore, Pakistan',
  venue: 'Punjab Tianjin University of Technology, Main Campus, Township, Lahore',
  contactEmail: 'sited@ptut.edu.pk',
  contactPhone: '+92 42 9933 2438 (Ext. 304)',
  dates: {
    abstractDeadline: '2026-12-31',
    abstractDecisions: '2027-01-07',
    fullPaperDeadline: '2027-01-31',
    earlyBird: '2027-02-10',
    paperDecisions: '2027-02-14',
    cameraReadyDeadline: '2027-02-27',
    onsiteRegistration: '2027-04-08',
    conferenceStart: '2027-04-08',
    conferenceEnd: '2027-04-09'
  },
  updatedAt: new Date().toISOString()
};

function isValidDateStr(val) {
  if (typeof val !== 'string' || !val.trim()) return false;
  const trimmed = val.trim();
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && (d.getUTCMonth() + 1) === month && d.getUTCDate() === day;
}

const MONTHS_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parseYmd(ymd) {
  if (!ymd || typeof ymd !== 'string') return null;
  const m = ymd.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

function formatHumanDate(ymd) {
  const p = parseYmd(ymd);
  if (!p || p.month < 1 || p.month > 12) return String(ymd || '');
  return `${p.day} ${MONTHS_FULL[p.month - 1]} ${p.year}`;
}

function formatShortDate(ymd) {
  const p = parseYmd(ymd);
  if (!p || p.month < 1 || p.month > 12) return String(ymd || '');
  return `${p.day} ${MONTHS_SHORT[p.month - 1]} ${p.year}`;
}

function formatDateRange(startYmd, endYmd, separator = '–') {
  const s = parseYmd(startYmd);
  const e = parseYmd(endYmd);
  if (!s) return String(startYmd || '');
  if (!e || (s.year === e.year && s.month === e.month && s.day === e.day)) {
    return formatHumanDate(startYmd);
  }
  if (s.year === e.year && s.month === e.month) {
    return `${s.day}${separator}${e.day} ${MONTHS_FULL[s.month - 1]} ${s.year}`;
  }
  if (s.year === e.year) {
    return `${s.day} ${MONTHS_FULL[s.month - 1]} ${separator} ${e.day} ${MONTHS_FULL[e.month - 1]} ${s.year}`;
  }
  return `${formatHumanDate(startYmd)} ${separator} ${formatHumanDate(endYmd)}`;
}

function getSettings() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(SETTINGS_FILE)) {
    saveSettings(DEFAULT_SETTINGS);
    return DEFAULT_SETTINGS;
  }
  try {
    const raw = fs.readFileSync(SETTINGS_FILE, 'utf8');
    const data = JSON.parse(raw);
    return {
      ...DEFAULT_SETTINGS,
      ...data,
      dates: {
        ...DEFAULT_SETTINGS.dates,
        ...(data.dates || {})
      }
    };
  } catch (err) {
    console.error('Failed to read conference_settings.json:', err.message);
    return DEFAULT_SETTINGS;
  }
}

function saveSettings(settings) {
  safeWriteJsonSync(SETTINGS_FILE, settings);
}

function updateSettings(payload = {}, actor = null) {
  const current = getSettings();
  const nextDates = { ...current.dates };

  if (payload.dates && typeof payload.dates === 'object') {
    for (const [key, val] of Object.entries(payload.dates)) {
      if (val !== undefined && val !== null && String(val).trim() !== '') {
        const strVal = String(val).trim();
        if (!isValidDateStr(strVal)) {
          throw httpError(400, `Invalid date format for ${key}: "${strVal}". Expected YYYY-MM-DD format.`);
        }
        nextDates[key] = strVal;
      }
    }
  }

  const updated = {
    ...current,
    conferenceName: payload.conferenceName ? String(payload.conferenceName).trim() : current.conferenceName,
    fullTitle: payload.fullTitle ? String(payload.fullTitle).trim() : current.fullTitle,
    acronym: payload.acronym ? String(payload.acronym).trim() : current.acronym,
    organizer: payload.organizer ? String(payload.organizer).trim() : current.organizer,
    venue: payload.venue ? String(payload.venue).trim() : current.venue,
    contactEmail: payload.contactEmail ? String(payload.contactEmail).trim() : current.contactEmail,
    contactPhone: payload.contactPhone ? String(payload.contactPhone).trim() : current.contactPhone,
    dates: nextDates,
    updatedAt: new Date().toISOString(),
    updatedBy: actor ? (actor.username || actor.name || 'admin') : current.updatedBy
  };

  saveSettings(updated);
  return updated;
}

const AdmZip = require('adm-zip');

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function renderDynamicDocxTemplate(filePath) {
  const settings = getSettings();
  const d = settings.dates || {};
  const confRange = formatDateRange(d.conferenceStart || '2027-04-08', d.conferenceEnd || '2027-04-09', '–');
  const replacementMap = new Map([
    ['8–9 April 2027', confRange],
    ['18–20 March 2027', confRange],
    ['31 December 2026', formatHumanDate(d.abstractDeadline || '2026-12-31')],
    ['7 January 2027', formatHumanDate(d.abstractDecisions || '2027-01-07')],
    ['31 January 2027', formatHumanDate(d.fullPaperDeadline || '2027-01-31')],
    ['10 February 2027', formatHumanDate(d.earlyBird || '2027-02-10')],
    ['14 February 2027', formatHumanDate(d.paperDecisions || '2027-02-14')],
    ['27 February 2027', formatHumanDate(d.cameraReadyDeadline || '2027-02-27')],
    ['9 April 2027', formatHumanDate(d.conferenceEnd || '2027-04-09')],
    ['8 April 2027', formatHumanDate(d.onsiteRegistration || d.conferenceStart || '2027-04-08')]
  ]);

  if (settings.conferenceName && settings.conferenceName !== 'SITED 2027') {
    replacementMap.set('SITED 2027', settings.conferenceName);
  }

  const escapeRegex = str => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(
    [...replacementMap.keys()].sort((a, b) => b.length - a.length).map(escapeRegex).join('|'),
    'g'
  );

  const zip = new AdmZip(filePath);
  for (const entry of zip.getEntries()) {
    if (entry.name.endsWith('.xml')) {
      const xml = entry.getData().toString('utf8');
      const nextXml = xml.replace(pattern, match => {
        const liveValue = replacementMap.get(match);
        return liveValue && liveValue !== match ? escapeXml(liveValue) : match;
      });
      if (nextXml !== xml) {
        zip.updateFile(entry.entryName, Buffer.from(nextXml, 'utf8'));
      }
    }
  }
  return zip.toBuffer();
}

module.exports = {
  getSettings,
  updateSettings,
  isValidDateStr,
  formatHumanDate,
  formatShortDate,
  formatDateRange,
  renderDynamicDocxTemplate,
  DEFAULT_SETTINGS
};
