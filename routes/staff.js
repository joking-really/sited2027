// Complete Role-Based Conference & Paper Review Management System Staff APIs
// Supports Admin, Track Chair, Reviewer, and Author workflows.
// Changes: Mounted modular routes/staffReports.js, deferred syncSiteAndKb, added multi-track bidirectional sync & PUT /users/:username/tracks, added opt-in pagination, fixed Track 12/13 canonical counting, and enforced FORMAL_REVIEW_ELIGIBLE_STATUSES.
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const AdmZip = require('adm-zip');
const C = require('../lib/conference');
const store = require('../lib/store');
const { requireStaff, reviewerNames, trackChairNames, staffRateLimit, startSession } = require('../lib/auth');
const { UPLOAD_DIR, upload } = require('../lib/upload');
const { text, httpError, isEmail } = require('../lib/validate');
const users = require('../lib/users');
const tracks = require('../lib/tracks');
const committee = require('../lib/committee');
const { logActivity, getLogs } = require('../lib/activityLogger');
const { createNotification } = require('../lib/notifications');
const { generateBlindPdf } = require('../lib/pdfGenerator');
const trackReports = require('../lib/trackReports');
const {
  trackMatches,
  getUserTracks,
  canonicalTrackMatches,
  userMatchesAnyTrack
} = trackReports;
const conferenceSettings = require('../lib/conferenceSettings');
const siteContent = require('../lib/siteContent');
const knowledgeBase = require('../lib/ai/knowledgeBase');
const mailer = require('../lib/mailer');

const router = express.Router();
const admin = requireStaff('admin');
const reviewer = requireStaff('reviewer');
const trackChair = requireStaff('track_chair', 'admin');
const now = () => new Date().toISOString();

let _syncSiteTimer = null;
function syncSiteAndKb(actor) {
  if (_syncSiteTimer) clearTimeout(_syncSiteTimer);
  _syncSiteTimer = setTimeout(() => {
    _syncSiteTimer = null;
    try {
      siteContent.syncCollections(actor);
    } catch (err) {
      console.warn('[staff] Site content sync warning:', err?.message || err);
    }
    try {
      knowledgeBase.reindexCorePages();
    } catch (err) {
      console.warn('[staff] Knowledge base reindex warning:', err?.message || err);
    }
  }, 150);
  if (typeof _syncSiteTimer.unref === 'function') _syncSiteTimer.unref();
}

function paginateItems(items, query = {}) {
  const hasPage = query.page !== undefined || query.paginated === '1';
  if (!hasPage) return items;
  const limit = Math.min(200, Math.max(1, Number(query.limit) || 25));
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(totalPages, Math.max(1, Number(query.page) || 1));
  const start = (page - 1) * limit;
  return {
    items: items.slice(start, start + limit),
    total,
    page,
    limit,
    totalPages
  };
}

function dispatchEmail(fn, ...args) {
  try {
    Promise.resolve(fn(...args)).catch(err => {
      console.error('[staff] Email notification dispatch error:', err?.message || err);
    });
  } catch (err) {
    console.error('[staff] Email notification setup error:', err?.message || err);
  }
}

function adminView(s) {
  const safeReviews = (s.reviews || []).map(r => {
    if (r.approved === true) {
      return {
        ...r,
        comments: r.editedRemarks?.comments ?? r.comments,
        strengths: r.editedRemarks?.strengths ?? r.strengths,
        weaknesses: r.editedRemarks?.weaknesses ?? r.weaknesses
      };
    }
    const { authorComments, originalRemarks, editedRemarks, ...meta } = r;
    return {
      ...meta,
      comments: '[Pending Track Chair moderation]',
      strengths: '',
      weaknesses: '',
      approved: false
    };
  });
  const safeAssignments = (s.reviewerAssignments || []).map(a => {
    if (!a.formalReview || a.formalReview.approved === true) return a;
    const { authorComments, originalRemarks, editedRemarks, ...frMeta } = a.formalReview;
    return {
      ...a,
      formalReview: {
        ...frMeta,
        comments: '[Pending Track Chair moderation]',
        strengths: '',
        weaknesses: '',
        approved: false
      }
    };
  });
  const { aiAssessment: _aiAssessment, ...clean } = s;
  return {
    ...clean,
    reviews: safeReviews,
    reviewerAssignments: safeAssignments,
    ...C.STATUS[clean.status],
    fee: { ...clean.fee, ...C.FEES[clean.fee?.category || 'local-author'] }
  };
}

// Double-blind for reviewers: no names, emails, affiliations or original file names.
function reviewerView(s, username) {
  const paper = (s.files || []).filter(f => f.kind === 'paper-pdf' || f.kind === 'paper-docx' || f.kind === 'initial-pdf').at(-1);
  const paperPdf = (s.files || []).filter(f => f.kind === 'paper-pdf' || f.kind === 'initial-pdf').at(-1) || null;
  const paperDocx = (s.files || []).filter(f => f.kind === 'paper-docx' || f.kind === 'abstract').at(-1) || null;
  const abstractFile = (s.files || []).filter(f => f.kind === 'abstract').at(-1);
  const assignment = (s.reviewerAssignments || []).find(a => a.reviewerUsername === username) || null;
  const assignmentType = assignment?.type || assignment?.workType || 'formal_review';
  const myReview = (s.reviews || []).find(r => r.reviewer === username && r.round === (s.round || 1)) || null;
  const confDates = conferenceSettings.getSettings().dates || {};

  const myReminders = (s.reminders || [])
    .filter(r => String(r.sender || '').toLowerCase() === String(username || '').toLowerCase())
    .map(({ recipient, recipientName, recipientUsername, ...safeRem }) => safeRem);

  return {
    id: assignment?.id || s.id,
    assignmentId: assignment?.id || s.id,
    submissionId: s.id,
    title: s.title,
    abstract: s.abstract,
    keywords: s.keywords,
    theme: s.theme,
    paperType: s.paperType,
    round: s.round,
    status: assignment?.status || s.status,
    submissionStatus: s.status,
    assignmentType,
    workType: assignmentType,
    assignmentStatus: assignment?.status || 'assigned',
    deadline: assignment?.deadline || confDates.paperDecisions || '2027-02-14',
    instructions: assignment?.instructions || '',
    open: true,
    myReminders,
    remindersCount: myReminders.length,
    paper: paper ? { storedName: paper.storedName, round: paper.round, kind: paper.kind } : null,
    paperPdf: paperPdf ? { storedName: paperPdf.storedName, round: paperPdf.round, kind: paperPdf.kind } : null,
    paperDocx: paperDocx ? { storedName: paperDocx.storedName, round: paperDocx.round, kind: paperDocx.kind } : null,
    abstractFile: abstractFile ? { storedName: abstractFile.storedName } : null,
    myReview,
    formalReview: assignment?.formalReview || myReview || null,
    myScreening: assignment?.screeningResult || null,
    screeningAssessment: assignment?.screeningResult || null,
    submission: {
      id: s.id,
      title: s.title,
      abstract: s.abstract,
      keywords: s.keywords,
      theme: s.theme,
      paperType: s.paperType,
      paperFile: paper ? { storedName: paper.storedName, round: paper.round, kind: paper.kind } : null,
      paperPdf: paperPdf ? { storedName: paperPdf.storedName, round: paperPdf.round, kind: paperPdf.kind } : null,
      paperDocx: paperDocx ? { storedName: paperDocx.storedName, round: paperDocx.round, kind: paperDocx.kind } : null
    }
  };
}

// Track Chair view: full visibility for papers in their assigned track(s)
function trackChairView(s) {
  const { aiAssessment: _aiAssessment, ...clean } = s;
  return {
    ...clean,
    files: (clean.files || []).filter(f => f.kind !== 'fee-proof'),
    ...C.STATUS[clean.status],
    fee: { ...clean.fee, ...C.FEES[clean.fee?.category || 'local-author'] }
  };
}

function findTrackChairForSubmission(submission) {
  const theme = submission.theme || submission.track;
  if (!theme) return null;
  // 1. Lookup in tracks definitions
  const allTracks = tracks.getTracks();
  const matchedTrack = allTracks.find(t =>
    trackMatches(t.title, theme) ||
    trackMatches(t.slug, theme) ||
    (t.aliases && t.aliases.some(a => trackMatches(a, theme)))
  );
  if (matchedTrack && matchedTrack.chairUsername) {
    return matchedTrack.chairUsername;
  }
  // 2. Lookup in users
  const allUsers = users.getUsers();
  const chairUser = allUsers.find(u =>
    u.role === 'track_chair' &&
    (u.tracks || (u.track ? [u.track] : [])).some(ct => trackMatches(ct, theme))
  );
  return chairUser ? chairUser.username : null;
}

function ensureNotTerminal(item) {
  if (item.status === 'confirmed' || C.STATUS[item.status]?.terminal) {
    throw httpError(409, 'Submission has been confirmed for proceedings and cannot be modified.');
  }
}

function isTestReviewerAccount(username) {
  if (!username) return false;
  return /^(reg_reviewer_|audit_reviewer_|rev_test_|test_reviewer|unauth_rev_|reviewer_\d+|adm_rev_|admin_rev_|audit_adm_rev_|admin_reviewer_|legit_rev_|public_reviewer_)/i.test(String(username).trim());
}

