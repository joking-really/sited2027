// Public contact inquiry endpoint & admin query listing.
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('../lib/store');
const { safeWriteJsonSync } = require('../lib/fsSafe');
const { text, isEmail, httpError } = require('../lib/validate');
const { readSession } = require('../lib/auth');
const { logActivity } = require('../lib/activityLogger');
const { createNotification } = require('../lib/notifications');
const mailer = require('../lib/mailer');

const router = express.Router();
const QUERIES_FILE = () => path.join(store.DATA_DIR, 'contact_queries.json');

const ALLOWED_CATEGORIES = [
  'Lost Submission ID / Correction in Submitted Paper',
  'Abstract / Full Paper Submission',
  'Peer Review & Decisions',
  'Registration & Fee Payment',
  'Invitation Letter & Visa',
  'Technical / Portal Support',
  'General Inquiry'
];

// Rate limiter: max 10 queries per 15 minutes per IP
const queryRateLimits = new Map();
const WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_WINDOW = 10;

function allowQueryFromIp(ip) {
  const now = Date.now();
  const entry = queryRateLimits.get(ip) || { count: 0, resetAt: now + WINDOW_MS };
  if (now > entry.resetAt) {
    entry.count = 1;
    entry.resetAt = now + WINDOW_MS;
    queryRateLimits.set(ip, entry);
    return true;
  }
  entry.count += 1;
  queryRateLimits.set(ip, entry);
  return entry.count <= MAX_PER_WINDOW;
}

setInterval(() => {
  const now = Date.now();
  for (const [ip, rec] of queryRateLimits.entries()) {
    if (now > rec.resetAt) queryRateLimits.delete(ip);
  }
}, 5 * 60 * 1000).unref();

function readQueries() {
  try {
    if (!fs.existsSync(QUERIES_FILE())) return [];
    const data = JSON.parse(fs.readFileSync(QUERIES_FILE(), 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch (err) {
    console.error('Error reading contact_queries.json:', err.message);
    return [];
  }
}

router.post('/contact/query', (req, res) => {
  const clientIp = req.ip || req.socket?.remoteAddress || '127.0.0.1';
  if (!allowQueryFromIp(clientIp)) {
    throw httpError(429, 'Too many inquiries submitted recently. Please wait a few minutes before trying again.');
  }

  const b = req.body || {};
  const name = text(b.name, 120);
  const email = text(b.email, 254).toLowerCase();
  const submissionId = text(b.submissionId, 40).toUpperCase();
  const rawCategory = text(b.category, 100);
  const category = ALLOWED_CATEGORIES.includes(rawCategory) ? rawCategory : rawCategory;
  const message = text(b.message, 3000);

  const problems = [];
  if (!name || name.length < 2) problems.push('Please enter your full name.');
  if (!isEmail(email)) problems.push('Please enter a valid email address.');
  if (!category) problems.push('Please select an inquiry category.');
  if (!message || message.length < 10) problems.push('Please describe your query in at least 10 characters.');
  if (problems.length) {
    throw httpError(400, problems[0], problems);
  }

  const id = `QRY-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const record = {
    id,
    name,
    email,
    submissionId: submissionId || '',
    category,
    message,
    createdAt: new Date().toISOString()
  };

  const list = readQueries();
  list.unshift(record);
  if (list.length > 2000) list.length = 2000;
  safeWriteJsonSync(QUERIES_FILE(), list);

  createNotification({
    recipient: 'admin',
    title: `Contact Query (${id}): ${category}`,
    message: `${name} (${email})${submissionId ? ` [Paper: ${submissionId}]` : ''}: ${message.slice(0, 120)}${message.length > 120 ? '...' : ''}`,
    link: '/dashboard?tab=queries',
    type: 'info'
  });

  logActivity({
    actor: { username: email, name, role: 'visitor' },
    action: 'contact_query_submitted',
    targetType: 'contact_query',
    targetId: id,
    details: `${category}${submissionId ? ` (${submissionId})` : ''}`
  });

  try {
    Promise.resolve(mailer.notifyContactQuery(record)).catch(err => {
      console.error('[contact] Query email error:', err?.message || err);
    });
  } catch (err) {
    console.error('[contact] Query email dispatch error:', err?.message || err);
  }

  res.status(201).json({
    ok: true,
    id,
    message: `Thank you, ${name}. Your query (${id}) has been sent to the SITED 2027 Secretariat.`
  });
});

router.get('/contact/queries', (req, res) => {
  const user = readSession(req);
  if (!user || user.role !== 'admin') {
    throw httpError(403, 'Administrator access required.');
  }
  res.json(readQueries());
});

module.exports = router;
