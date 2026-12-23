// Public contact inquiry endpoint & admin query management.
// Changes: Added opt-in query/status/category filtering and pagination on GET /api/contact/queries.
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('../lib/store');
const users = require('../lib/users');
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

const ALLOWED_STATUSES = ['open', 'in_progress', 'resolved', 'closed'];
const ALLOWED_PRIORITIES = ['normal', 'high', 'urgent'];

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

function normalizeQuery(raw) {
  const status = ALLOWED_STATUSES.includes(raw?.status) ? raw.status : 'open';
  const priority = ALLOWED_PRIORITIES.includes(raw?.priority) ? raw.priority : 'normal';
  return {
    id: String(raw?.id || ''),
    name: String(raw?.name || ''),
    email: String(raw?.email || ''),
    submissionId: String(raw?.submissionId || ''),
    category: String(raw?.category || 'General Inquiry'),
    message: String(raw?.message || ''),
    status,
    priority,
    adminNotes: String(raw?.adminNotes || ''),
    resolutionSummary: String(raw?.resolutionSummary || ''),
    replies: Array.isArray(raw?.replies) ? raw.replies : [],
    history: Array.isArray(raw?.history) ? raw.history : [],
    createdAt: raw?.createdAt || new Date().toISOString(),
    updatedAt: raw?.updatedAt || raw?.createdAt || new Date().toISOString(),
    resolvedAt: raw?.resolvedAt || null,
    resolvedBy: raw?.resolvedBy || null
  };
}

function readQueries() {
  try {
    if (!fs.existsSync(QUERIES_FILE())) return [];
    const data = JSON.parse(fs.readFileSync(QUERIES_FILE(), 'utf8'));
    return Array.isArray(data) ? data.map(normalizeQuery) : [];
  } catch (err) {
    console.error('Error reading contact_queries.json:', err.message);
    return [];
  }
}

function saveQueries(list) {
  safeWriteJsonSync(QUERIES_FILE(), list);
}