function stripHonorifics(name) {
  let s = String(name || '')
    .replace(/\([^)]*\)/g, ' ')
    .trim()
    .toLowerCase();

  // Strip trailing post-nominal credentials/degrees (e.g., ", PhD", ", M.Sc.", "IEEE")
  const credRe = /(?:,\s*(?:ph\.?d\.?|m\.?sc\.?|m\.?phil\.?|p\.?e\.?|ieee|acm)[^,]*|\s+(?:ph\.?d\.?|m\.?sc\.?|m\.?phil\.?|p\.?e\.?)\.?)$/i;
  while (credRe.test(s)) {
    s = s.replace(credRe, '').trim();
  }

  // Strip leading academic/personal honorifics (including abbreviated, full, and no-space dot variants)
  s = s.replace(/^(?:(?:assc|assoc(?:iate)?|asst|assistant|prof(?:essor)?|dr|doctor|mr|ms|mrs|engr?)(?:\.\s*|\s+))+/i, '');

  // Collapse internal dots, commas, hyphens, underscores, and whitespace into single spaces
  return s
    .replace(/[.,\-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function nameVariants(raw) {
  const str = String(raw || '').replace(/\([^)]*\)/g, ' ').trim();
  const variants = new Set();
  const primary = stripHonorifics(str);
  if (primary) variants.add(primary);

  // Support "Last, First" (including "Raza, Dr. Hamid")
  const commaParts = str.split(',').map(x => x.trim()).filter(Boolean);
  if (commaParts.length === 2) {
    const flipped = stripHonorifics(`${commaParts[1]} ${commaParts[0]}`);
    if (flipped) variants.add(flipped);
  }
  return [...variants];
}

function namesMatch(rawA, rawB) {
  const varsA = nameVariants(rawA);
  const varsB = nameVariants(rawB);
  for (const a of varsA) {
    for (const b of varsB) {
      if (!a || !b) continue;
      if (a === b) return true;
      const tokA = a.split(' ').filter(Boolean);
      const tokB = b.split(' ').filter(Boolean);
      if (tokA.length >= 2 && tokA.length === tokB.length) {
        if ([...tokA].sort().join(' ') === [...tokB].sort().join(' ')) return true;
      }
    }
  }
  return false;
}

function checkReviewerConflictOfInterest(submission, revUser) {
  if (!submission || !revUser) return false;

  // 1. Username match
  const revUsername = (revUser.username || '').trim().toLowerCase();
  if (revUsername) {
    const authorUsernames = [
      submission.authorUsername,
      submission.author,
      submission.userId,
      submission.createdBy
    ].filter(Boolean).map(u => String(u).trim().toLowerCase());
    if (authorUsernames.includes(revUsername)) return true;
  }

  // 2. Email match
  const revEmail = (revUser.email || '').trim().toLowerCase();
  if (revEmail) {
    const emails = [
      submission.contactEmail,
      submission.contact?.email,
      submission.presenter?.email,
      submission.author?.email
    ].filter(Boolean).map(e => String(e).trim().toLowerCase());
    if (emails.includes(revEmail)) return true;
  }

  // 3. Direct Contact/Presenter/Author name match (with honorific, punctuation, credential & order normalization)
  const revName = (revUser.name || '').trim();
  const cleanRevName = stripHonorifics(revName);

  const directNames = [
    submission.contact?.name,
    submission.presenter?.name,
    submission.author?.name
  ].filter(Boolean).map(n => String(n).trim());

  if (revName && directNames.some(dn => namesMatch(dn, revName))) {
    return true;
  }

  // 4. Authors list / text match
  let authorsText = '';
  if (Array.isArray(submission.authors)) {
    authorsText = submission.authors.map(a => {
      if (typeof a === 'string') return a;
      return [a.name, a.email].filter(Boolean).join(' ');
    }).join('; ');
  } else if (typeof submission.authors === 'string') {
    authorsText = submission.authors;
  }

  const authorsLower = authorsText.toLowerCase();

  if (revEmail && authorsLower.includes(revEmail)) return true;
  if (revName && authorsLower.includes(revName.toLowerCase())) return true;
  if (revName) {
    // Check semicolon/newline segments (preserves "Last, First" pairs like "Raza, Hamid; Ali, Sara")
    const semiSegments = authorsText.split(/[;\n]+/).map(p => p.trim()).filter(Boolean);
    if (semiSegments.some(seg => namesMatch(seg, revName))) return true;

    // Also check comma-delimited segments (handles "First Last, First2 Last2")
    const commaSegments = authorsText.split(/[;,\n]+/).map(p => p.trim()).filter(Boolean);
    if (commaSegments.some(seg => namesMatch(seg, revName))) return true;
  }
  if (cleanRevName && cleanRevName.length >= 3) {
    const cleanAuthors = stripHonorifics(authorsText);
    const escaped = cleanRevName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const wordRe = new RegExp(`\\b${escaped}\\b`, 'i');
    if (wordRe.test(authorsLower) || wordRe.test(cleanAuthors)) return true;
  }

  return false;
}

function sanitizeHistoryForAuthor(history, submission) {
  const reviewerTokens = new Set();
  for (const r of (submission?.reviewers || [])) {
    if (r && String(r).trim().length >= 3) reviewerTokens.add(String(r).trim());
  }
  for (const a of (submission?.reviewerAssignments || [])) {
    if (a?.reviewerUsername && String(a.reviewerUsername).trim().length >= 3) {
      reviewerTokens.add(String(a.reviewerUsername).trim());
    }
    if (a?.reviewerName && String(a.reviewerName).trim().length >= 3) {
      reviewerTokens.add(String(a.reviewerName).trim());
    }
  }
  const sortedTokens = [...reviewerTokens].sort((a, b) => b.length - a.length);

  return (history || []).map(h => {
    let txt = String(h?.text || '');
    txt = txt.replace(/^Assigned to .+ for (Screening Only|Formal Review)\.?$/i, 'Assigned to a peer reviewer for $1.');
    txt = txt.replace(/^Reviewer .+ marked assignment as:\s*(.+?)\.?$/i, 'Peer reviewer updated assignment status: $1.');
    for (const tok of sortedTokens) {
      const escaped = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      txt = txt.replace(new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`, 'gi'), 'a peer reviewer');
    }
    return { ...h, text: txt };
  });
}

function isAuthorOwner(item, user) {
  if (!item || !user) return false;
  const username = (user.username || '').trim().toLowerCase();
  const email = (user.email || '').trim().toLowerCase();

  if (username && item.authorUsername && String(item.authorUsername).trim().toLowerCase() === username) {
    return true;
  }
  if (email && item.contact?.email && String(item.contact.email).trim().toLowerCase() === email) {
    return true;
  }
  if (email && item.presenter?.email && String(item.presenter.email).trim().toLowerCase() === email) {
    return true;
  }
  if (email && Array.isArray(item.coAuthors)) {
    if (item.coAuthors.some(co => co?.email && String(co.email).trim().toLowerCase() === email)) {
      return true;
    }
  }
  if (email && Array.isArray(item.authors)) {
    if (item.authors.some(a => a && typeof a === 'object' && a.email && String(a.email).trim().toLowerCase() === email)) {
      return true;
    }
  }
  return false;
}

function load(req) {
  let item = store.get(req.params.id);
  if (!item) {
    const all = store.all();
    item = all.find(s => (s.reviewerAssignments || []).some(a => a.id === req.params.id));
  }
  if (!item) throw httpError(404, 'No submission with that ID.');
  
  if (req.user.role === 'reviewer') {
    const isAssigned = (item.reviewers || []).includes(req.user.username) || 
                       (item.reviewerAssignments || []).some(a => a.reviewerUsername === req.user.username);
    if (!isAssigned) throw httpError(403, 'You are not assigned to review this submission.');
  }

  if (req.user.role === 'track_chair') {
    const chairTracks = getUserTracks(req.user);
    const match = chairTracks.some(ct => canonicalTrackMatches(ct, item.theme));
    if (!match && req.user.role !== 'admin') {
      throw httpError(403, 'This submission belongs to a track outside your assignment.');
    }
  }

  if (req.user.role === 'author') {
    if (!isAuthorOwner(item, req.user)) {
      throw httpError(403, 'You do not have access to this submission.');
    }
  }

  return item;
}

const FORMAL_REVIEW_ELIGIBLE_STATUSES = ['under_review', 'minor_revision', 'major_revision', 'full_paper_due'];

function hasFullPaperFile(submission) {
  return (submission?.files || []).some(f => f.kind === 'paper-pdf' || f.kind === 'paper-docx');
}

function expectStatus(item, allowed, message) {
  if (!allowed.includes(item.status)) throw httpError(409, message);
}

// Sliding-window rate limiting on all staff routes (100 req/min per IP)
router.use(staffRateLimit);

// ==========================================
// AUTHOR WORKFLOW APIs (must precede staff router guard)
// ==========================================

router.get('/my-submissions', requireStaff('author', 'admin'), (req, res) => {
  const user = req.user;
  const submissions = store.all();
  if (user.role === 'admin') {
    return res.json(submissions.map(adminView));
  }
  const mine = submissions.filter(s => isAuthorOwner(s, user));

  res.json(mine.map(s => {
    const {
      reviewerAssignments,
      reviewers,
      trackChairRecommendation,
      trackChairRecommendations,
      aiAssessment: _aiAssessment,
      ...safeSub
    } = s;
    const decidedRounds = new Set((s.decisions || []).map(d => d.round));
    const safeReviews = (s.reviews || [])
      .filter(r => r.approved === true && decidedRounds.has(r.round))
      .map(r => ({
        round: r.round,
        slot: r.slot,
        scores: r.scores,
        average: r.average,
        recommendation: r.recommendation,
        comments: r.editedRemarks?.comments ?? r.comments,
        strengths: r.editedRemarks?.strengths ?? r.strengths,
        weaknesses: r.editedRemarks?.weaknesses ?? r.weaknesses,
        at: r.at
      }));
    return {
      ...safeSub,
      history: sanitizeHistoryForAuthor(s.history, s),
      reviews: safeReviews,
      files: (s.files || []).filter(f => f.kind !== 'fee-proof'),
      ...C.STATUS[s.status],
      fee: { ...s.fee, ...C.FEES[s.fee?.category || 'local-author'] }
    };
  }));
});

router.get('/submissions/:id/author-feedback', requireStaff('author', 'admin', 'track_chair', 'reviewer'), (req, res) => {
  const item = load(req);
  // Author only sees released, Track-Chair-approved comments and editorial decision note
  const authorComments = [];
  
  if (item.abstractScreening?.comments) {
    authorComments.push({
      stage: 'Abstract Screening',
      decision: item.abstractScreening.status,
      comments: item.abstractScreening.comments,
      date: item.abstractScreening.decidedAt
    });
  }

  // Released reviewer comments (only approved authorComments, never confidentialComments)
  for (const asg of (item.reviewerAssignments || [])) {
    if (asg.formalReview?.approved === true && (asg.formalReview?.editedRemarks?.comments || asg.formalReview?.authorComments) && (item.status !== 'under_review' || asg.formalReview.releasedToAuthor)) {
      authorComments.push({
        stage: 'Peer Review',
        recommendation: asg.formalReview.recommendation,
        strengths: asg.formalReview.editedRemarks?.strengths ?? asg.formalReview.strengths,
        weaknesses: asg.formalReview.editedRemarks?.weaknesses ?? asg.formalReview.weaknesses,
        comments: asg.formalReview.editedRemarks?.comments ?? asg.formalReview.authorComments,
        date: asg.formalReview.submittedAt
      });
    }
  }

  for (const r of (item.reviews || [])) {
    if (r.approved === true && (r.editedRemarks?.comments || r.comments) && ['accepted', 'minor_revision', 'major_revision', 'rejected', 'camera_ready_track_check', 'camera_ready_admin_check', 'camera_ready_check', 'confirmed'].includes(item.status)) {
      authorComments.push({
        stage: 'Peer Review',
        slot: r.slot,
        recommendation: r.recommendation,
        strengths: r.editedRemarks?.strengths ?? r.strengths,
        weaknesses: r.editedRemarks?.weaknesses ?? r.weaknesses,
        comments: r.editedRemarks?.comments ?? r.comments,
        date: r.at
      });
    }
  }

  // Editorial decision
  const latestDecision = (item.decisions || []).at(-1);

  res.json({
    id: item.id,
    title: item.title,
    status: item.status,
    statusLabel: C.STATUS[item.status]?.label || item.status,
    timeline: sanitizeHistoryForAuthor(item.history, item),
    feedback: authorComments,
    latestDecision: latestDecision ? {
      decision: latestDecision.decision,
      note: latestDecision.note,
      date: latestDecision.at
    } : null
  });
});

// Staff router guard: blocks unauthenticated (401) and authors (403) from all staff management endpoints
router.use(requireStaff('admin', 'track_chair', 'reviewer'));

// ==========================================
// 1. DYNAMIC TRACK MANAGEMENT APIs
// ==========================================

router.get('/tracks', (req, res) => {
  const allTracks = tracks.getTracks();
  const submissions = store.all();

  const enriched = allTracks.map(t => {
    const count = submissions.filter(s => s.theme && canonicalTrackMatches(t.title, s.theme)).length;
    return {
      ...t,
      submissionCount: count
    };
  });
  res.json(enriched);
});

router.post('/tracks', admin, (req, res) => {
  const b = req.body || {};
  if (!b.title) throw httpError(400, 'Track title is required.');

  const created = tracks.createTrack(b);
  trackReports.syncTrackChairToUsers(created, []);
  syncSiteAndKb(req.user);
  logActivity({
    actor: req.user,
    action: 'create_track',
    targetType: 'track',
    targetId: created.id,
    details: `Created new conference track: ${created.title}`
  });
  res.status(201).json(created);
});

router.put('/tracks/:id', admin, (req, res) => {
  const existingTrack = tracks.getTracks().find(t => t.id === req.params.id);
  const prevChairUsernames = existingTrack
    ? (Array.isArray(existingTrack.chairUsernames) ? existingTrack.chairUsernames : (existingTrack.chairUsername ? [existingTrack.chairUsername] : []))
    : [];

  const updated = tracks.updateTrack(req.params.id, req.body || {});
  if (!updated) throw httpError(404, 'Track not found.');

  trackReports.syncTrackChairToUsers(updated, prevChairUsernames);
  syncSiteAndKb(req.user);
  logActivity({
    actor: req.user,
    action: 'update_track',
    targetType: 'track',
    targetId: updated.id,
    details: `Updated conference track: ${updated.title} (Chair: ${updated.chair || 'Unassigned'})`
  });
  res.json(updated);
});

const THEMES_DIR = path.resolve(__dirname, '..', 'public', 'images', 'themes');
const COMMITTEE_DIR = path.resolve(__dirname, '..', 'public', 'images', 'committee');

function createImageUploader(destDir, fallbackPrefix) {
  if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
  return multer({
    storage: multer.diskStorage({
      destination: (req, file, cb) => cb(null, destDir),
      filename: (req, file, cb) => {
        const ext = (path.extname(file.originalname) || '.jpg').toLowerCase();
        const cleanId = String(req.params.id || fallbackPrefix).replace(/[^a-zA-Z0-9_-]/g, '');
        cb(null, `${cleanId}_${Date.now()}${ext}`);
      }
    }),
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
      const allowed = ['.jpg', '.jpeg', '.png', '.webp', '.gif'];
      const ext = (path.extname(file.originalname) || '').toLowerCase();
      if (allowed.includes(ext) || (file.mimetype && file.mimetype.startsWith('image/'))) {
        cb(null, true);
      } else {
        cb(new Error('Only image files (.jpg, .jpeg, .png, .webp, .gif) are allowed.'));
      }
    }
  });
}

const uploadTrackImage = createImageUploader(THEMES_DIR, 'track');
const uploadCommitteeImage = createImageUploader(COMMITTEE_DIR, 'member');

router.post('/tracks/:id/picture', admin, (req, res, next) => {
  uploadTrackImage.single('picture')(req, res, err => {
    if (err) return next(httpError(400, err.message));
    if (!req.file) return next(httpError(400, 'Please select an image file to upload.'));
    const imagePath = `/images/themes/${req.file.filename}`;
    const updated = tracks.updateTrack(req.params.id, { image: imagePath });
    if (!updated) return next(httpError(404, 'Track not found.'));

    logActivity({
      actor: req.user,
      action: 'update_track_picture',
      targetType: 'track',
      targetId: updated.id,
      details: `Updated picture for track: ${updated.title}`
    });

    res.json({ ok: true, track: updated, image: imagePath });
  });
});

router.delete('/tracks/:id/picture', admin, (req, res) => {
  const updated = tracks.updateTrack(req.params.id, { image: '' });
  if (!updated) throw httpError(404, 'Track not found.');

  logActivity({
    actor: req.user,
    action: 'remove_track_picture',
    targetType: 'track',
    targetId: updated.id,
    details: `Removed picture for track: ${updated.title}`
  });

  res.json({ ok: true, track: updated, image: '' });
});

router.delete('/tracks/:id', admin, (req, res) => {
  const isPermanent = req.query.permanent === 'true';
  const result = isPermanent ? tracks.removeTrack(req.params.id) : tracks.archiveTrack(req.params.id);
  if (!result) throw httpError(404, 'Track not found.');

  syncSiteAndKb(req.user);
  logActivity({
    actor: req.user,
    action: isPermanent ? 'delete_track' : 'archive_track',
    targetType: 'track',
    targetId: result.id,
    details: `${isPermanent ? 'Permanently deleted' : 'Archived'} conference track: ${result.title}`
  });
  res.json({ ok: true, track: result });
});

// ==========================================
// 1B. ORGANIZING COMMITTEE MANAGEMENT APIs (Admin only)
// ==========================================

router.get('/committee', admin, (req, res) => {
  res.json(committee.getCommittee());
});

router.post('/committee', admin, (req, res) => {
  const created = committee.createMember(req.body || {});
  syncSiteAndKb(req.user);
  logActivity({
    actor: req.user,
    action: 'create_committee_member',
    targetType: 'committee',
    targetId: created.id,
    details: `Added organizing committee member: ${created.name} (${created.badge})`
  });
  res.status(201).json(created);
});

router.put('/committee/:id', admin, (req, res) => {
  const updated = committee.updateMember(req.params.id, req.body || {});
  if (!updated) throw httpError(404, 'Organizing committee member not found.');

  syncSiteAndKb(req.user);
  logActivity({
    actor: req.user,
    action: 'update_committee_member',
    targetType: 'committee',
    targetId: updated.id,
    details: `Updated organizing committee member: ${updated.name} (${updated.badge})`
  });
  res.json(updated);
});

router.post('/committee/:id/picture', admin, (req, res, next) => {
  uploadCommitteeImage.single('picture')(req, res, err => {
    if (err) return next(httpError(400, err.message));
    if (!req.file) return next(httpError(400, 'Please select an image file to upload.'));
    const photoPath = `/images/committee/${req.file.filename}`;
    const updated = committee.updateMember(req.params.id, { photo: photoPath });
    if (!updated) return next(httpError(404, 'Organizing committee member not found.'));

    syncSiteAndKb(req.user);
    logActivity({
      actor: req.user,
      action: 'update_committee_picture',
      targetType: 'committee',
      targetId: updated.id,
      details: `Updated photo for committee member: ${updated.name}`
    });
    res.json({ ok: true, member: updated, photo: photoPath });
  });
});

router.delete('/committee/:id/picture', admin, (req, res) => {
  const updated = committee.updateMember(req.params.id, { photo: '' });
  if (!updated) throw httpError(404, 'Organizing committee member not found.');

  syncSiteAndKb(req.user);
  logActivity({
    actor: req.user,
    action: 'remove_committee_picture',
    targetType: 'committee',
    targetId: updated.id,
    details: `Removed photo for committee member: ${updated.name}`
  });
  res.json({ ok: true, member: updated, photo: '' });
});

router.delete('/committee/:id', admin, (req, res) => {
  const removed = committee.deleteMember(req.params.id);
  if (!removed) throw httpError(404, 'Organizing committee member not found.');

  syncSiteAndKb(req.user);
  logActivity({
    actor: req.user,
    action: 'delete_committee_member',
    targetType: 'committee',
    targetId: removed.id,
    details: `Deleted organizing committee member: ${removed.name}`
  });
  res.json({ ok: true, member: removed });
});

// ==========================================
// 2. USER MANAGEMENT APIs (Admin only)
// ==========================================

router.get('/users', admin, (req, res) => {
  const allUsers = users.getUsers();
  const submissions = store.all();
  const q = String(req.query.q || '').trim().toLowerCase();
  const roleFilter = String(req.query.role || '').trim().toLowerCase();
  const trackFilter = String(req.query.track || '').trim();

  let safeUsers = allUsers.map(u => {
    const { password, resetToken, resetTokenHash, resetExpires, ...safe } = u;
    let workload = { assignedCount: 0, completedReviews: 0, completedScreenings: 0, submissionCount: 0 };

    if (u.role === 'reviewer') {
      for (const s of submissions) {
        const asg = (s.reviewerAssignments || []).find(a => a.reviewerUsername === u.username);
        if (asg) {
          workload.assignedCount++;
          if (asg.status === 'review_submitted') workload.completedReviews++;
          if (asg.status === 'screening_completed') workload.completedScreenings++;
        } else if ((s.reviewers || []).includes(u.username)) {
          workload.assignedCount++;
          if ((s.reviews || []).some(r => r.reviewer === u.username)) workload.completedReviews++;
        }
      }
    } else if (u.role === 'author') {
      const email = (u.email || '').toLowerCase();
      workload.submissionCount = submissions.filter(s =>
        (s.authorUsername && s.authorUsername === u.username) ||
        (s.contact?.email && s.contact.email.toLowerCase() === email) ||
        (s.presenter?.email && s.presenter.email.toLowerCase() === email)
      ).length;
    } else if (u.role === 'track_chair') {
      const uTracks = getUserTracks(u);
      workload.submissionCount = submissions.filter(s =>
        uTracks.some(t => canonicalTrackMatches(t, s.theme))
      ).length;
    }

    return { ...safe, workload };
  });

  if (roleFilter) {
    safeUsers = safeUsers.filter(u => String(u.role || '').toLowerCase() === roleFilter);
  }
  if (trackFilter) {
    safeUsers = safeUsers.filter(u => userMatchesAnyTrack(u, [trackFilter]));
  }
  if (q) {
    safeUsers = safeUsers.filter(u => {
      const hay = [u.username, u.name, u.email, u.affiliation, u.track, ...(u.tracks || []), ...(u.trackIds || [])]
        .filter(Boolean).join(' ').toLowerCase();
      return hay.includes(q);
    });
  }

  res.json(paginateItems(safeUsers, req.query));
});

router.post('/users', admin, (req, res) => {
  const b = req.body || {};
  if (!b.username || !b.password || !b.email) {
    throw httpError(400, 'Username, password, and email are required.');
  }
  const created = users.createUser(b);
  if (created.role === 'track_chair' || (created.trackIds && created.trackIds.length)) {
    trackReports.syncUserTracksToTracks(created);
  }
  logActivity({
    actor: req.user,
    action: 'create_user',
    targetType: 'user',
    targetId: created.username,
    details: `Created new user: ${created.name} (${created.username}) as ${created.role}`
  });
  res.status(201).json(created);
});

router.put('/users/:username', admin, (req, res) => {
  const origUsername = String(req.params.username || '').trim().toLowerCase();
  const updated = users.updateUser(req.params.username, req.body || {}, { actorUsername: req.user.username });
  if (!updated) throw httpError(404, 'User not found.');

  trackReports.syncUserTracksToTracks(updated);

  if (origUsername === String(req.user.username || '').trim().toLowerCase()) {
    startSession(res, updated, req);
  }

  logActivity({
    actor: req.user,
    action: 'update_user',
    targetType: 'user',
    targetId: updated.username,
    details: `Updated user profile/role for: ${updated.username} (${updated.role})`
  });
  res.json(updated);
});

router.put('/users/:username/tracks', admin, (req, res) => {
  const target = users.findUser(req.params.username);
  if (!target) throw httpError(404, 'User not found.');

  const body = req.body || {};
  const mode = String(body.mode || 'replace').toLowerCase();
  if (!['replace', 'add', 'remove'].includes(mode)) {
    throw httpError(400, 'mode must be replace, add, or remove.');
  }

  const incoming = users.normalizeUserTracksInput({
    trackIds: body.trackIds,
    tracks: body.tracks,
    track: body.track || body.trackId
  });
  const currentIds = Array.isArray(target.trackIds) ? target.trackIds : [];

  let nextIds;
  if (mode === 'add') {
    nextIds = Array.from(new Set([...currentIds, ...incoming.trackIds]));
  } else if (mode === 'remove') {
    const removeSet = new Set(incoming.trackIds.map(id => String(id).toLowerCase()));
    nextIds = currentIds.filter(id => !removeSet.has(String(id).toLowerCase()));
  } else {
    nextIds = incoming.trackIds;
  }

  const updated = users.updateUser(target.username, {
    trackIds: nextIds,
    role: body.role || (mode === 'add' && nextIds.length && target.role !== 'track_chair' ? 'track_chair' : undefined)
  }, { actorUsername: req.user.username });
  if (!updated) throw httpError(404, 'User not found.');

  trackReports.syncUserTracksToTracks(updated);

  if (String(updated.username || '').toLowerCase() === String(req.user.username || '').toLowerCase()) {
    startSession(res, updated, req);
  }

  logActivity({
    actor: req.user,
    action: 'update_user_tracks',
    targetType: 'user',
    targetId: updated.username,
    details: `Updated track assignments (${mode}) for ${updated.username}: ${(updated.tracks || []).join(', ') || 'None'}`
  });
  res.json(updated);
});

router.delete('/users/:username', admin, (req, res) => {
  const deleted = users.deleteUser(req.params.username, { actorUsername: req.user.username });
  if (!deleted) throw httpError(404, 'User not found.');

  // Clear stale chairUsername / chairUsernames links if the deleted user was appointed to any track
  trackReports.syncUserTracksToTracks({
    username: deleted.username,
    name: deleted.name,
    role: 'author',
    trackIds: [],
    tracks: [],
    track: ''
  });

  logActivity({
    actor: req.user,
    action: 'delete_user',
    targetType: 'user',
    targetId: deleted.username,
    details: `Deleted user account: ${deleted.name || deleted.username} (${deleted.username}, ${deleted.role})`
  });
  res.json({ ok: true, user: deleted, message: `User ${deleted.username} has been deleted.` });
});

router.post('/users/:username/reset-password', admin, (req, res) => {
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
  if (!newPassword || newPassword.length < 6) {
    throw httpError(400, 'New password must be at least 6 characters long.');
  }
  users.setPasswordDirect(req.params.username, newPassword);

  logActivity({
    actor: req.user,
    action: 'admin_password_reset',
    targetType: 'user',
    targetId: req.params.username,
    details: `Admin reset password for user: ${req.params.username}`
  });
  res.json({ ok: true, message: `Password for ${req.params.username} has been reset.` });
});

// Reviewers list for assignment dropdowns with live workload stats and track-scoped filtering
router.get('/reviewers', requireStaff('admin', 'track_chair'), (req, res) => {
  const allSubs = store.all();
  const reqTrack = text(req.query?.track, 200);
  const reqSubId = text(req.query?.submissionId, 40);
  let targetTracks = null;

  if (req.user.role === 'track_chair') {
    const chairTracks = getUserTracks(req.user);
    if (reqSubId) {
      const sub = store.get(reqSubId);
      if (!sub) throw httpError(404, 'No submission with that ID.');
      if (!chairTracks.some(ct => canonicalTrackMatches(ct, sub.theme))) {
        throw httpError(403, 'This submission belongs to a track outside your assignment.');
      }
      targetTracks = [sub.theme];
    } else if (reqTrack) {
      if (!chairTracks.some(ct => canonicalTrackMatches(ct, reqTrack))) {
        throw httpError(403, 'You cannot view reviewers for a track outside your assignment.');
      }
      targetTracks = [reqTrack];
    } else {
      targetTracks = chairTracks;
    }
  } else if (reqSubId) {
    const sub = store.get(reqSubId);
    if (!sub) throw httpError(404, 'No submission with that ID.');
    targetTracks = [sub.theme];
  } else if (reqTrack) {
    targetTracks = [reqTrack];
  }

  const list = users.getUsers()
    .filter(u => {
      if (u.role !== 'reviewer' || u.active === false || u.approved === false || isTestReviewerAccount(u.username)) {
        return false;
      }
      if (req.user.role === 'track_chair') {
        const chairTracks = getUserTracks(req.user);
        if (!userMatchesAnyTrack(u, chairTracks)) return false;
      }
      if (targetTracks) {
        return userMatchesAnyTrack(u, targetTracks);
      }
      return true;
    })
    .map(u => {
      let assignedCount = 0;
      let completedReviews = 0;

      for (const s of allSubs) {
        const asgList = s.reviewerAssignments || [];
        const revList = s.reviewers || [];
        const asg = asgList.find(a => a.reviewerUsername === u.username);
        const isAssigned = Boolean(asg || revList.includes(u.username));

        if (isAssigned) {
          assignedCount++;
          const hasCompletedReview = (asg && asg.status === 'review_submitted') ||
            (s.reviews || []).some(r => r.reviewer === u.username && !r.draft && r.status !== 'draft');
          if (hasCompletedReview) {
            completedReviews++;
          }
        }
      }

      const activeAssignments = Math.max(0, assignedCount - completedReviews);

      return {
        username: u.username,
        name: u.name || u.username,
        affiliation: u.affiliation || '',
        department: u.department || '',
        track: u.track || (u.tracks ? u.tracks[0] : ''),
        tracks: getUserTracks(u),
        scholarUrl: u.scholarUrl || '',
        workload: {
          assignedCount,
          completedReviews,
          activeAssignments
        }
      };
    });

  res.json(list);
});

// Track Chair (+ Admin) endpoint to add/register a new Reviewer scoped strictly to the chair's assigned track(s)
router.post('/track-chair/reviewers', trackChair, (req, res) => {
  const b = req.body || {};
  const requestedRole = text(b.role, 40).toLowerCase();
  if (requestedRole && requestedRole !== 'reviewer') {
    throw httpError(403, 'Track Chairs may only create reviewer accounts.');
  }

  const name = text(b.name, 140);
  const email = text(b.email, 160).toLowerCase();
  const password = String(b.password || '');
  const affiliation = text(b.affiliation, 200);
  const department = text(b.department, 160);
  const title = text(b.title, 40);
  const country = text(b.country, 80);
  const scholarUrl = text(b.scholarUrl, 300);

  if (!name) throw httpError(400, 'Reviewer full name is required.');
  if (!isEmail(email)) throw httpError(400, 'Please enter a valid reviewer email address.');
  if (password.length < 6) throw httpError(400, 'Password must be at least 6 characters.');

  let username = text(b.username, 60).toLowerCase().replace(/[^a-z0-9._-]/g, '');
  if (!username) {
    const base = (email.split('@')[0] || 'reviewer').replace(/[^a-z0-9._-]/g, '') || 'reviewer';
    username = base.length >= 3 ? base : `rev_${base}`;
    let suffix = 1;
    while (users.findUser(username)) {
      username = `${base}_${suffix++}`;
    }
  }
  if (username.length < 3) {
    throw httpError(400, 'Username must be at least 3 characters (letters, numbers, ".", "_", "-").');
  }
  if (isTestReviewerAccount(username)) {
    throw httpError(400, 'Please choose a standard reviewer username.');
  }

  const requestedTracksRaw = Array.isArray(b.tracks)
    ? b.tracks
    : (typeof b.track === 'string' && b.track.trim() ? [b.track] : []);
  const requestedTracks = [...new Set(requestedTracksRaw.map(t => text(t, 200)).filter(Boolean))];

  let assignedTracks = [];
  if (req.user.role === 'track_chair') {
    const chairTracks = getUserTracks(req.user);
    if (!chairTracks.length) {
      throw httpError(403, 'Your Track Chair account has no track assigned. Contact an administrator.');
    }
    if (requestedTracks.length) {
      const hasUnauthorizedTrack = requestedTracks.some(rt => !chairTracks.some(ct => canonicalTrackMatches(ct, rt)));
      if (hasUnauthorizedTrack) {
        throw httpError(403, 'You can only add reviewers to your own assigned track.');
      }
      assignedTracks = requestedTracks;
    } else {
      const chairTitles = Array.isArray(req.user.tracks) && req.user.tracks.length
        ? req.user.tracks
        : (typeof req.user.track === 'string' && req.user.track.trim() ? [req.user.track.trim()] : []);
      assignedTracks = chairTitles.length ? chairTitles : chairTracks;
    }
  } else {
    assignedTracks = requestedTracks;
  }

  const created = users.createUser({
    username,
    email,
    password,
    name,
    role: 'reviewer',
    affiliation,
    department,
    title,
    country,
    scholarUrl,
    track: assignedTracks[0] || '',
    tracks: assignedTracks,
    active: true,
    approved: true
  });

  logActivity({
    actor: req.user,
    action: 'create_track_reviewer',
    targetType: 'user',
    targetId: created.username,
    details: `Added track reviewer ${created.name} (${created.username}) for track(s): ${assignedTracks.join(', ') || 'Unassigned'}`
  });

  createNotification({
    recipient: 'admin',
    title: 'New Track Reviewer Added',
    message: `${req.user.name || req.user.username} added reviewer "${created.name}" (${created.username}) to track "${assignedTracks[0] || 'N/A'}".`,
    link: '/dashboard?tab=users',
    type: 'info'
  });

  res.status(201).json({
    ok: true,
    reviewer: {
      ...created,
      tracks: getUserTracks(created),
      workload: { assignedCount: 0, completedReviews: 0, activeAssignments: 0 }
    }
  });
});

// ==========================================
// 3. ADMIN STATS & AUDIT LOGS
// ==========================================

router.get('/admin-stats', admin, (req, res) => {
  const allSubs = store.all();
  const allUsers = users.getUsers();
  const allTracks = tracks.getActiveTracks();

  const totalRegisteredAuthors = allUsers.filter(u => u.role === 'author').length;
  const totalTrackChairs = allUsers.filter(u => u.role === 'track_chair').length;
  const totalReviewers = allUsers.filter(u => u.role === 'reviewer').length;

  const totalAbstracts = allSubs.length;
  const totalFullPapers = allSubs.filter(s => (s.files || []).some(f => f.kind === 'paper-pdf' || f.kind === 'paper-docx')).length;
  const pendingAbstractScreening = allSubs.filter(s => s.status === 'abstract_review').length;
  const abstractsApproved = allSubs.filter(s => s.status !== 'abstract_review' && s.status !== 'abstract_declined').length;
  const abstractsRejected = allSubs.filter(s => s.status === 'abstract_declined').length;

  let assignedReviewerCount = 0;
  let papersReviewedCount = 0;
  let awaitingReviewCount = 0;

  for (const s of allSubs) {
    const rList = s.reviewerAssignments || [];
    if (rList.length > 0 || (s.reviewers && s.reviewers.length > 0)) {
      assignedReviewerCount++;
      const hasReviews = (s.reviews && s.reviews.length >= C.MIN_REVIEWS) || rList.some(a => a.status === 'review_submitted');
      if (hasReviews) papersReviewedCount++;
      else awaitingReviewCount++;
    }
  }

  const completedDecisions = allSubs.filter(s => ['accepted', 'rejected', 'confirmed'].includes(s.status)).length;
  const pendingDecisions = allSubs.filter(s => ['under_review', 'minor_revision', 'major_revision'].includes(s.status)).length;

  res.json({
    totalRegisteredAuthors,
    totalTrackChairs,
    totalReviewers,
    totalSubmissions: allSubs.length,
    totalAbstracts,
    totalFullPapers,
    pendingAbstractScreening,
    abstractsApproved,
    abstractsRejected,
    papersAssignedToReviewers: assignedReviewerCount,
    papersReviewed: papersReviewedCount,
    papersAwaitingReview: awaitingReviewCount,
    completedDecisions,
    pendingDecisions,
    totalTracks: allTracks.length
  });
});

router.get('/activity-logs', admin, (req, res) => {
  const hasPage = req.query.page !== undefined || req.query.paginated === '1';
  const limit = hasPage ? 200 : Math.min(200, Number(req.query.limit) || 100);
  let logs = getLogs({
    limit,
    targetType: req.query.targetType,
    targetId: req.query.targetId,
    action: req.query.action
  });
  const q = String(req.query.q || '').trim().toLowerCase();
  if (q) {
    logs = logs.filter(l => {
      const hay = [l.action, l.actor, l.actorName, l.targetType, l.targetId, l.details].filter(Boolean).join(' ').toLowerCase();
      return hay.includes(q);
    });
  }
  res.json(paginateItems(logs, req.query));
});

// ==========================================
// 4. TRACK REPORTS & SHARING APIs (MODULARIZED)
// ==========================================
router.use(require('./staffReports'));

// ==========================================
// 5. TRACK CHAIR WORKFLOW APIs
// ==========================================

router.get('/track-chair/submissions', trackChair, (req, res) => {
  const submissions = store.all();
  let trackSubs;

  if (req.user.role === 'admin') {
    trackSubs = submissions.map(adminView);
  } else {
    const chairTracks = getUserTracks(req.user);
    trackSubs = submissions
      .filter(s => chairTracks.some(ct => canonicalTrackMatches(ct, s.theme)))
      .map(trackChairView);
  }

  const trackIdFilter = String(req.query.trackId || req.query.track || '').trim();
  if (trackIdFilter && trackIdFilter !== 'all') {
    const resolvedTrack = trackReports.resolveTrackByIdOrSlug(trackIdFilter);
    if (req.user.role === 'track_chair' && resolvedTrack && !trackReports.userIsChairOfTrack(req.user, resolvedTrack)) {
      throw httpError(403, 'Access denied: this track is outside your assignment.');
    }
    const targetTrack = resolvedTrack ? resolvedTrack.title : trackIdFilter;
    trackSubs = trackSubs.filter(s => canonicalTrackMatches(targetTrack, s.theme));
  }

  const statusFilter = String(req.query.status || '').trim();
  if (statusFilter) {
    trackSubs = trackSubs.filter(s => s.status === statusFilter);
  }

  const q = String(req.query.q || '').trim().toLowerCase();
  if (q) {
    trackSubs = trackSubs.filter(s => {
      const hay = [s.id, s.title, s.theme, s.contact?.name, s.contact?.email, s.presenter?.name]
        .filter(Boolean).join(' ').toLowerCase();
      return hay.includes(q);
    });
  }

  res.json(paginateItems(trackSubs, req.query));
});

// Track Chair screens abstract: approve (invite full paper), reject, or request revision
router.post('/submissions/:id/screen-abstract', trackChair, (req, res) => {
  const item = load(req);
  ensureNotTerminal(item);
  expectStatus(item, ['abstract_review'], 'Abstract screening can only be performed while the submission is in abstract review.');
  const action = req.body?.action; // 'approve' | 'reject' | 'revision'
  const comments = text(req.body?.comments, 3000);

  if (!['approve', 'reject', 'revision'].includes(action)) {
    throw httpError(400, 'Invalid action. Choose approve, reject, or request revision.');
  }

  const updated = store.update(item.id, s => {
    let newStatus = s.status;
    let historyText = '';

    if (action === 'approve') {
      newStatus = 'full_paper_due';
      const fullDueStr = conferenceSettings.formatHumanDate(conferenceSettings.getSettings().dates?.fullPaperDeadline || '2027-01-31');
      historyText = `Abstract accepted. Full paper invited (due ${fullDueStr}).`;
    } else if (action === 'reject') {
      newStatus = 'abstract_declined';
      historyText = 'Abstract screened and declined.';
    } else if (action === 'revision') {
      newStatus = 'abstract_review';
      historyText = 'Abstract revision requested by Track Chair.';
    }

    s.status = newStatus;
    s.abstractScreening = {
      status: action === 'approve' ? 'approved' : (action === 'reject' ? 'rejected' : action),
      comments,
      decidedBy: req.user.username,
      decidedByName: req.user.name || req.user.username,
      decidedAt: now()
    };

    s.history.push({
      at: now(),
      text: historyText,
      note: comments
    });
  });

  logActivity({
    actor: req.user,
    action: `screen_abstract_${action}`,
    targetType: 'submission',
    targetId: item.id,
    details: `Track Chair ${req.user.name || req.user.username} ${action}d abstract for ${item.id}`,
    prevValue: item.status,
    newValue: updated.status
  });

  // Notify author
  const authorTarget = item.authorUsername || item.contact?.email;
  if (authorTarget) {
    createNotification({
      recipient: authorTarget,
      title: `Abstract Update: ${item.id}`,
      message: action === 'approve' 
        ? `Congratulations! Your abstract "${item.title}" was approved. Please submit your full paper.`
        : action === 'reject'
        ? `Your abstract "${item.title}" was not accepted. Comments: ${comments || 'No additional comments.'}`
        : `Revision requested for abstract "${item.title}". Check Track Chair feedback.`,
      link: '/dashboard',
      type: action === 'approve' ? 'success' : action === 'reject' ? 'warning' : 'action'
    });
  }

  const screenDeadline = action === 'approve'
    ? conferenceSettings.formatHumanDate(conferenceSettings.getSettings().dates?.fullPaperDeadline || '2027-01-31')
    : '';
  dispatchEmail(mailer.notifyAuthorDecision, {
    submission: updated,
    stage: 'abstract_screening',
    decision: action === 'revision' ? 'revision' : updated.status,
    status: updated.status,
    comments,
    deadline: screenDeadline
  });

  res.json(trackChairView(updated));
});

// Track Chair explicitly requests full paper from author with deadline and guidelines
router.post('/submissions/:id/request-full-paper', trackChair, (req, res) => {
  const item = load(req);
  ensureNotTerminal(item);
  expectStatus(item, ['abstract_review', 'full_paper_due'], 'Full paper can only be requested while the submission is in abstract review or awaiting a full paper.');
  const comments = text(req.body?.comments, 3000);
  const confFullDue = conferenceSettings.formatHumanDate(conferenceSettings.getSettings().dates?.fullPaperDeadline || '2027-01-31');
  const deadline = text(req.body?.deadline, 50) || confFullDue;

  const updated = store.update(item.id, s => {
    s.status = 'full_paper_due';
    s.fullPaperRequest = {
      requestedBy: req.user.username,
      requestedByName: req.user.name || req.user.username,
      requestedAt: now(),
      deadline,
      comments
    };
    if (!s.abstractScreening) {
      s.abstractScreening = {
        status: 'approved',
        comments: comments || 'Abstract approved. Full paper invited.',
        decidedBy: req.user.username,
        decidedByName: req.user.name || req.user.username,
        decidedAt: now()
      };
    }
    s.history.push({
      at: now(),
      text: `Full paper requested by Track Chair ${req.user.name || req.user.username} (Deadline: ${deadline}).`,
      note: comments
    });
  });

  logActivity({
    actor: req.user,
    action: 'request_full_paper',
    targetType: 'submission',
    targetId: item.id,
    details: `Track Chair requested full paper for ${item.id} (Deadline: ${deadline})`
  });

  const authorTarget = item.authorUsername || item.contact?.email;
  if (authorTarget) {
    createNotification({
      recipient: authorTarget,
      title: `Full Paper Requested: ${item.id}`,
      message: `Track Chair ${req.user.name || req.user.username} has requested the full paper for "${item.title}". Deadline: ${deadline}. Comments: ${comments || 'Please upload your full manuscript via the Author Dashboard.'}`,
      link: '/dashboard',
      type: 'action'
    });
  }

  dispatchEmail(mailer.notifyAuthorDecision, {
    submission: updated,
    stage: 'full_paper_request',
    decision: 'full_paper_due',
    status: updated.status,
    comments,
    deadline
  });

  res.json(trackChairView(updated));
});

// Dedicated Assign Reviewer API with Work Types (Screening Only vs Formal Review)
router.post('/submissions/:id/assign-reviewer', trackChair, (req, res) => {
  const item = load(req);
  ensureNotTerminal(item);

  const rawReviewerInput = text(req.body?.reviewerUsername, 80);
  const type = (req.body?.type === 'screening_only' || req.body?.workType === 'screening_only') ? 'screening_only' : 'formal_review';
  const confPaperDec = conferenceSettings.getSettings().dates?.paperDecisions || '2027-02-14';
  const deadline = text(req.body?.deadline, 40) || confPaperDec;
  const instructions = text(req.body?.instructions, 2000);

  if (!rawReviewerInput) throw httpError(400, 'Please select a reviewer.');

  const reviewerUser = users.findUser(rawReviewerInput);
  if (!reviewerUser || reviewerUser.role !== 'reviewer') {
    throw httpError(400, 'Invalid reviewer account.');
  }

  if (reviewerUser.active === false || reviewerUser.approved === false) {
    throw httpError(400, 'Reviewer account is inactive or not approved.');
  }

  if (isTestReviewerAccount(rawReviewerInput) || isTestReviewerAccount(reviewerUser.username)) {
    throw httpError(400, 'Cannot assign test accounts.');
  }

  if (req.user.role === 'track_chair') {
    const chairTracks = getUserTracks(req.user);
    if (!userMatchesAnyTrack(reviewerUser, chairTracks) || !userMatchesAnyTrack(reviewerUser, [item.theme])) {
      throw httpError(403, 'You can only assign reviewers assigned to your track.');
    }
  }

  const reviewerUsername = reviewerUser.username;
  const reviewerLower = reviewerUsername.toLowerCase();

  if (type === 'formal_review' && !FORMAL_REVIEW_ELIGIBLE_STATUSES.includes(item.status)) {
    throw httpError(
      409,
      item.status === 'abstract_review'
        ? 'Formal reviewers can only be assigned after the abstract is approved or a full paper is requested. Use Screening Only during abstract review.'
        : 'Formal reviewers can only be assigned while the paper is under review, awaiting full paper, or awaiting revision.'
    );
  }

  // Prevent Duplicate Assignment (case-insensitive)
  const isAlreadyAssigned = (item.reviewers || []).some(r => String(r).toLowerCase() === reviewerLower) ||
    (item.reviewerAssignments || []).some(a => String(a.reviewerUsername || '').toLowerCase() === reviewerLower);
  if (isAlreadyAssigned) {
    throw httpError(409, 'Reviewer is already assigned to this submission.');
  }

  // Prevent Conflict of Interest
  if (checkReviewerConflictOfInterest(item, reviewerUser)) {
    throw httpError(409, 'Conflict of interest: Cannot assign submission author or co-author as reviewer.');
  }

  const updated = store.update(item.id, s => {
    if (!s.reviewerAssignments) s.reviewerAssignments = [];
    if (!s.reviewers) s.reviewers = [];

    s.reviewerAssignments.push({
      id: `asg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      reviewerUsername,
      reviewerName: reviewerUser.name || reviewerUsername,
      type, // 'screening_only' | 'formal_review'
      assignedBy: req.user.username,
      assignedByName: req.user.name || req.user.username,
      assignedAt: now(),
      deadline,
      instructions,
      status: 'assigned',
      screeningResult: null,
      formalReview: null
    });

    if (!s.reviewers.some(r => String(r).toLowerCase() === reviewerLower)) {
      s.reviewers.push(reviewerUsername);
    }

    // Advance status to under_review when a formal reviewer is assigned and the full paper is already uploaded
    if (type === 'formal_review' && s.status === 'full_paper_due' && hasFullPaperFile(s)) {
      s.status = 'under_review';
    }

    s.history.push({
      at: now(),
      text: `Assigned to ${reviewerUser.name || reviewerUsername} for ${type === 'screening_only' ? 'Screening Only' : 'Formal Review'}.`
    });
  });

  logActivity({
    actor: req.user,
    action: 'assign_reviewer',
    targetType: 'submission',
    targetId: item.id,
    details: `Assigned ${reviewerUsername} to ${item.id} (${type})`
  });

  createNotification({
    recipient: reviewerUsername,
    title: `New Review Assignment: ${item.id}`,
    message: `You have been assigned paper "${item.title}" for ${type === 'screening_only' ? 'Screening Only' : 'Formal Review'}. Deadline: ${deadline}`,
    link: '/dashboard',
    type: 'action'
  });

  const createdAssignment = (updated.reviewerAssignments || []).find(
    a => String(a.reviewerUsername || '').toLowerCase() === reviewerLower
  ) || null;
  dispatchEmail(mailer.notifyReviewerAssigned, {
    submission: updated,
    reviewer: reviewerUser,
    assignment: createdAssignment,
    deadline,
    instructions,
    workType: type
  });

  res.json(trackChairView(updated));
});

