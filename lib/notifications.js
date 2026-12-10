const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { safeWriteJsonSync } = require('./fsSafe');
const { isEmail } = require('./validate');
const users = require('./users');
const tracks = require('./tracks');
const conferenceSettings = require('./conferenceSettings');
const mailer = require('./mailer');

function getFile() {
  const dataDir = path.resolve(__dirname, '..', process.env.DATA_DIR || 'data');
  return path.join(dataDir, 'notifications.json');
}

function all() {
  const file = getFile();
  try {
    if (!fs.existsSync(file)) return [];
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    console.error('Error reading notifications.json:', err.message);
    return [];
  }
}

function saveAll(list) {
  safeWriteJsonSync(getFile(), list);
}

function isSyntheticTestAccount(username, email) {
  const u = String(username || '').trim();
  const em = String(email || '').trim().toLowerCase();
  if (/^(reg_|audit_|testauthor_|test_|rev_test_|unauth_|adm_|admin_rev_|admin_reviewer_|legit_|public_reviewer_|reviewer_\d+)/i.test(u)) {
    return true;
  }
  if (/@(?:example\.com|example\.edu\.pk|test\.edu\.pk)$/i.test(em) && /^(reg_|audit_|test|reviewer_)/i.test(u)) {
    return true;
  }
  return false;
}

function normalizeTrackName(str) {
  return String(str || '')
    .trim()
    .toLowerCase()
    .replace(/^(?:track\s*)?\d+[\.\:\-]?\s*/i, '')
    .trim();
}

function trackTitlesMatch(a, b) {
  if (!a || !b) return false;
  const al = String(a).trim().toLowerCase();
  const bl = String(b).trim().toLowerCase();
  if (al === bl || al.includes(bl) || bl.includes(al)) return true;
  const an = normalizeTrackName(a);
  const bn = normalizeTrackName(b);
  return Boolean(an && bn && (an === bn || an.includes(bn) || bn.includes(an)));
}

function findAdminEmails() {
  const emails = new Set();
  const cfg = mailer.getEffectiveConfig();
  if (cfg.adminEmail) {
    for (const part of cfg.adminEmail.split(',')) {
      const addr = part.trim().toLowerCase();
      if (isEmail(addr)) emails.add(addr);
    }
  }

  for (const u of users.getUsers()) {
    if (u.role !== 'admin' || u.active === false || u.approved === false) continue;
    if (isSyntheticTestAccount(u.username, u.email)) continue;
    if (u.email && isEmail(u.email)) emails.add(String(u.email).trim().toLowerCase());
  }

  if (emails.size === 0) {
    const contactEmail = String(conferenceSettings.getSettings().contactEmail || '').trim().toLowerCase();
    if (isEmail(contactEmail)) emails.add(contactEmail);
  }
  return [...emails];
}

function findTrackChairsForSubmission(submission) {
  const theme = submission?.theme || submission?.track;
  if (!theme) return [];

  const allTracks = tracks.getTracks();
  const matchedTrack =
    tracks.findTrackByTitle(theme) ||
    allTracks.find(t =>
      trackTitlesMatch(t.title, theme) ||
      trackTitlesMatch(t.slug, theme) ||
      (t.aliases && t.aliases.some(a => trackTitlesMatch(a, theme)))
    );

  const resolved = new Map();
  const addCandidate = u => {
    if (!u || u.active === false || u.approved === false) return;
    const key = String(u.username || u.email || '').trim().toLowerCase();
    if (!key) return;
    resolved.set(key, {
      username: u.username,
      name: u.name || u.username,
      email: u.email && isEmail(u.email) ? String(u.email).trim().toLowerCase() : ''
    });
  };

  if (matchedTrack?.chairUsername) {
    const chairUser = users.findUser(matchedTrack.chairUsername);
    if (chairUser) {
      addCandidate(chairUser);
    } else {
      resolved.set(matchedTrack.chairUsername.toLowerCase(), {
        username: matchedTrack.chairUsername,
        name: matchedTrack.chair || matchedTrack.chairUsername,
        email: ''
      });
    }
  }

  const allUsers = users.getUsers();
  for (const u of allUsers) {
    if (u.role !== 'track_chair' || u.active === false || u.approved === false) continue;
    if (isSyntheticTestAccount(u.username, u.email)) continue;
    const userTracks = u.tracks || (u.track ? [u.track] : []);
    const matchesByTrack = userTracks.some(ct => trackTitlesMatch(ct, theme));
    const matchesByName = matchedTrack?.chair && u.name &&
      u.name.trim().toLowerCase() === matchedTrack.chair.trim().toLowerCase();
    if (matchesByTrack || matchesByName) {
      addCandidate(u);
    }
  }

  return [...resolved.values()];
}