function requireAdmin(req) {
  const user = readSession(req);
  if (!user || user.role !== 'admin') {
    throw httpError(403, 'Administrator access required.');
  }
  return user;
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

  const nowIso = new Date().toISOString();
  const id = `QRY-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const record = normalizeQuery({
    id,
    name,
    email,
    submissionId: submissionId || '',
    category,
    message,
    status: 'open',
    priority: 'normal',
    adminNotes: '',
    resolutionSummary: '',
    replies: [],
    history: [
      {
        at: nowIso,
        by: email,
        byName: name,
        action: 'submitted',
        note: `Query submitted under "${category}"${submissionId ? ` for ${submissionId}` : ''}.`
      }
    ],
    createdAt: nowIso,
    updatedAt: nowIso
  });

  const list = readQueries();
  list.unshift(record);
  if (list.length > 2000) list.length = 2000;
  saveQueries(list);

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
  requireAdmin(req);
  let items = readQueries();
  const statusFilter = String(req.query.status || '').trim().toLowerCase();
  const categoryFilter = String(req.query.category || '').trim().toLowerCase();
  const q = String(req.query.q || '').trim().toLowerCase();

  if (statusFilter) {
    items = items.filter(item => String(item.status || 'open').toLowerCase() === statusFilter);
  }
  if (categoryFilter) {
    items = items.filter(item => String(item.category || '').toLowerCase() === categoryFilter);
  }
  if (q) {
    items = items.filter(item => {
      const hay = [item.id, item.name, item.email, item.subject, item.category, item.message].filter(Boolean).join(' ').toLowerCase();
      return hay.includes(q);
    });
  }

  const hasPage = req.query.page !== undefined || req.query.paginated === '1';
  if (!hasPage) return res.json(items);
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 25));
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(totalPages, Math.max(1, Number(req.query.page) || 1));
  const start = (page - 1) * limit;
  res.json({
    items: items.slice(start, start + limit),
    total,
    page,
    limit,
    totalPages
  });
});

router.get('/contact/queries/:id', (req, res) => {
  requireAdmin(req);
  const query = readQueries().find(q => q.id === String(req.params.id || '').trim());
  if (!query) throw httpError(404, 'Query not found.');
  res.json(query);
});

router.put('/contact/queries/:id', (req, res) => {
  const adminUser = requireAdmin(req);
  const list = readQueries();
  const targetId = String(req.params.id || '').trim();
  const idx = list.findIndex(q => q.id === targetId);
  if (idx === -1) throw httpError(404, 'Query not found.');

  const q = list[idx];
  const b = req.body || {};
  const changes = [];
  const nowIso = new Date().toISOString();

  if (b.status !== undefined) {
    const nextStatus = text(b.status, 30).toLowerCase();
    if (!ALLOWED_STATUSES.includes(nextStatus)) {
      throw httpError(400, 'Invalid query status. Allowed: open, in_progress, resolved, closed.');
    }
    if (nextStatus !== q.status) {
      changes.push(`Status changed from ${q.status} to ${nextStatus}`);
      q.status = nextStatus;
      if (nextStatus === 'resolved' || nextStatus === 'closed') {
        q.resolvedAt = nowIso;
        q.resolvedBy = adminUser.username;
      } else {
        q.resolvedAt = null;
        q.resolvedBy = null;
      }
    }
  }

  if (b.priority !== undefined) {
    const nextPriority = text(b.priority, 20).toLowerCase();
    if (!ALLOWED_PRIORITIES.includes(nextPriority)) {
      throw httpError(400, 'Invalid priority. Allowed: normal, high, urgent.');
    }
    if (nextPriority !== q.priority) {
      changes.push(`Priority set to ${nextPriority}`);
      q.priority = nextPriority;
    }
  }

  if (b.adminNotes !== undefined) {
    const notes = text(b.adminNotes, 4000);
    if (notes !== q.adminNotes) {
      q.adminNotes = notes;
      changes.push('Updated internal notes');
    }
  }

  if (b.resolutionSummary !== undefined) {
    const summary = text(b.resolutionSummary, 2000);
    if (summary !== q.resolutionSummary) {
      q.resolutionSummary = summary;
      changes.push('Updated resolution summary');
    }
  }

  q.updatedAt = nowIso;
  if (changes.length > 0) {
    q.history.push({
      at: nowIso,
      by: adminUser.username,
      byName: adminUser.name || adminUser.username,
      action: 'updated',
      note: changes.join('; ')
    });
  }

  list[idx] = q;
  saveQueries(list);

  logActivity({
    actor: adminUser,
    action: 'update_contact_query',
    targetType: 'contact_query',
    targetId: q.id,
    details: changes.join('; ') || `Updated query ${q.id}`
  });

  res.json({ ok: true, query: q });
});

router.post('/contact/queries/:id/reply', async (req, res, next) => {
  try {
    const adminUser = requireAdmin(req);
    const list = readQueries();
    const targetId = String(req.params.id || '').trim();
    const idx = list.findIndex(q => q.id === targetId);
    if (idx === -1) throw httpError(404, 'Query not found.');

    const q = list[idx];
    const b = req.body || {};
    const replyMessage = text(b.replyMessage || b.message, 4000);
    if (!replyMessage || replyMessage.length < 5) {
      throw httpError(400, 'Please enter a response message of at least 5 characters.');
    }

    let nextStatus = q.status;
    if (b.status !== undefined && String(b.status).trim() !== '') {
      const requestedStatus = text(b.status, 30).toLowerCase();
      if (!ALLOWED_STATUSES.includes(requestedStatus)) {
        throw httpError(400, 'Invalid query status.');
      }
      nextStatus = requestedStatus;
    } else if (q.status === 'open') {
      nextStatus = 'in_progress';
    }

    const nowIso = new Date().toISOString();
    let emailResult = { ok: false };
    try {
      emailResult = await mailer.notifyContactQueryReply({
        query: q,
        replyMessage,
        status: nextStatus,
        adminUser
      });
    } catch (err) {
      console.error('[contact] Reply email error:', err?.message || err);
    }

    const replyRecord = {
      id: `REP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      message: replyMessage,
      sentBy: adminUser.username,
      sentByName: adminUser.name || adminUser.username,
      sentAt: nowIso,
      emailed: Boolean(emailResult?.ok)
    };

    q.replies.push(replyRecord);
    if (nextStatus !== q.status) {
      q.status = nextStatus;
      if (nextStatus === 'resolved' || nextStatus === 'closed') {
        q.resolvedAt = nowIso;
        q.resolvedBy = adminUser.username;
      } else {
        q.resolvedAt = null;
        q.resolvedBy = null;
      }
    }
    if (!q.resolutionSummary && (nextStatus === 'resolved' || nextStatus === 'closed')) {
      q.resolutionSummary = replyMessage.slice(0, 500);
    }
    q.updatedAt = nowIso;
    q.history.push({
      at: nowIso,
      by: adminUser.username,
      byName: adminUser.name || adminUser.username,
      action: 'replied',
      note: `Sent response (${nextStatus})${replyRecord.emailed ? ' via email' : ''}: ${replyMessage.slice(0, 140)}${replyMessage.length > 140 ? '...' : ''}`
    });

    list[idx] = q;
    saveQueries(list);

    // Notify registered author/user in-portal if email matches an account
    try {
      const matchedUser = users.findUser(q.email);
      if (matchedUser) {
        createNotification({
          recipient: matchedUser.username,
          title: `Response to Your Query (${q.id})`,
          message: `Secretariat replied to your ${q.category} inquiry: ${replyMessage.slice(0, 120)}${replyMessage.length > 120 ? '...' : ''}`,
          link: '/dashboard',
          type: nextStatus === 'resolved' ? 'success' : 'info'
        });
      }
    } catch { /* ignore notification lookup errors */ }

    logActivity({
      actor: adminUser,
      action: 'reply_contact_query',
      targetType: 'contact_query',
      targetId: q.id,
      details: `Replied to ${q.email} (status: ${q.status})`
    });

    res.json({
      ok: true,
      query: q,
      reply: replyRecord,
      emailSent: replyRecord.emailed
    });
  } catch (err) {
    next(err);
  }
});

router.delete('/contact/queries/:id', (req, res) => {
  const adminUser = requireAdmin(req);
  const list = readQueries();
  const targetId = String(req.params.id || '').trim();
  const idx = list.findIndex(q => q.id === targetId);
  if (idx === -1) throw httpError(404, 'Query not found.');

  const [removed] = list.splice(idx, 1);
  saveQueries(list);

  logActivity({
    actor: adminUser,
    action: 'delete_contact_query',
    targetType: 'contact_query',
    targetId: removed.id,
    details: `Deleted query from ${removed.name} (${removed.email})`
  });

  res.json({ ok: true, id: removed.id });
});

module.exports = router;