// Track Chair editorial recommendation
router.post('/submissions/:id/track-chair-recommendation', trackChair, (req, res) => {
  const item = load(req);
  ensureNotTerminal(item);
  const recInput = String(req.body?.recommendation || '').trim().toLowerCase();
  const recommendation = C.RECOMMENDATIONS.find(r => r.toLowerCase() === recInput) || req.body?.recommendation;
  const internalComments = text(req.body?.internalComments || req.body?.notes, 3000);
  const authorComments = text(req.body?.authorComments, 3000);

  if (!C.RECOMMENDATIONS.includes(recommendation)) {
    throw httpError(400, 'Please select a valid recommendation (Accept, Minor revision, Major revision, or Reject).');
  }

  const recObj = {
    round: item.round || 1,
    trackChair: req.user.username,
    trackChairName: req.user.name || req.user.username,
    recommendation,
    internalComments,
    authorComments,
    createdAt: now()
  };

  const updated = store.update(item.id, s => {
    if (!s.trackChairRecommendations) s.trackChairRecommendations = [];
    s.trackChairRecommendations.push(recObj);
    s.trackChairRecommendation = recObj;

    s.history.push({
      at: now(),
      text: `Track Chair submitted recommendation: ${recommendation}.`
    });
  });

  logActivity({
    actor: req.user,
    action: 'track_chair_recommendation',
    targetType: 'submission',
    targetId: item.id,
    details: `Track Chair ${req.user.name || req.user.username} recommended ${recommendation} for ${item.id}`
  });

  createNotification({
    recipient: 'admin',
    title: `Track Chair Recommendation for ${item.id}`,
    message: `${req.user.name || req.user.username} recommended "${recommendation}" for "${item.title}".`,
    link: `/dashboard?tab=submissions&id=${item.id}`,
    type: 'info'
  });

  res.json(trackChairView(updated));
});