function resolveEmailsForRecipient(recipient, explicitEmail = null, explicitEmails = null) {
  const emails = new Set();
  const addEmail = raw => {
    if (!raw) return;
    for (const part of String(raw).split(',')) {
      const clean = part.trim().toLowerCase();
      if (isEmail(clean)) emails.add(clean);
    }
  };

  addEmail(explicitEmail);
  if (Array.isArray(explicitEmails)) {
    for (const item of explicitEmails) addEmail(item);
  }

  const target = String(recipient || '').trim();
  const low = target.toLowerCase();
  if (low === 'admin') {
    for (const adminAddr of findAdminEmails()) emails.add(adminAddr);
  } else if (isEmail(low)) {
    emails.add(low);
  } else if (target && low !== 'all') {
    const user = users.findUser(target);
    if (user?.email) addEmail(user.email);
  }

  return [...emails];
}

function createNotification({
  recipient,
  title,
  message,
  link = '',
  type = 'info',
  email = null,
  emails = null,
  sendEmail = true,
  emailSubject = null,
  details = null,
  submission = null
}) {
  if (!recipient || !title) return null;
  const list = all();
  const notif = {
    id: `notif_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    recipient: String(recipient).trim().toLowerCase(),
    title: String(title).trim(),
    message: String(message || '').trim(),
    link: String(link || '').trim(),
    type,
    read: false,
    createdAt: new Date().toISOString()
  };
  list.unshift(notif);
  if (list.length > 2000) list.length = 2000;
  saveAll(list);

  if (sendEmail !== false) {
    const targetEmails = resolveEmailsForRecipient(recipient, email, emails);
    if (targetEmails.length > 0) {
      mailer.queueNotificationEmail({
        to: targetEmails,
        subject: emailSubject,
        title: notif.title,
        message: notif.message,
        link: notif.link,
        type: notif.type,
        details,
        submission
      });
    }
  }

  return notif;
}

function notifyTrackChairsForSubmission(submission, { title, message, link = '', type = 'action', details = null } = {}) {
  const chairs = findTrackChairsForSubmission(submission);
  const created = [];
  for (const chair of chairs) {
    const recipient = chair.username || chair.email;
    if (!recipient) continue;
    const notif = createNotification({
      recipient,
      email: chair.email || null,
      title,
      message,
      link: link || `/dashboard?tab=submissions&id=${submission?.id || ''}`,
      type,
      details,
      submission
    });
    if (notif) created.push(notif);
  }
  return created;
}

function notifyAuthor(submission, { title, message, link = '/dashboard', type = 'info', details = null, extraEmail = null } = {}) {
  const authorRecipient = submission?.authorUsername || submission?.contact?.email || extraEmail;
  if (!authorRecipient) return null;

  const emails = [];
  if (submission?.contact?.email) emails.push(submission.contact.email);
  if (extraEmail) emails.push(extraEmail);
  if (submission?.authorUsername) {
    const u = users.findUser(submission.authorUsername);
    if (u?.email) emails.push(u.email);
  }

  return createNotification({
    recipient: authorRecipient,
    emails,
    title,
    message,
    link,
    type,
    details,
    submission
  });
}

function getNotificationsForUser(user) {
  if (!user) return [];
  const username = String(user.username || '').toLowerCase();
  const role = String(user.role || '').toLowerCase();
  const email = String(user.email || '').toLowerCase();
  const list = all();

  return list.filter(n => {
    const r = n.recipient.toLowerCase();
    return r === username || r === role || (email && r === email) || r === 'all';
  });
}

function markAsRead(id, user) {
  const list = all();
  const notif = list.find(n => n.id === id);
  if (!notif) return false;
  notif.read = true;
  saveAll(list);
  return true;
}

function markAllAsRead(user) {
  if (!user) return 0;
  const username = String(user.username || '').toLowerCase();
  const role = String(user.role || '').toLowerCase();
  const email = String(user.email || '').toLowerCase();
  const list = all();
  let count = 0;

  for (const n of list) {
    const r = n.recipient.toLowerCase();
    if (r === username || r === role || (email && r === email) || r === 'all') {
      if (!n.read) {
        n.read = true;
        count++;
      }
    }
  }
  if (count > 0) saveAll(list);
  return count;
}

module.exports = {
  all,
  createNotification,
  notifyTrackChairsForSubmission,
  notifyAuthor,
  findTrackChairsForSubmission,
  findAdminEmails,
  resolveEmailsForRecipient,
  getNotificationsForUser,
  markAsRead,
  markAllAsRead
};