// ==========================================
// 6. REVIEWER WORKFLOW APIs
// ==========================================

router.get('/reviewer/assignments', reviewer, (req, res) => {
  const submissions = store.all();
  const username = req.user.username;

  const assigned = submissions.filter(s => {
    return (s.reviewers && s.reviewers.includes(username)) ||
           (s.reviewerAssignments && s.reviewerAssignments.some(a => a.reviewerUsername === username));
  });

  res.json(assigned.map(s => reviewerView(s, username)));
});

// Reviewer updates assignment status (accept/decline)
router.post('/assignments/:id/status', reviewer, (req, res) => {
  const item = load(req);
  ensureNotTerminal(item);
  const status = req.body?.status; // 'accepted' | 'declined' | 'in_progress'

  if (!['accepted', 'declined', 'in_progress'].includes(status)) {
    throw httpError(400, 'Invalid assignment status.');
  }

  const updated = store.update(item.id, s => {
    const asg = (s.reviewerAssignments || []).find(a => a.reviewerUsername === req.user.username);
    if (asg) {
      asg.status = status;
      asg.updatedAt = now();
    }
    s.history.push({
      at: now(),
      text: `Reviewer ${req.user.name || req.user.username} marked assignment as: ${status}.`
    });
  });

  logActivity({
    actor: req.user,
    action: `assignment_${status}`,
    targetType: 'submission',
    targetId: item.id,
    details: `Reviewer ${req.user.username} updated status to ${status} for ${item.id}`
  });

  res.json(reviewerView(updated, req.user.username));
});

// Reviewer submits Screening Only assessment
router.post('/assignments/:id/screen', reviewer, (req, res) => {
  const item = load(req);
  ensureNotTerminal(item);
  const recommendation = req.body?.recommendation; // 'proceed' | 'reject' | 'flag_issues'
  const comments = text(req.body?.comments, 3000);

  if (!['proceed', 'reject', 'flag_issues'].includes(recommendation)) {
    throw httpError(400, 'Please select a screening recommendation (Proceed, Reject, or Flag Issues).');
  }

  let screeningResult;
  const updated = store.update(item.id, s => {
    if (!s.reviewerAssignments) s.reviewerAssignments = [];
    let asg = s.reviewerAssignments.find(a => a.reviewerUsername === req.user.username);
    if (!asg) {
      asg = {
        reviewerUsername: req.user.username,
        type: 'screening_only',
        assignedAt: now()
      };
      s.reviewerAssignments.push(asg);
    }

    screeningResult = {
      recommendation,
      comments,
      completedAt: now()
    };
    asg.status = 'screening_completed';
    asg.screeningResult = screeningResult;

    s.history.push({
      at: now(),
      text: `Reviewer completed preliminary screening with recommendation: ${recommendation}.`
    });
  });

  logActivity({
    actor: req.user,
    action: 'submit_screening',
    targetType: 'submission',
    targetId: item.id,
    details: `Reviewer ${req.user.username} submitted screening for ${item.id} (${recommendation})`
  });

  dispatchEmail(mailer.notifyReviewSubmittedToStaff, {
    submission: updated,
    reviewer: req.user,
    screeningResult,
    kind: 'screening_only'
  });

  res.json(reviewerView(updated, req.user.username));
});

// Reviewer submits Formal Review
router.post('/assignments/:id/review', reviewer, (req, res) => {
  const item = load(req);
  ensureNotTerminal(item);
  expectStatus(item, FORMAL_REVIEW_ELIGIBLE_STATUSES, 'Formal reviews can only be submitted while the paper is under review or awaiting revision.');
  const asgById = (item.reviewerAssignments || []).find(a => a.id === req.params.id);
  if (asgById && asgById.reviewerUsername !== req.user.username) {
    throw httpError(403, 'You are not assigned to this review assignment.');
  }
  const reviewerAsg = asgById || (item.reviewerAssignments || []).find(a => a.reviewerUsername === req.user.username);
  if (reviewerAsg && reviewerAsg.type === 'screening_only') {
    throw httpError(409, 'Screening-only assignments cannot submit a formal review.');
  }
  if (reviewerAsg && reviewerAsg.status === 'declined') {
    throw httpError(409, 'Cannot submit a formal review for a declined assignment.');
  }
  const b = req.body || {};
  const isDraft = b.draft === true || b.isDraft === true;

  const scores = {};
  for (const { key, label } of C.CRITERIA) {
    const val = Number(b.scores?.[key]);
    if (!isDraft && (!Number.isInteger(val) || val < 1 || val > 10)) {
      throw httpError(400, `Give ${label} a whole-number score from 1 to 10.`);
    }
    scores[key] = val || 0;
  }

  let recommendation = b.recommendation;
  if (!isDraft) {
    const matched = C.RECOMMENDATIONS.find(r => r.toLowerCase() === String(recommendation || '').toLowerCase());
    if (matched) {
      recommendation = matched;
    } else {
      throw httpError(400, 'Please choose an overall recommendation (Accept, Minor revision, Major revision, or Reject).');
    }
  }

  const comments = text(b.comments, 6000);
  const strengths = text(b.strengths, 3000);
  const weaknesses = text(b.weaknesses, 3000);
  const confidential = text(b.confidential, 3000);

  if (!isDraft && comments.length < 30) {
    throw httpError(400, 'Please write at least a few sentences of comments for the authors.');
  }

  const values = Object.values(scores).filter(v => v > 0);
  const avg = values.length > 0 ? Math.round((values.reduce((a, v) => a + v, 0) / values.length) * 10) / 10 : 0;

  const originalRemarks = isDraft ? null : {
    comments: comments || '',
    strengths: strengths || '',
    weaknesses: weaknesses || ''
  };

  const activeRound = item.round || 1;
  const reviewData = {
    reviewer: req.user.username,
    slot: (item.reviewers || []).indexOf(req.user.username) + 1 || 1,
    round: activeRound,
    scores,
    average: avg,
    recommendation: recommendation || 'Pending',
    comments,
    strengths,
    weaknesses,
    confidential,
    originalRemarks,
    approved: false,
    authorComments: comments,
    status: isDraft ? 'draft' : 'submitted',
    at: now()
  };

  const updated = store.update(item.id, s => {
    if (!s.reviews) s.reviews = [];
    const targetRound = s.round || 1;
    const prevReview = s.reviews.find(r => r.reviewer === req.user.username && r.round === targetRound);
    s.reviews = s.reviews.filter(r => !(r.reviewer === req.user.username && r.round === targetRound));

    if (!s.reviewerAssignments) s.reviewerAssignments = [];
    let asg = s.reviewerAssignments.find(a => a.reviewerUsername === req.user.username);
    if (!asg) {
      asg = {
        reviewerUsername: req.user.username,
        type: 'formal_review',
        assignedAt: now()
      };
      s.reviewerAssignments.push(asg);
    }

    const prevAsgSameRound = (asg.formalReview && (asg.formalReview.round || 1) === targetRound)
      ? asg.formalReview
      : null;
    const preservedOriginal = prevReview?.originalRemarks
      || prevAsgSameRound?.originalRemarks
      || (isDraft ? null : originalRemarks);

    reviewData.originalRemarks = preservedOriginal;
    s.reviews.push(reviewData);

    asg.status = isDraft ? 'in_progress' : 'review_submitted';
    asg.formalReview = {
      ...reviewData,
      round: targetRound,
      originalRemarks: preservedOriginal,
      approved: false,
      submittedAt: now(),
      releasedToAuthor: false
    };

    if (!isDraft) {
      s.history.push({
        at: now(),
        text: `Formal review submitted by reviewer.`
      });
    }
  });

  logActivity({
    actor: req.user,
    action: isDraft ? 'save_review_draft' : 'submit_formal_review',
    targetType: 'submission',
    targetId: item.id,
    details: `${isDraft ? 'Saved review draft' : 'Submitted formal review'} for ${item.id} (${recommendation})`
  });

  if (!isDraft) {
    createNotification({
      recipient: 'admin',
      title: `Formal Review Submitted for ${item.id}`,
      message: `Reviewer ${req.user.name || req.user.username} submitted a formal review (${recommendation}).`,
      link: `/dashboard?tab=submissions&id=${item.id}`,
      type: 'info'
    });

    const chairUsername = findTrackChairForSubmission(item);
    if (chairUsername) {
      createNotification({
        recipient: chairUsername,
        title: `Formal Review Submitted for ${item.id}`,
        message: `Reviewer ${req.user.name || req.user.username} submitted a formal review (${recommendation}). Please review and moderate remarks.`,
        link: `/dashboard?tab=submissions&id=${item.id}`,
        type: 'action'
      });
    }

    dispatchEmail(mailer.notifyReviewSubmittedToStaff, {
      submission: updated,
      review: reviewData,
      reviewer: req.user,
      kind: 'formal_review'
    });
  }

  res.json(reviewerView(updated, req.user.username));
});

// ==========================================
// 7. ADMIN SUBMISSIONS & EDITORIAL ACTIONS
// ==========================================

router.get('/submissions', (req, res) => {
  const list = store.all();
  let mapped;
  if (req.user.role === 'admin') {
    mapped = list.map(adminView);
  } else if (req.user.role === 'track_chair') {
    const chairTracks = getUserTracks(req.user);
    mapped = list.filter(s => chairTracks.some(ct => canonicalTrackMatches(ct, s.theme))).map(trackChairView);
  } else if (req.user.role === 'reviewer') {
    mapped = list.filter(s => (s.reviewers || []).includes(req.user.username)).map(s => reviewerView(s, req.user.username));
  } else {
    mapped = [];
  }

  const statusFilter = String(req.query.status || '').trim();
  const trackFilter = String(req.query.trackId || req.query.track || '').trim();
  const q = String(req.query.q || '').trim().toLowerCase();
  if (statusFilter) {
    mapped = mapped.filter(s => s.status === statusFilter);
  }
  if (trackFilter && trackFilter !== 'all') {
    const resolved = trackReports.resolveTrackByIdOrSlug(trackFilter);
    const targetTrack = resolved ? resolved.title : trackFilter;
    mapped = mapped.filter(s => canonicalTrackMatches(targetTrack, s.theme));
  }
  if (q) {
    mapped = mapped.filter(s => {
      const hay = [s.id, s.title, s.theme, s.contact?.name, s.contact?.email, s.presenter?.name]
        .filter(Boolean).join(' ').toLowerCase();
      return hay.includes(q);
    });
  }

  res.json(paginateItems(mapped, req.query));
});

router.get('/submissions/:id', (req, res) => {
  const item = load(req);
  if (req.user.role === 'admin') return res.json(adminView(item));
  if (req.user.role === 'track_chair') return res.json(trackChairView(item));
  return res.json(reviewerView(item, req.user.username));
});

router.get('/submissions/:id/blind-pdf', async (req, res, next) => {
  try {
    const item = load(req);
    const pdfBuf = await generateBlindPdf(item);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${item.id}-Blind-Review.pdf"`);
    res.send(pdfBuf);
  } catch (err) {
    next(err);
  }
});

router.get('/submissions/:id/files/:storedName', async (req, res, next) => {
  try {
    const item = load(req);
    const file = (item.files || []).find(f => f.storedName === req.params.storedName);
    if (!file) throw httpError(404, 'File not found.');

    if (file.kind === 'fee-proof' && req.user?.role !== 'admin') {
      throw httpError(403, 'Payment proof is accessible exclusively to Administrator.');
    }
    
    if (req.user.role === 'reviewer') {
      const BLIND_REVIEWABLE_KINDS = new Set(['initial-pdf', 'abstract', 'paper-pdf', 'paper-docx', 'response']);
      if (!BLIND_REVIEWABLE_KINDS.has(file.kind)) {
        throw httpError(403, 'Reviewers cannot access camera-ready or author identity files.');
      }

      const filePath = path.join(UPLOAD_DIR, file.storedName);
      const ext = (path.extname(file.storedName) || path.extname(file.originalName || '') || '.pdf').toLowerCase();
      const blindFilename = `${item.id}-v${file.round || 0}${ext}`;

      if (ext === '.docx') {
        if (!file.storedName.startsWith('demo-') && fs.existsSync(filePath)) {
          // Deep OOXML anonymization for double-blind compliance
          let outBuf = fs.readFileSync(filePath);
          try {
            const zip = new AdmZip(outBuf);
            let modified = false;

            const coreEntry = zip.getEntry('docProps/core.xml');
            if (coreEntry) {
              let coreXml = coreEntry.getData().toString('utf8');
              coreXml = coreXml
                .replace(/<dc:creator[^>]*>[\s\S]*?<\/dc:creator>/gi, '<dc:creator>Anonymous Author</dc:creator>')
                .replace(/<cp:lastModifiedBy[^>]*>[\s\S]*?<\/cp:lastModifiedBy>/gi, '<cp:lastModifiedBy>SITED Review System</cp:lastModifiedBy>');
              zip.updateFile('docProps/core.xml', Buffer.from(coreXml, 'utf8'));
              modified = true;
            }

            const appEntry = zip.getEntry('docProps/app.xml');
            if (appEntry) {
              let appXml = appEntry.getData().toString('utf8');
              appXml = appXml
                .replace(/<Company[^>]*>[\s\S]*?<\/Company>/gi, '<Company></Company>')
                .replace(/<Manager[^>]*>[\s\S]*?<\/Manager>/gi, '<Manager></Manager>')
                .replace(/<HyperlinkBase[^>]*>[\s\S]*?<\/HyperlinkBase>/gi, '<HyperlinkBase></HyperlinkBase>');
              zip.updateFile('docProps/app.xml', Buffer.from(appXml, 'utf8'));
              modified = true;
            }

            if (zip.getEntry('docProps/custom.xml')) {
              zip.deleteFile('docProps/custom.xml');
              modified = true;
            }

            for (const entry of zip.getEntries()) {
              if (/^word\/(comments|document|commentsExtended|commentsIds|header\d*|footer\d*)\.xml$/i.test(entry.entryName)) {
                const origXml = entry.getData().toString('utf8');
                const cleanXml = origXml
                  .replace(/w:author\s*=\s*(?:"[^"]*"|'[^']*')/gi, 'w:author="Reviewer"')
                  .replace(/w:initials\s*=\s*(?:"[^"]*"|'[^']*')/gi, 'w:initials="R"');
                if (cleanXml !== origXml) {
                  zip.updateFile(entry.entryName, Buffer.from(cleanXml, 'utf8'));
                  modified = true;
                }
              }
            }

            if (modified) {
              outBuf = zip.toBuffer();
            }
          } catch {
            // Keep original buffer if not a standard OOXML zip (e.g. minimal test fixture)
          }
          res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
          res.setHeader('Content-Disposition', `attachment; filename="${blindFilename}"`);
          return res.send(outBuf);
        }
        // Fallback to generated blind PDF if demo Word file does not exist on disk
        const blindBuf = await generateBlindPdf(item);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${item.id}-v${file.round || 0}.pdf"`);
        return res.send(blindBuf);
      }

      if (file.storedName.startsWith('demo-') || !fs.existsSync(filePath) || (fs.existsSync(filePath) && fs.statSync(filePath).size < 1000)) {
        const blindBuf = await generateBlindPdf(item);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${item.id}-v${file.round || 0}.pdf"`);
        return res.send(blindBuf);
      }
      return res.download(filePath, blindFilename);
    }
    res.download(path.join(UPLOAD_DIR, file.storedName), file.originalName || file.storedName);
  } catch (err) {
    next(err);
  }
});

// Abstract screening endpoint (Admin & Track Chair)
router.post('/submissions/:id/abstract', requireStaff('admin', 'track_chair'), (req, res) => {
  const item = load(req);
  ensureNotTerminal(item);
  expectStatus(item, ['abstract_review'], 'This abstract has already been screened.');
  const decision = req.body?.decision;
  const note = text(req.body?.note, 3000);
  if (!['accept', 'decline', 'approve', 'reject'].includes(decision)) throw httpError(400, 'Choose accept or decline.');
  const isAccept = decision === 'accept' || decision === 'approve';

  const fullDueStr = conferenceSettings.formatHumanDate(conferenceSettings.getSettings().dates?.fullPaperDeadline || '2027-01-31');
  const updated = store.update(item.id, s => {
    s.status = isAccept ? 'full_paper_due' : 'abstract_declined';
    s.history.push({
      at: now(),
      text: isAccept ? `Abstract accepted. Full paper invited (due ${fullDueStr}).` : 'Abstract not accepted for SITED 2027.',
      note
    });
    s.abstractScreening = {
      status: isAccept ? 'approved' : 'rejected',
      comments: note,
      decidedBy: req.user.username,
      decidedAt: now()
    };
  });

  logActivity({
    actor: req.user,
    action: isAccept ? 'screen_abstract_approve' : 'screen_abstract_reject',
    targetType: 'submission',
    targetId: item.id,
    details: `${req.user.name || req.user.username} screened abstract: ${isAccept ? 'Accepted' : 'Declined'}`
  });

  const authorTarget = item.authorUsername || item.contact?.email;
  if (authorTarget) {
    createNotification({
      recipient: authorTarget,
      title: isAccept ? `Abstract Accepted – ${item.id}` : `Abstract Screening Update – ${item.id}`,
      message: isAccept ? `Congratulations! Your abstract for "${item.title}" was accepted. Please submit your full paper manuscript.` : `Your abstract for "${item.title}" was not accepted.`,
      link: '/dashboard',
      type: isAccept ? 'success' : 'warning'
    });
  }

  dispatchEmail(mailer.notifyAuthorDecision, {
    submission: updated,
    stage: 'abstract_screening',
    decision: updated.status,
    status: updated.status,
    comments: note,
    note,
    deadline: isAccept ? fullDueStr : ''
  });

  res.json(req.user.role === 'admin' ? adminView(updated) : trackChairView(updated));
});

// Send Reminder to Corresponding Author (Track Chair, Reviewer, Admin)
router.get('/submissions/:id/reminders', requireStaff('track_chair', 'reviewer', 'admin'), (req, res) => {
  const item = load(req);
  const reminders = Array.isArray(item.reminders) ? item.reminders : [];
  if (req.user.role === 'reviewer') {
    const mine = reminders
      .filter(r => String(r.sender || '').toLowerCase() === String(req.user.username || '').toLowerCase())
      .map(({ recipient, recipientName, recipientUsername, ...safe }) => safe);
    return res.json(mine);
  }
  res.json(reminders);
});

router.post('/submissions/:id/reminder', requireStaff('track_chair', 'reviewer', 'admin'), async (req, res, next) => {
  try {
    const item = load(req);
    ensureNotTerminal(item);
    if (['rejected', 'abstract_declined'].includes(item.status)) {
      throw httpError(409, 'Reminders cannot be sent for closed or declined submissions.');
    }

    if (req.user.role === 'reviewer') {
      const revAsg = (item.reviewerAssignments || []).find(
        a => String(a.reviewerUsername || '').toLowerCase() === String(req.user.username || '').toLowerCase()
      );
      if (revAsg && revAsg.status === 'declined') {
        throw httpError(409, 'Cannot send a reminder for a declined review assignment.');
      }
    }

    const note = text(req.body?.note, 2000);
    const requestId = text(req.body?.requestId, 100);
    const senderLower = String(req.user.username || '').toLowerCase();
    const existingReminders = Array.isArray(item.reminders) ? item.reminders : [];

    // Prevent duplicate accidental submissions (matching requestId or identical sender/note within 15s)
    const nowMs = Date.now();
    const isDuplicate = existingReminders.some(r => {
      if (requestId && r.requestId && r.requestId === requestId) return true;
      if (String(r.sender || '').toLowerCase() !== senderLower) return false;
      const sentMs = Date.parse(r.sentAt || '');
      return Number.isFinite(sentMs) && (nowMs - sentMs) < 15000 && String(r.note || '').trim() === note;
    });
    if (isDuplicate) {
      throw httpError(409, 'A reminder with the same details was just sent for this paper. Please wait a moment before sending another.');
    }

    const authorRecipient = mailer.resolveAuthorRecipient(item);
    const notifRecipients = new Set();
    if (item.authorUsername) notifRecipients.add(String(item.authorUsername).trim().toLowerCase());
    if (authorRecipient?.email) {
      notifRecipients.add(authorRecipient.email);
      const matchedUser = users.findUser(authorRecipient.email);
      if (matchedUser?.username) notifRecipients.add(String(matchedUser.username).trim().toLowerCase());
    }
    if (item.contact?.email) notifRecipients.add(String(item.contact.email).trim().toLowerCase());

    if (!authorRecipient && notifRecipients.size === 0) {
      throw httpError(400, 'No corresponding author contact is available for this submission.');
    }

    const isReviewer = req.user.role === 'reviewer';
    const senderLabel = isReviewer
      ? 'Assigned Peer Reviewer'
      : req.user.role === 'track_chair'
        ? `Track Chair (${req.user.name || req.user.username})`
        : `Conference Admin (${req.user.name || req.user.username})`;

    let safeNoteForAuthor = note;
    if (isReviewer && note) {
      const senderTokens = [req.user.username, req.user.name, req.user.email].filter(Boolean);
      for (const tok of senderTokens) {
        const cleanTok = String(tok).trim();
        if (cleanTok.length >= 3) {
          const escaped = cleanTok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          safeNoteForAuthor = safeNoteForAuthor.replace(new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`, 'gi'), 'a peer reviewer');
        }
      }
    }

    const notifTitle = isReviewer
      ? `Reminder from Peer Reviewer: ${item.id}`
      : `Reminder from ${req.user.role === 'track_chair' ? 'Track Chair' : 'Committee'}: ${item.id}`;
    const notifMessage = isReviewer
      ? `An assigned peer reviewer sent a reminder regarding "${item.title}"${safeNoteForAuthor ? `: ${safeNoteForAuthor}` : '. Please check your Author Dashboard / Tracker.'}`
      : `${senderLabel} sent a reminder regarding "${item.title}"${note ? `: ${note}` : '. Please check your Author Dashboard / Tracker.'}`;

    let notificationSent = false;
    for (const target of notifRecipients) {
      const createdNotif = createNotification({
        recipient: target,
        title: notifTitle,
        message: notifMessage,
        link: '/dashboard',
        type: 'action'
      });
      if (createdNotif) notificationSent = true;
    }

    const emailResult = await mailer.notifyAuthorReminder({
      submission: item,
      sender: req.user,
      note
    });
    const emailSent = Boolean(emailResult?.ok && !emailResult?.skipped);
    const emailStatus = emailResult?.ok
      ? (emailResult?.skipped ? `skipped:${emailResult.reason}` : 'sent')
      : `failed:${emailResult?.error || 'unknown'}`;

    const sentAtIso = now();
    const reminderRecord = {
      id: `rem_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      paperId: item.id,
      submissionId: item.id,
      sender: req.user.username,
      senderName: req.user.name || req.user.username,
      senderRole: req.user.role,
      recipient: authorRecipient?.email || item.contact?.email || item.authorUsername || '',
      recipientName: authorRecipient?.name || item.contact?.name || '',
      recipientUsername: item.authorUsername || '',
      note,
      sentAt: sentAtIso,
      emailSent,
      emailStatus,
      notificationSent,
      ...(requestId ? { requestId } : {})
    };

    const updated = store.update(item.id, s => {
      if (!Array.isArray(s.reminders)) s.reminders = [];
      s.reminders.push(reminderRecord);
      s.history.push({
        at: sentAtIso,
        text: isReviewer
          ? 'Reminder sent to corresponding author by a peer reviewer.'
          : `Reminder sent to corresponding author by ${senderLabel}.`,
        note: isReviewer ? safeNoteForAuthor : note
      });
    });

    logActivity({
      actor: req.user,
      action: 'send_author_reminder',
      targetType: 'submission',
      targetId: item.id,
      details: `${req.user.role} ${req.user.username} sent reminder for ${item.id}${note ? ` (with note)` : ' (no note)'}`
    });

    if (isReviewer) {
      const { recipient, recipientName, recipientUsername, ...safeReminder } = reminderRecord;
      const revMsg = emailSent
        ? 'Reminder notification and email delivered to the corresponding author.'
        : emailStatus === 'skipped:smtp_not_configured'
          ? 'Portal reminder delivered to author, but email was skipped because SMTP/Gmail is not configured in Admin Settings.'
          : emailStatus === 'skipped:smtp_disabled'
            ? 'Portal reminder delivered to author, but email sending is currently disabled in Admin Settings.'
            : `Portal reminder delivered to author, but email delivery could not complete (${emailStatus}).`;
      return res.status(201).json({
        ok: true,
        message: revMsg,
        emailSent,
        emailStatus,
        reminder: {
          ...safeReminder,
          recipientMasked: 'Corresponding Author (Double-Blind)'
        },
        view: reviewerView(updated, req.user.username)
      });
    }

    const recipientLabel = reminderRecord.recipientName
      ? `${reminderRecord.recipientName} (${reminderRecord.recipient})`
      : reminderRecord.recipient;
    const staffMsg = emailSent
      ? `Reminder notification and email delivered to ${recipientLabel}.`
      : emailStatus === 'skipped:smtp_not_configured'
        ? `Portal reminder sent to ${recipientLabel}, but email was NOT sent because SMTP / Gmail is not configured in Admin → Settings.`
        : emailStatus === 'skipped:smtp_disabled'
          ? `Portal reminder sent to ${recipientLabel}, but email sending is disabled in Admin → Settings.`
          : `Portal reminder sent to ${recipientLabel}, but email delivery failed (${emailStatus}).`;

    res.status(201).json({
      ok: true,
      message: staffMsg,
      emailSent,
      emailStatus,
      reminder: reminderRecord,
      submission: req.user.role === 'admin' ? adminView(updated) : trackChairView(updated)
    });
  } catch (err) {
    next(err);
  }
});

// Assign Reviewers endpoint (Admin & Track Chair)
router.post('/submissions/:id/reviewers', requireStaff('admin', 'track_chair'), (req, res) => {
  const item = load(req);
  ensureNotTerminal(item);

  const rawList = Array.isArray(req.body?.reviewers) ? req.body.reviewers.map(r => String(r).trim()).filter(Boolean) : [];

  // Validate each reviewer, normalize to canonical username, deduplicate case-insensitively, and check COI
  const seenCanon = new Set();
  const reviewersList = [];
  const resolvedUsers = new Map();
  for (const rev of rawList) {
    const revUser = users.findUser(rev);
    if (!revUser || revUser.role !== 'reviewer') {
      throw httpError(400, `Invalid reviewer account: ${rev}`);
    }
    if (revUser.active === false || revUser.approved === false) {
      throw httpError(400, `Reviewer account is inactive or not approved: ${rev}`);
    }
    if (isTestReviewerAccount(rev) || isTestReviewerAccount(revUser.username)) {
      throw httpError(400, 'Cannot assign test accounts.');
    }
    if (req.user.role === 'track_chair') {
      const chairTracks = getUserTracks(req.user);
      if (!userMatchesAnyTrack(revUser, chairTracks) || !userMatchesAnyTrack(revUser, [item.theme])) {
        throw httpError(403, `Reviewer ${revUser.name || revUser.username} is outside your assigned track and cannot be assigned.`);
      }
    }
    if (checkReviewerConflictOfInterest(item, revUser)) {
      throw httpError(409, 'Conflict of interest: Cannot assign submission author or co-author as reviewer.');
    }
    const canon = revUser.username;
    const canonLower = canon.toLowerCase();
    if (!seenCanon.has(canonLower)) {
      seenCanon.add(canonLower);
      reviewersList.push(canon);
      resolvedUsers.set(canonLower, revUser);
    }
  }

  const previouslyAssigned = new Set([
    ...(item.reviewers || []).map(r => String(r || '').trim().toLowerCase()),
    ...(item.reviewerAssignments || []).map(a => String(a.reviewerUsername || '').trim().toLowerCase())
  ].filter(Boolean));

  const addingNewReviewers = reviewersList.some(r => !previouslyAssigned.has(r.toLowerCase()));
  if (addingNewReviewers && !FORMAL_REVIEW_ELIGIBLE_STATUSES.includes(item.status)) {
    throw httpError(
      409,
      item.status === 'abstract_review'
        ? 'Formal reviewers can only be assigned after the abstract is approved or a full paper is requested.'
        : 'Formal reviewers can only be assigned while the paper is under review, awaiting full paper, or awaiting revision.'
    );
  }

  const updated = store.update(item.id, s => {
    s.reviewers = reviewersList;
    if (!s.reviewerAssignments) s.reviewerAssignments = [];

    // Prune assignments for reviewers removed from reviewersList
    s.reviewerAssignments = s.reviewerAssignments.filter(a =>
      a.reviewerUsername && seenCanon.has(String(a.reviewerUsername).toLowerCase())
    );

    // Add assignments for newly added reviewers
    for (const rev of reviewersList) {
      const revLower = rev.toLowerCase();
      if (!s.reviewerAssignments.some(a => String(a.reviewerUsername || '').toLowerCase() === revLower)) {
        const revUser = resolvedUsers.get(revLower);
        s.reviewerAssignments.push({
          id: `asg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          reviewerUsername: rev,
          reviewerName: revUser?.name || rev,
          workType: 'formal_review',
          assignedAt: now(),
          assignedBy: req.user.username,
          status: 'pending'
        });
      }
    }

    // Strictly deduplicate reviewerAssignments (case-insensitive)
    const seen = new Set();
    s.reviewerAssignments = s.reviewerAssignments.filter(a => {
      if (!a.reviewerUsername) return false;
      const lower = String(a.reviewerUsername).toLowerCase();
      if (seen.has(lower)) return false;
      seen.add(lower);
      return true;
    });

    // Synchronize status to under_review when formal reviewers are assigned and full paper is already uploaded
    if (reviewersList.length > 0 && s.status === 'full_paper_due' && hasFullPaperFile(s)) {
      s.status = 'under_review';
    }
  });

  logActivity({
    actor: req.user,
    action: 'assign_reviewers',
    targetType: 'submission',
    targetId: item.id,
    details: `${req.user.name || req.user.username} updated reviewers: ${reviewersList.join(', ')}`
  });

  for (const rev of reviewersList) {
    const revLower = rev.toLowerCase();
    if (previouslyAssigned.has(revLower)) continue;
    const revUser = resolvedUsers.get(revLower);
    const createdAsg = (updated.reviewerAssignments || []).find(
      a => String(a.reviewerUsername || '').toLowerCase() === revLower
    ) || null;
    dispatchEmail(mailer.notifyReviewerAssigned, {
      submission: updated,
      reviewer: revUser || rev,
      assignment: createdAsg,
      workType: createdAsg?.workType || createdAsg?.type || 'formal_review'
    });
  }

  res.json(req.user.role === 'admin' ? adminView(updated) : trackChairView(updated));
});

// Submit Formal Peer Review (Reviewer)
router.post('/submissions/:id/reviews', reviewer, (req, res) => {
  const item = load(req);
  ensureNotTerminal(item);
  expectStatus(item, FORMAL_REVIEW_ELIGIBLE_STATUSES, 'Formal reviews can only be submitted while the paper is under review or awaiting revision.');

  const isAssigned = (item.reviewers || []).includes(req.user.username) || 
                     (item.reviewerAssignments || []).some(a => a.reviewerUsername === req.user.username);
  if (!isAssigned) {
    throw httpError(403, 'You are not assigned to review this paper.');
  }

  const reviewerAsg = (item.reviewerAssignments || []).find(a => a.reviewerUsername === req.user.username);
  if (reviewerAsg && reviewerAsg.type === 'screening_only') {
    throw httpError(409, 'Screening-only assignments cannot submit a formal review.');
  }
  if (reviewerAsg && reviewerAsg.status === 'declined') {
    throw httpError(409, 'Cannot submit a formal review for a declined assignment.');
  }

  const isDraft = req.body?.draft === true || req.body?.isDraft === true;
  const scores = req.body?.scores || {};
  const rec = req.body?.recommendation;
  const comments = text(req.body?.comments, 6000);
  const strengths = text(req.body?.strengths, 3000);
  const weaknesses = text(req.body?.weaknesses, 3000);
  const confidential = text(req.body?.confidential, 3000);
  if (!isDraft && !rec) throw httpError(400, 'Recommendation is required.');
  if (!isDraft && !comments) throw httpError(400, 'Constructive comments for the authors are required.');

  const values = Object.values(scores).map(Number).filter(n => !isNaN(n));
  const avg = values.length ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10 : 0;
  const slot = Math.max(1, (item.reviewers || []).indexOf(req.user.username) + 1);
  const round = item.round || 1;

  const originalRemarks = isDraft ? null : {
    comments: comments || '',
    strengths: strengths || '',
    weaknesses: weaknesses || ''
  };

  let reviewObj;
  const updated = store.update(item.id, s => {
    if (!s.reviewers) s.reviewers = [];
    if (!s.reviewers.includes(req.user.username)) s.reviewers.push(req.user.username);

    if (!s.reviews) s.reviews = [];
    const existingIdx = s.reviews.findIndex(r => r.reviewer === req.user.username && r.round === round);
    const prevReview = existingIdx >= 0 ? s.reviews[existingIdx] : null;
    const asg = s.reviewerAssignments
      ? s.reviewerAssignments.find(a => a.reviewerUsername === req.user.username)
      : null;
    const prevAsgSameRound = (asg && asg.formalReview && (asg.formalReview.round || 1) === round)
      ? asg.formalReview
      : null;
    const preservedOriginal = prevReview?.originalRemarks
      || prevAsgSameRound?.originalRemarks
      || (isDraft ? null : originalRemarks);

    reviewObj = {
      reviewer: req.user.username,
      slot,
      round,
      scores,
      average: avg,
      recommendation: rec || 'Pending',
      comments,
      strengths,
      weaknesses,
      confidential,
      originalRemarks: preservedOriginal,
      approved: false,
      status: isDraft ? 'draft' : 'submitted',
      at: now()
    };
    if (existingIdx >= 0) s.reviews[existingIdx] = reviewObj;
    else s.reviews.push(reviewObj);

    if (asg) {
      asg.status = isDraft ? 'in_progress' : 'review_submitted';
      asg.formalReview = {
        round,
        scores,
        average: avg,
        recommendation: rec || 'Pending',
        authorComments: comments,
        comments,
        strengths,
        weaknesses,
        confidentialComments: confidential,
        confidential,
        originalRemarks: preservedOriginal,
        approved: false,
        status: isDraft ? 'draft' : 'submitted',
        submittedAt: now()
      };
    }
  });

  logActivity({
    actor: req.user,
    action: isDraft ? 'save_review_draft' : 'submit_formal_review',
    targetType: 'submission',
    targetId: item.id,
    details: isDraft
      ? `Reviewer ${req.user.username} saved review draft for ${item.id}`
      : `Reviewer ${req.user.username} submitted review for ${item.id} (Avg: ${avg}, Rec: ${rec})`
  });

  if (!isDraft) {
    createNotification({
      recipient: 'admin',
      title: `Formal Review Submitted for ${item.id}`,
      message: `Reviewer ${req.user.name || req.user.username} submitted a formal review (${rec}).`,
      link: `/dashboard?tab=submissions&id=${item.id}`,
      type: 'info'
    });

    const chairUsername = findTrackChairForSubmission(item);
    if (chairUsername) {
      createNotification({
        recipient: chairUsername,
        title: `Formal Review Submitted for ${item.id}`,
        message: `Reviewer ${req.user.name || req.user.username} submitted a formal review (${rec}). Please review and moderate remarks.`,
        link: `/dashboard?tab=submissions&id=${item.id}`,
        type: 'action'
      });
    }

    dispatchEmail(mailer.notifyReviewSubmittedToStaff, {
      submission: updated,
      review: reviewObj,
      reviewer: req.user,
      kind: 'formal_review'
    });
  }

  res.json(reviewObj);
});

// Track Chair Moderation of Reviewer Remarks
const handleRemarksModeration = (req, res) => {
  const item = load(req);
  ensureNotTerminal(item);

  const targetId = req.params.reviewId || req.body?.reviewId || req.body?.reviewer;
  
  if (!item.reviews || item.reviews.length === 0) {
    throw httpError(404, 'No reviews found on this submission.');
  }

  const targetRound = req.body?.round !== undefined ? Number(req.body.round) : (item.round || 1);
  let review = null;
  if (targetId) {
    review = item.reviews.find(r =>
      (r.reviewer === targetId || r.id === targetId || String(r.slot) === String(targetId)) &&
      r.round === targetRound
    );
    if (!review && req.body?.round === undefined) {
      const matches = item.reviews.filter(r => r.reviewer === targetId || r.id === targetId || String(r.slot) === String(targetId));
      if (matches.length > 0) {
        review = matches.sort((a, b) => (b.round || 0) - (a.round || 0))[0];
      }
    }
  }
  if (!review && !targetId && req.body?.round === undefined && item.reviews.length === 1) {
    review = item.reviews[0];
  }
  if (!review) {
    throw httpError(404, 'Review not found.');
  }

  const b = req.body || {};
  const approved = b.approved !== undefined ? Boolean(b.approved) : true;

  // Snapshot original remarks immutably if not yet preserved
  const originalRemarks = review.originalRemarks || {
    comments: review.comments || '',
    strengths: review.strengths || '',
    weaknesses: review.weaknesses || ''
  };

  const editedRemarks = {
    comments: b.comments !== undefined ? text(b.comments, 6000) : (review.editedRemarks?.comments || review.comments || ''),
    strengths: b.strengths !== undefined ? text(b.strengths, 3000) : (review.editedRemarks?.strengths || review.strengths || ''),
    weaknesses: b.weaknesses !== undefined ? text(b.weaknesses, 3000) : (review.editedRemarks?.weaknesses || review.weaknesses || '')
  };

  const updatedReview = {
    ...review,
    comments: editedRemarks.comments,
    strengths: editedRemarks.strengths,
    weaknesses: editedRemarks.weaknesses,
    authorComments: editedRemarks.comments,
    originalRemarks,
    editedRemarks,
    moderatedBy: req.user.username,
    moderatedByName: req.user.name || req.user.username,
    moderatedAt: now(),
    approved
  };

  store.update(item.id, s => {
    const idx = (s.reviews || []).findIndex(r => r.reviewer === review.reviewer && r.round === review.round);
    if (idx >= 0) s.reviews[idx] = updatedReview;

    if (s.reviewerAssignments) {
      const asg = s.reviewerAssignments.find(a => a.reviewerUsername === review.reviewer);
      if (asg && asg.formalReview && (asg.formalReview.round || 1) === (review.round || 1)) {
        asg.formalReview.comments = editedRemarks.comments;
        asg.formalReview.authorComments = editedRemarks.comments;
        asg.formalReview.strengths = editedRemarks.strengths;
        asg.formalReview.weaknesses = editedRemarks.weaknesses;
        asg.formalReview.originalRemarks = originalRemarks;
        asg.formalReview.editedRemarks = editedRemarks;
        asg.formalReview.moderatedBy = req.user.username;
        asg.formalReview.moderatedAt = now();
        asg.formalReview.approved = approved;
      }
    }

    s.history.push({
      at: now(),
      text: `Reviewer remarks ${approved ? 'moderated and approved' : 'moderated'} by Track Chair (${req.user.name || req.user.username}).`
    });
  });

  logActivity({
    actor: req.user,
    action: 'moderate_reviewer_remarks',
    targetType: 'submission',
    targetId: item.id,
    details: `${req.user.role === 'admin' ? 'Admin' : 'Track Chair'} ${req.user.username} moderated remarks for reviewer ${review.reviewer} on ${item.id} (approved: ${approved})`
  });

  res.json(updatedReview);
};

router.post('/submissions/:id/reviews/:reviewId/remarks', trackChair, handleRemarksModeration);
router.post('/submissions/:id/approve-remarks', trackChair, handleRemarksModeration);

// Admin final decision
router.post('/submissions/:id/decision', admin, (req, res) => {
  const item = load(req);
  ensureNotTerminal(item);
  if (item.status === 'abstract_review' || C.STATUS[item.status]?.closed) {
    throw httpError(409, 'Editorial decision cannot be issued in the current submission status.');
  }

  const decision = req.body?.decision; // 'accept' | 'minor' | 'major' | 'reject'
  const status = C.DECISIONS[decision];
  if (!status) throw httpError(400, 'Choose accept, minor revision, major revision or reject.');

  const currentRound = item.round || 1;
  const submittedRoundReviews = (item.reviews || []).filter(r => r.round === currentRound && r.status !== 'draft');
  const hasChairRec = Boolean(
    (item.trackChairRecommendations || []).some(rec => (rec.round || 1) === currentRound && rec.recommendation) ||
    (item.trackChairRecommendation?.recommendation && (item.trackChairRecommendation.round || 1) === currentRound)
  );
  if (req.body?.force !== true) {
    if (['under_review', 'minor_revision', 'major_revision'].includes(item.status)) {
      if (submittedRoundReviews.length < 1 && !hasChairRec) {
        throw httpError(409, 'At least 1 review or Track Chair recommendation is required before making a decision.');
      }
    }

    // Enforce Track Chair review & approval on all submitted peer reviews in this round
    const unapproved = submittedRoundReviews.filter(r => r.approved !== true);
    if (unapproved.length > 0) {
      throw httpError(409, 'Peer reviewer remarks must be reviewed and approved by the Track Chair before publishing an editorial decision.');
    }
  }

  const note = text(req.body?.note, 4000);
  const releaseReviews = req.body?.releaseReviews === true;

  const camDueStr = conferenceSettings.formatHumanDate(conferenceSettings.getSettings().dates?.cameraReadyDeadline || '2027-02-27');
  const messages = {
    accepted: `Paper accepted. Camera-ready files due ${camDueStr}.`,
    minor_revision: 'Minor revision requested.',
    major_revision: 'Major revision requested.',
    rejected: 'Paper not accepted.'
  };

  const updated = store.update(item.id, s => {
    s.status = status;
    if (!s.decisions) s.decisions = [];
    s.decisions.push({ round: s.round || 0, decision, note, at: now() });
    s.history.push({ at: now(), text: messages[status], note });

    s.finalDecision = {
      decision: status,
      releasedToAuthor: true,
      commentsForAuthor: note,
      decidedBy: req.user.username,
      decidedAt: now()
    };

    if (releaseReviews && s.reviewerAssignments) {
      for (const asg of s.reviewerAssignments) {
        if (asg.formalReview) asg.formalReview.releasedToAuthor = true;
      }
    }
  });

  logActivity({
    actor: req.user,
    action: `publish_decision_${status}`,
    targetType: 'submission',
    targetId: item.id,
    details: `Admin published decision: ${status} for ${item.id}`,
    prevValue: item.status,
    newValue: status
  });

  const authorTarget = item.authorUsername || item.contact?.email;
  if (authorTarget) {
    createNotification({
      recipient: authorTarget,
      title: `Editorial Decision for ${item.id}`,
      message: `A decision has been published for your paper "${item.title}": ${messages[status]}`,
      link: '/dashboard',
      type: status === 'accepted' ? 'success' : status === 'rejected' ? 'warning' : 'action'
    });
  }

  const approvedRoundReviews = (updated.reviews || []).filter(
    r => r.approved === true && (r.round || 1) === currentRound && r.status !== 'draft'
  );
  dispatchEmail(mailer.notifyAuthorDecision, {
    submission: updated,
    stage: 'editorial_decision',
    decision,
    status,
    comments: messages[status],
    note,
    deadline: status === 'accepted' ? camDueStr : '',
    reviews: approvedRoundReviews,
    includeApprovedReviews: true
  });

  res.json(adminView(updated));
});

// Admin fee management
router.post('/submissions/:id/fee', admin, (req, res) => {
  const item = load(req);
  ensureNotTerminal(item);
  const verified = req.body?.verified === true;
  const hasProof = (item.files || []).some(f => f.kind === 'fee-proof');
  if (verified && !hasProof) throw httpError(409, 'There is no proof of payment on file yet.');

  const updated = store.update(item.id, s => {
    if (!s.fee) s.fee = {};
    s.fee.status = verified ? 'verified' : hasProof ? 'proof_uploaded' : 'unpaid';
    if (verified) s.history.push({ at: now(), text: 'Registration fee verified.' });
  });

  logActivity({
    actor: req.user,
    action: 'verify_fee',
    targetType: 'submission',
    targetId: item.id,
    details: `Admin set fee status to ${updated.fee.status} for ${item.id}`
  });

  res.json(adminView(updated));
});

// Track Chair camera-ready track verification
router.post('/submissions/:id/camera-ready-track', trackChair, (req, res) => {
  const item = load(req);
  ensureNotTerminal(item);
  expectStatus(item, ['camera_ready_track_check', 'camera_ready_check'], 'There are no camera-ready files waiting for track verification.');
  const action = req.body?.action; // 'approve' | 'request_corrections' | 'request_revision'
  const comments = text(req.body?.comments || req.body?.note, 3000);

  if (!['approve', 'request_corrections', 'request_revision'].includes(action)) {
    throw httpError(400, 'Choose approve or request corrections.');
  }

  const updated = store.update(item.id, s => {
    if (action === 'approve') {
      s.status = 'camera_ready_admin_check';
      s.trackChairCameraReady = {
        status: 'approved',
        verifiedBy: req.user.username,
        verifiedByName: req.user.name || req.user.username,
        verifiedAt: now(),
        comments
      };
      s.history.push({
        at: now(),
        text: 'Camera-ready files verified and approved by Track Chair.',
        note: comments
      });
    } else {
      s.status = 'accepted';
      s.trackChairCameraReady = {
        status: 'corrections_requested',
        verifiedBy: req.user.username,
        verifiedByName: req.user.name || req.user.username,
        verifiedAt: now(),
        comments
      };
      s.history.push({
        at: now(),
        text: 'Camera-ready corrections requested by Track Chair.',
        note: comments
      });
    }
  });

  logActivity({
    actor: req.user,
    action: `camera_ready_track_${action}`,
    targetType: 'submission',
    targetId: item.id,
    details: `Track Chair ${req.user.name || req.user.username} ${action}d camera-ready for ${item.id}`
  });

  if (action === 'approve') {
    createNotification({
      recipient: 'admin',
      title: `Camera-Ready Track Approved: ${item.id}`,
      message: `Track Chair ${req.user.name || req.user.username} verified camera-ready files for "${item.title}". Awaiting final admin proceedings confirmation.`,
      link: `/dashboard?tab=submissions&id=${item.id}`,
      type: 'action'
    });
    dispatchEmail(mailer.notifyAdminCameraReadyVerified, {
      submission: updated,
      verifiedBy: req.user.name || req.user.username,
      comments
    });
  } else {
    const authorTarget = item.authorUsername || item.contact?.email;
    if (authorTarget) {
      createNotification({
        recipient: authorTarget,
        title: `Camera-Ready Corrections Needed: ${item.id}`,
        message: `Track Chair requested corrections for your camera-ready submission "${item.title}": ${comments || 'Please re-upload corrected files.'}`,
        link: `/tracker?id=${item.id}`,
        type: 'action'
      });
    }
    dispatchEmail(mailer.notifyAuthorDecision, {
      submission: updated,
      stage: 'camera_ready',
      decision: action,
      status: updated.status,
      comments
    });
  }

  res.json(req.user.role === 'admin' ? adminView(updated) : trackChairView(updated));
});

// Admin camera-ready approval
router.post('/submissions/:id/camera-ready', admin, (req, res) => {
  const item = load(req);
  ensureNotTerminal(item);

  expectStatus(item, ['camera_ready_admin_check', 'camera_ready_check', 'camera_ready_track_check'], 'There are no camera-ready files waiting to be checked.');
  const action = req.body?.action;
  const note = text(req.body?.note, 2000);

  if (!['confirm', 'request_revision'].includes(action)) throw httpError(400, 'Choose confirm or request revision.');
  if (action === 'confirm' && item.fee?.status !== 'verified') {
    throw httpError(409, 'The registration fee must be verified before confirming camera-ready files.');
  }

  if (item.status === 'camera_ready_track_check' && req.body?.force !== true) {
    throw httpError(409, 'Track Chair verification is required before Admin can confirm proceedings.');
  }

  const updated = store.update(item.id, s => {
    if (action === 'confirm') {
      s.status = 'confirmed';
      s.proceedingsConfirmed = {
        confirmedAt: now(),
        confirmedBy: req.user.username,
        confirmedByName: req.user.name || req.user.username,
        note: note || ''
      };
      s.history.push({ at: now(), text: 'Camera-ready files approved. Confirmed for the proceedings.', note });
    } else {
      s.status = 'accepted';
      s.history.push({ at: now(), text: 'Camera-ready revision requested.', note });
    }
  });

  logActivity({
    actor: req.user,
    action: `camera_ready_${action}`,
    targetType: 'submission',
    targetId: item.id,
    details: `Admin ${action}ed camera-ready for ${item.id}`
  });

  dispatchEmail(mailer.notifyAuthorDecision, {
    submission: updated,
    stage: 'camera_ready',
    decision: action,
    status: updated.status,
    note
  });

  res.json(adminView(updated));
});

// Centralized Admin Conference Settings APIs
router.get('/conference/settings', admin, (req, res) => {
  res.json(conferenceSettings.getSettings());
});

router.put('/conference/settings', admin, (req, res) => {
  const updated = conferenceSettings.updateSettings(req.body, req.user);
  try {
    knowledgeBase.reindexCorePages();
  } catch (err) {
    console.warn('Knowledge base reindex after settings update warning:', err.message);
  }
  logActivity({
    actor: req.user,
    action: 'update_conference_settings',
    targetType: 'conference_settings',
    targetId: 'dates',
    details: 'Admin updated conference settings'
  });
  res.json({ ok: true, settings: updated });
});

// Unified Website Content & Data Synchronization APIs (Admin only)
router.get('/site-content', admin, (req, res) => {
  res.json(siteContent.getSiteContent());
});

router.put('/site-content', admin, (req, res) => {
  const updated = siteContent.updateSiteContent(req.body || {}, req.user);
  try {
    knowledgeBase.reindexCorePages();
  } catch (err) {
    console.warn('Knowledge base reindex after site-content update warning:', err.message);
  }
  logActivity({
    actor: req.user,
    action: 'update_site_content',
    targetType: 'site_content',
    targetId: 'site_content.json',
    details: 'Admin updated unified website content and synchronized data'
  });
  res.json({ ok: true, content: updated });
});

router.post('/site-content/sync', admin, (req, res) => {
  const content = siteContent.syncCollections(req.user);
  try {
    knowledgeBase.reindexCorePages();
  } catch (err) {
    console.warn('Knowledge base reindex after site-content sync warning:', err.message);
  }
  logActivity({
    actor: req.user,
    action: 'sync_site_content',
    targetType: 'site_content',
    targetId: 'site_content.json',
    details: 'Admin synchronized all website data and reindexed AI knowledge base'
  });
  res.json({ ok: true, content });
});

router.post('/site-content/reset', admin, (req, res) => {
  const reset = siteContent.resetSiteContent(req.user);
  try {
    knowledgeBase.reindexCorePages();
  } catch (err) {
    console.warn('Knowledge base reindex after site-content reset warning:', err.message);
  }
  logActivity({
    actor: req.user,
    action: 'reset_site_content',
    targetType: 'site_content',
    targetId: 'site_content.json',
    details: 'Admin reset website content to defaults'
  });
  res.json({ ok: true, content: reset });
});

// Admin SMTP & Gmail OAuth2 Status / Configuration / Verification / Consent Endpoints
router.get('/smtp/status', admin, (req, res) => {
  res.json({ config: mailer.getSafeSmtpConfig() });
});

router.put('/smtp/config', admin, async (req, res, next) => {
  try {
    const config = mailer.updateSmtpConfig(req.body || {});
    logActivity({
      actor: req.user,
      action: 'update_smtp_config',
      targetType: 'smtp',
      targetId: config.host || 'smtp',
      details: `Admin updated SMTP settings (${config.host || 'no host'}:${config.port}, user: ${config.user || 'unset'})`
    });
    let verifyResult = null;
    if (req.body?.verify !== false && mailer.isSmtpConfigured()) {
      verifyResult = await mailer.verifySmtp({ force: true });
    }
    res.json({ ok: true, config: mailer.getSafeSmtpConfig(), verifyResult });
  } catch (err) {
    next(err);
  }
});

router.post('/smtp/test-email', admin, async (req, res, next) => {
  try {
    const cfg = mailer.getSafeSmtpConfig();
    const to = text(req.body?.to || req.user?.email || cfg.user, 254);
    if (!to || !isEmail(to)) {
      throw httpError(400, 'Please enter a valid recipient email address for the test email.');
    }
    const settings = conferenceSettings.getSettings();
    const confName = settings.conferenceName || 'SITED 2027';
    const result = await mailer.sendMail({
      to,
      subject: `[${confName}] SMTP Test Email`,
      text: `This is a test email from the ${confName} Admin Portal confirming that SMTP delivery is working.`,
      html: `<p>This is a test email from the <strong>${mailer.escapeHtml(confName)}</strong> Admin Portal confirming that SMTP delivery is working.</p>`,
      meta: { kind: 'smtp_test' }
    });
    res.json({ ok: Boolean(result?.ok), result });
  } catch (err) {
    next(err);
  }
});

router.post('/smtp/verify', admin, async (req, res, next) => {
  try {
    const result = await mailer.verifySmtp({ force: req.body?.force !== false });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/smtp/oauth-start', admin, (req, res, next) => {
  try {
    const { authUrl, redirectUri, expiresAt } = mailer.createGoogleOAuthSession();
    logActivity({
      actor: req.user,
      action: 'smtp_oauth_start',
      targetType: 'smtp',
      targetId: 'oauth2',
      details: 'Admin generated Google OAuth 2.0 consent URL for SMTP'
    });
    res.json({ authUrl, redirectUri, expiresAt });
  } catch (err) {
    next(httpError(400, err.message));
  }
});

module.exports = router;
