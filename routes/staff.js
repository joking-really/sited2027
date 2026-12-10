// Complete Role-Based Conference & Paper Review Management System Staff APIs
// Supports Admin, Track Chair, Reviewer, and Author workflows.
const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const AdmZip = require('adm-zip');
const C = require('../lib/conference');
const store = require('../lib/store');
const { requireStaff, reviewerNames, trackChairNames, staffRateLimit } = require('../lib/auth');
const { UPLOAD_DIR, upload, accept, discard, record } = require('../lib/upload');
const { text, httpError, isEmail } = require('../lib/validate');
const users = require('../lib/users');
const tracks = require('../lib/tracks');
const { logActivity, getLogs } = require('../lib/activityLogger');
const { createNotification, notifyTrackChairsForSubmission, notifyAuthor } = require('../lib/notifications');
const mailer = require('../lib/mailer');
const { generateBlindPdf } = require('../lib/pdfGenerator');
const conferenceSettings = require('../lib/conferenceSettings');
const knowledgeBase = require('../lib/ai/knowledgeBase');

const router = express.Router();
const admin = requireStaff('admin');
const reviewer = requireStaff('reviewer');
const trackChair = requireStaff('track_chair', 'admin');
const now = () => new Date().toISOString();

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
  const { aiAssessment, ...safeSub } = s;
  return {
    ...safeSub,
    reviews: safeReviews,
    reviewerAssignments: safeAssignments,
    ...C.STATUS[s.status],
    fee: { ...s.fee, ...C.FEES[s.fee?.category || 'local-author'] }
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
    assignmentType,
    workType: assignmentType,
    assignmentStatus: assignment?.status || 'assigned',
    deadline: assignment?.deadline || confDates.paperDecisions || '2027-02-14',
    instructions: assignment?.instructions || '',
    open: true,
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
      turnitinCheck: s.turnitinCheck ? {
        overallSimilarity: s.turnitinCheck.overallSimilarity,
        singleSourceSimilarity: s.turnitinCheck.singleSourceSimilarity,
        aiWritingPercent: s.turnitinCheck.aiWritingPercent ?? null,
        compliant: Boolean(s.turnitinCheck.compliant),
        status: s.turnitinCheck.status || (s.turnitinCheck.compliant ? 'passed' : 'flagged'),
        checkedAt: s.turnitinCheck.checkedAt || null,
        notes: s.turnitinCheck.notes || ''
      } : null,
      paperFile: paper ? { storedName: paper.storedName, round: paper.round, kind: paper.kind } : null,
      paperPdf: paperPdf ? { storedName: paperPdf.storedName, round: paperPdf.round, kind: paperPdf.kind } : null,
      paperDocx: paperDocx ? { storedName: paperDocx.storedName, round: paperDocx.round, kind: paperDocx.kind } : null
    }
  };
}

// Track Chair view: full visibility for papers in their assigned track(s)
function trackChairView(s) {
  const { aiAssessment, ...safeSub } = s;
  return {
    ...safeSub,
    files: (s.files || []).filter(f => f.kind !== 'fee-proof'),
    ...C.STATUS[s.status],
    fee: { ...s.fee, ...C.FEES[s.fee?.category || 'local-author'] }
  };
}

function trackMatches(chairTrack, submissionTheme) {
  if (!chairTrack || !submissionTheme) return false;
  const ct = String(chairTrack).trim().toLowerCase();
  const st = String(submissionTheme).trim().toLowerCase();
  if (ct === st || st.includes(ct) || ct.includes(st)) return true;
  const ctBare = ct.replace(/^\d+\.\s*/, '').trim();
  const stBare = st.replace(/^\d+\.\s*/, '').trim();
  return Boolean(ctBare && stBare && (ctBare === stBare || stBare.includes(ctBare) || ctBare.includes(stBare)));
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
    const chairTracks = req.user.tracks || (req.user.track ? [req.user.track] : []);
    const match = chairTracks.some(ct => trackMatches(ct, item.theme));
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
      aiAssessment,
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
    const count = submissions.filter(s => s.theme && (s.theme === t.title || s.theme.includes(t.title) || t.title.includes(s.theme))).length;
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
  const updated = tracks.updateTrack(req.params.id, req.body || {});
  if (!updated) throw httpError(404, 'Track not found.');

  logActivity({
    actor: req.user,
    action: 'update_track',
    targetType: 'track',
    targetId: updated.id,
    details: `Updated conference track: ${updated.title} (Chair: ${updated.chair})`
  });
  res.json(updated);
});

const THEMES_DIR = path.resolve(__dirname, '..', 'public', 'images', 'themes');
if (!fs.existsSync(THEMES_DIR)) fs.mkdirSync(THEMES_DIR, { recursive: true });

const trackImageStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, THEMES_DIR),
  filename: (req, file, cb) => {
    const ext = (path.extname(file.originalname) || '.jpg').toLowerCase();
    const cleanId = String(req.params.id || 'track').replace(/[^a-zA-Z0-9_-]/g, '');
    cb(null, `${cleanId}_${Date.now()}${ext}`);
  }
});

const uploadTrackImage = multer({
  storage: trackImageStorage,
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
// 2. USER MANAGEMENT APIs (Admin only)
// ==========================================

router.get('/users', admin, (req, res) => {
  const allUsers = users.getUsers();
  const submissions = store.all();

  const safeUsers = allUsers.map(u => {
    const { password, resetToken, resetExpires, ...safe } = u;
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
      const uTracks = u.tracks || (u.track ? [u.track] : []);
      workload.submissionCount = submissions.filter(s =>
        uTracks.some(t => trackMatches(t, s.theme))
      ).length;
    }

    return { ...safe, workload };
  });

  res.json(safeUsers);
});

router.post('/users', admin, (req, res) => {
  const b = req.body || {};
  if (!b.username || !b.password || !b.email) {
    throw httpError(400, 'Username, password, and email are required.');
  }
  const created = users.createUser(b);
  logActivity({
    actor: req.user,
    action: 'create_user',
    targetType: 'user',
    targetId: created.username,
    details: `Created new user: ${created.name} (${created.username}) as ${created.role}`
  });
  createNotification({
    recipient: created.username,
    email: created.email,
    title: 'Your SITED 2027 Portal Account Is Ready',
    message: `An administrator created your SITED 2027 account (${created.username}) with role ${created.role.replace('_', ' ')}. Please sign in at /login.`,
    link: '/login',
    type: 'info',
    details: { Username: created.username, Role: created.role }
  });
  res.status(201).json(created);
});

router.put('/users/:username', admin, (req, res) => {
  const updated = users.updateUser(req.params.username, req.body || {});
  if (!updated) throw httpError(404, 'User not found.');

  logActivity({
    actor: req.user,
    action: 'update_user',
    targetType: 'user',
    targetId: updated.username,
    details: `Updated user profile/role for: ${updated.username} (${updated.role})`
  });
  if (req.body?.approved !== undefined || req.body?.active !== undefined || req.body?.role !== undefined) {
    createNotification({
      recipient: updated.username,
      email: updated.email,
      title: 'Account Status Updated',
      message: `Your SITED 2027 portal account was updated by an administrator (Role: ${updated.role.replace('_', ' ')}, Active: ${updated.active !== false ? 'Yes' : 'No'}, Approved: ${updated.approved !== false ? 'Yes' : 'Pending'}).`,
      link: '/login',
      type: updated.active === false || updated.approved === false ? 'warning' : 'success'
    });
  }
  res.json(updated);
});

router.post('/users/:username/reset-password', admin, (req, res) => {
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
  if (!newPassword || newPassword.length < 6) {
    throw httpError(400, 'New password must be at least 6 characters long.');
  }
  users.setPasswordDirect(req.params.username, newPassword);
  const targetUser = users.findUser(req.params.username);

  logActivity({
    actor: req.user,
    action: 'admin_password_reset',
    targetType: 'user',
    targetId: req.params.username,
    details: `Admin reset password for user: ${req.params.username}`
  });
  if (targetUser) {
    createNotification({
      recipient: targetUser.username,
      email: targetUser.email,
      title: 'Password Reset by Administrator',
      message: 'Your SITED 2027 portal password was reset by an administrator. Contact the conference secretariat if you need assistance signing in.',
      link: '/login',
      type: 'warning'
    });
  }
  res.json({ ok: true, message: `Password for ${req.params.username} has been reset.` });
});

// Reviewers list for assignment dropdowns with live workload stats and filtering
router.get('/reviewers', requireStaff('admin', 'track_chair'), (req, res) => {
  const allSubs = store.all();
  const list = users.getUsers()
    .filter(u => u.role === 'reviewer' && u.active !== false && u.approved !== false && !isTestReviewerAccount(u.username))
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
        tracks: u.tracks || (u.track ? [u.track] : []),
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
  const limit = Math.min(200, Number(req.query.limit) || 100);
  const logs = getLogs({
    limit,
    targetType: req.query.targetType,
    targetId: req.query.targetId,
    action: req.query.action
  });
  res.json(logs);
});

// ==========================================
// 5. TRACK CHAIR WORKFLOW APIs
// ==========================================

router.get('/track-chair/submissions', trackChair, (req, res) => {
  const submissions = store.all();
  if (req.user.role === 'admin') {
    return res.json(submissions.map(adminView));
  }
  const chairTracks = req.user.tracks || (req.user.track ? [req.user.track] : []);

  const trackSubs = submissions.filter(s => {
    return chairTracks.some(ct => trackMatches(ct, s.theme));
  });

  res.json(trackSubs.map(trackChairView));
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
  notifyAuthor(updated, {
    title: `Abstract Update: ${item.id}`,
    message: action === 'approve'
      ? `Congratulations! Your abstract "${item.title}" was approved. Please submit your full paper.${comments ? ` Comments: ${comments}` : ''}`
      : action === 'reject'
      ? `Your abstract "${item.title}" was not accepted. Comments: ${comments || 'No additional comments.'}`
      : `Revision requested for abstract "${item.title}". Comments: ${comments || 'Check Track Chair feedback.'}`,
    link: '/tracker',
    type: action === 'approve' ? 'success' : action === 'reject' ? 'warning' : 'action',
    details: { Decision: updated.abstractScreening?.status || action }
  });

  if (req.user.role === 'admin') {
    notifyTrackChairsForSubmission(updated, {
      title: `Abstract Screened: ${item.id}`,
      message: `Admin ${req.user.name || req.user.username} ${action}d abstract "${item.title}".`,
      type: 'info'
    });
  } else {
    createNotification({
      recipient: 'admin',
      title: `Abstract Screened: ${item.id}`,
      message: `Track Chair ${req.user.name || req.user.username} ${action}d abstract "${item.title}".`,
      link: `/dashboard?tab=submissions&id=${item.id}`,
      type: 'info',
      submission: updated,
      details: { Action: action, Status: updated.status }
    });
  }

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

  notifyAuthor(updated, {
    title: `Full Paper Requested: ${item.id}`,
    message: `Track Chair ${req.user.name || req.user.username} has requested the full paper for "${item.title}". Deadline: ${deadline}. Comments: ${comments || 'Please upload your full manuscript via the Author Dashboard or Track Paper page.'}`,
    link: '/tracker',
    type: 'action',
    details: { Deadline: deadline }
  });

  if (req.user.role !== 'admin') {
    createNotification({
      recipient: 'admin',
      title: `Full Paper Requested: ${item.id}`,
      message: `Track Chair ${req.user.name || req.user.username} requested full paper for "${item.title}" (Deadline: ${deadline}).`,
      link: `/dashboard?tab=submissions&id=${item.id}`,
      type: 'info',
      submission: updated
    });
  }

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

  const reviewerUsername = reviewerUser.username;
  const reviewerLower = reviewerUsername.toLowerCase();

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

    // Advance status to under_review if full paper is in
    if (s.status === 'full_paper_due' && (s.files || []).some(f => f.kind === 'paper-pdf' || f.kind === 'paper-docx')) {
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
    email: reviewerUser.email,
    title: `New Review Assignment: ${item.id}`,
    message: `You have been assigned paper "${item.title}" for ${type === 'screening_only' ? 'Screening Only' : 'Formal Review'}. Deadline: ${deadline}.${instructions ? ` Special Instructions: ${instructions}` : ''}`,
    link: '/dashboard',
    type: 'action',
    submission: { id: updated.id, title: updated.title, theme: updated.theme, paperType: updated.paperType },
    details: {
      'Work Type': type === 'screening_only' ? 'Screening Only' : 'Formal Review',
      Deadline: deadline,
      ...(instructions ? { Instructions: instructions } : {})
    }
  });

  if (req.user.role !== 'admin') {
    createNotification({
      recipient: 'admin',
      title: `Reviewer Assigned: ${item.id}`,
      message: `${req.user.name || req.user.username} assigned reviewer ${reviewerUser.name || reviewerUsername} (${type === 'screening_only' ? 'Screening Only' : 'Formal Review'}) to "${item.title}".`,
      link: `/dashboard?tab=submissions&id=${item.id}`,
      type: 'info',
      submission: updated
    });
  }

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
    type: 'info',
    submission: updated,
    details: { Recommendation: recommendation, Round: recObj.round }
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

  notifyTrackChairsForSubmission(updated, {
    title: `Reviewer Assignment ${status === 'accepted' ? 'Accepted' : status === 'declined' ? 'Declined' : 'Updated'}: ${item.id}`,
    message: `Reviewer ${req.user.name || req.user.username} marked assignment as "${status}" for "${item.title}".`,
    link: `/dashboard?tab=submissions&id=${item.id}`,
    type: status === 'declined' ? 'warning' : 'info'
  });

  createNotification({
    recipient: 'admin',
    title: `Reviewer Assignment Updated: ${item.id}`,
    message: `Reviewer ${req.user.name || req.user.username} updated assignment status to "${status}" for "${item.title}".`,
    link: `/dashboard?tab=submissions&id=${item.id}`,
    type: status === 'declined' ? 'warning' : 'info',
    submission: updated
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

    asg.status = 'screening_completed';
    asg.screeningResult = {
      recommendation,
      comments,
      completedAt: now()
    };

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

  notifyTrackChairsForSubmission(updated, {
    title: `Reviewer Screening Completed: ${item.id}`,
    message: `Reviewer ${req.user.name || req.user.username} completed preliminary screening for "${item.title}" with recommendation: ${recommendation}.`,
    link: `/dashboard?tab=submissions&id=${item.id}`,
    type: 'action',
    details: { Recommendation: recommendation }
  });

  createNotification({
    recipient: 'admin',
    title: `Reviewer Screening Completed: ${item.id}`,
    message: `Reviewer ${req.user.name || req.user.username} completed screening for "${item.title}" (${recommendation}).`,
    link: `/dashboard?tab=submissions&id=${item.id}`,
    type: 'info',
    submission: updated
  });

  res.json(reviewerView(updated, req.user.username));
});

// Reviewer submits Formal Review
router.post('/assignments/:id/review', reviewer, (req, res) => {
  const item = load(req);
  ensureNotTerminal(item);
  expectStatus(item, ['under_review', 'minor_revision', 'major_revision', 'full_paper_due'], 'Formal reviews can only be submitted while the paper is under review or awaiting revision.');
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
      type: 'info',
      submission: updated,
      details: { Recommendation: recommendation, 'Average Score': avg }
    });

    notifyTrackChairsForSubmission(updated, {
      title: `Formal Review Submitted for ${item.id}`,
      message: `Reviewer ${req.user.name || req.user.username} submitted a formal review (${recommendation}). Please review and moderate remarks.`,
      link: `/dashboard?tab=submissions&id=${item.id}`,
      type: 'action',
      details: { Recommendation: recommendation, 'Average Score': avg }
    });
  }

  res.json(reviewerView(updated, req.user.username));
});

// ==========================================
// 7. ADMIN SUBMISSIONS & EDITORIAL ACTIONS
// ==========================================

router.get('/submissions', (req, res) => {
  const list = store.all();
  if (req.user.role === 'admin') return res.json(list.map(adminView));
  if (req.user.role === 'track_chair') {
    const chairTracks = req.user.tracks || (req.user.track ? [req.user.track] : []);
    return res.json(list.filter(s => chairTracks.some(ct => trackMatches(ct, s.theme))).map(trackChairView));
  }
  if (req.user.role === 'reviewer') {
    return res.json(list.filter(s => (s.reviewers || []).includes(req.user.username)).map(s => reviewerView(s, req.user.username)));
  }
  res.json([]);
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

  notifyAuthor(updated, {
    title: isAccept ? `Abstract Accepted – ${item.id}` : `Abstract Screening Update – ${item.id}`,
    message: isAccept ? `Congratulations! Your abstract for "${item.title}" was accepted. Please submit your full paper manuscript.${note ? ` Note: ${note}` : ''}` : `Your abstract for "${item.title}" was not accepted.${note ? ` Note: ${note}` : ''}`,
    link: '/tracker',
    type: isAccept ? 'success' : 'warning'
  });

  if (req.user.role === 'admin') {
    notifyTrackChairsForSubmission(updated, {
      title: isAccept ? `Abstract Accepted: ${item.id}` : `Abstract Declined: ${item.id}`,
      message: `Admin ${req.user.name || req.user.username} screened abstract "${item.title}": ${isAccept ? 'Accepted' : 'Declined'}.`,
      type: 'info'
    });
  } else {
    createNotification({
      recipient: 'admin',
      title: isAccept ? `Abstract Accepted: ${item.id}` : `Abstract Declined: ${item.id}`,
      message: `Track Chair ${req.user.name || req.user.username} screened abstract "${item.title}": ${isAccept ? 'Accepted' : 'Declined'}.`,
      link: `/dashboard?tab=submissions&id=${item.id}`,
      type: 'info',
      submission: updated
    });
  }

  res.json(req.user.role === 'admin' ? adminView(updated) : trackChairView(updated));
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
  });

  logActivity({
    actor: req.user,
    action: 'assign_reviewers',
    targetType: 'submission',
    targetId: item.id,
    details: `${req.user.name || req.user.username} updated reviewers: ${reviewersList.join(', ')}`
  });

  const prevSet = new Set((item.reviewers || []).map(r => String(r).toLowerCase()));
  for (const rev of reviewersList) {
    if (!prevSet.has(rev.toLowerCase())) {
      const revUser = resolvedUsers.get(rev.toLowerCase());
      createNotification({
        recipient: rev,
        email: revUser?.email || null,
        title: `New Review Assignment: ${item.id}`,
        message: `You have been assigned paper "${item.title}" for formal peer review.`,
        link: '/dashboard',
        type: 'action',
        submission: { id: updated.id, title: updated.title, theme: updated.theme, paperType: updated.paperType }
      });
    }
  }

  if (req.user.role !== 'admin') {
    createNotification({
      recipient: 'admin',
      title: `Reviewers Updated: ${item.id}`,
      message: `${req.user.name || req.user.username} updated reviewers for "${item.title}": ${reviewersList.join(', ') || 'None'}.`,
      link: `/dashboard?tab=submissions&id=${item.id}`,
      type: 'info',
      submission: updated
    });
  }

  res.json(req.user.role === 'admin' ? adminView(updated) : trackChairView(updated));
});

// Submit Formal Peer Review (Reviewer)
router.post('/submissions/:id/reviews', reviewer, (req, res) => {
  const item = load(req);
  ensureNotTerminal(item);
  expectStatus(item, ['under_review', 'minor_revision', 'major_revision', 'full_paper_due'], 'Formal reviews can only be submitted while the paper is under review or awaiting revision.');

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
      type: 'info',
      submission: updated,
      details: { Recommendation: rec, 'Average Score': avg }
    });

    notifyTrackChairsForSubmission(updated, {
      title: `Formal Review Submitted for ${item.id}`,
      message: `Reviewer ${req.user.name || req.user.username} submitted a formal review (${rec}). Please review and moderate remarks.`,
      link: `/dashboard?tab=submissions&id=${item.id}`,
      type: 'action',
      details: { Recommendation: rec, 'Average Score': avg }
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

  if (req.user.role !== 'admin') {
    createNotification({
      recipient: 'admin',
      title: `Reviewer Remarks ${approved ? 'Approved' : 'Moderated'}: ${item.id}`,
      message: `Track Chair ${req.user.name || req.user.username} ${approved ? 'moderated and approved' : 'moderated'} reviewer remarks for "${item.title}".`,
      link: `/dashboard?tab=submissions&id=${item.id}`,
      type: 'info',
      submission: item
    });
  }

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

  notifyAuthor(updated, {
    title: `Editorial Decision for ${item.id}`,
    message: `A decision has been published for your paper "${item.title}": ${messages[status]}${note ? ` Comments: ${note}` : ''}`,
    link: '/tracker',
    type: status === 'accepted' ? 'success' : status === 'rejected' ? 'warning' : 'action',
    details: { Decision: messages[status] }
  });

  notifyTrackChairsForSubmission(updated, {
    title: `Editorial Decision Published: ${item.id}`,
    message: `Admin published decision "${messages[status]}" for "${item.title}".`,
    link: `/dashboard?tab=submissions&id=${item.id}`,
    type: 'info'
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

  notifyAuthor(updated, {
    title: verified ? `Registration Fee Verified: ${item.id}` : `Registration Fee Update: ${item.id}`,
    message: verified
      ? `Your registration fee payment for "${item.title}" has been verified.`
      : `Your registration fee verification status for "${item.title}" was updated to "${updated.fee.status}".`,
    link: '/tracker',
    type: verified ? 'success' : 'warning'
  });

  notifyTrackChairsForSubmission(updated, {
    title: `Fee Status Updated: ${item.id}`,
    message: `Admin updated registration fee status for "${item.title}" to "${updated.fee.status}".`,
    link: `/dashboard?tab=submissions&id=${item.id}`,
    type: 'info'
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
      type: 'action',
      submission: updated
    });
    notifyAuthor(updated, {
      title: `Camera-Ready Verified by Track Chair: ${item.id}`,
      message: `Track Chair approved your camera-ready files for "${item.title}". They are now awaiting final Admin proceedings confirmation.`,
      link: '/tracker',
      type: 'info'
    });
  } else {
    notifyAuthor(updated, {
      title: `Camera-Ready Corrections Needed: ${item.id}`,
      message: `Track Chair requested corrections for your camera-ready submission "${item.title}": ${comments || 'Please re-upload corrected files.'}`,
      link: `/tracker?id=${item.id}`,
      type: 'action'
    });
    if (req.user.role !== 'admin') {
      createNotification({
        recipient: 'admin',
        title: `Camera-Ready Corrections Requested: ${item.id}`,
        message: `Track Chair ${req.user.name || req.user.username} requested camera-ready corrections for "${item.title}".`,
        link: `/dashboard?tab=submissions&id=${item.id}`,
        type: 'warning',
        submission: updated
      });
    }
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

  notifyAuthor(updated, {
    title: action === 'confirm' ? `Confirmed for Proceedings: ${item.id}` : `Camera-Ready Revision Requested: ${item.id}`,
    message: action === 'confirm'
      ? `Congratulations! Camera-ready files for "${item.title}" have been approved and your paper is confirmed for the SITED 2027 proceedings.${note ? ` Note: ${note}` : ''}`
      : `Camera-ready revision requested for "${item.title}".${note ? ` Note: ${note}` : ' Please upload revised files.'}`,
    link: '/tracker',
    type: action === 'confirm' ? 'success' : 'action'
  });

  notifyTrackChairsForSubmission(updated, {
    title: action === 'confirm' ? `Paper Confirmed for Proceedings: ${item.id}` : `Camera-Ready Revision Requested: ${item.id}`,
    message: `Admin ${action === 'confirm' ? 'confirmed for proceedings' : 'requested camera-ready revision for'} "${item.title}".`,
    link: `/dashboard?tab=submissions&id=${item.id}`,
    type: action === 'confirm' ? 'success' : 'warning'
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

// Record / update Turnitin Similarity & AI Writing check (Admin & Track Chair)
router.post(
  '/submissions/:id/turnitin',
  requireStaff('admin', 'track_chair'),
  accept({ reportPdf: { label: 'Turnitin report PDF', types: ['.pdf'] } }),
  (req, res) => {
    try {
      const item = load(req);
      ensureNotTerminal(item);

      const parsePct = (raw, label, { required = false } = {}) => {
        const str = raw === undefined || raw === null ? '' : String(raw).trim();
        if (!str) {
          if (required) throw httpError(400, `${label} is required.`);
          return null;
        }
        const n = Number(str);
        if (!Number.isFinite(n) || n < 0 || n > 100) {
          throw httpError(400, `${label} must be a number between 0 and 100.`);
        }
        return Math.round(n * 10) / 10;
      };

      const overallSimilarity = parsePct(req.body?.overallSimilarity, 'Overall similarity (%)', { required: true });
      const singleSourceSimilarity = parsePct(req.body?.singleSourceSimilarity, 'Largest single-source similarity (%)', { required: true });
      const aiWritingPercent = parsePct(req.body?.aiWritingPercent, 'Turnitin AI writing (%)');
      const notes = text(req.body?.notes, 1000);
      const compliant = overallSimilarity <= C.TURNITIN_MAX_OVERALL && singleSourceSimilarity <= C.TURNITIN_MAX_SINGLE_SOURCE;
      const checkedAt = now();
      const uploadedReport = req.files?.reportPdf?.[0] || null;
      const reportRecord = uploadedReport ? record(uploadedReport, 'turnitin-report', item.round || 0) : null;

      const updated = store.update(item.id, s => {
        if (!Array.isArray(s.files)) s.files = [];
        if (!Array.isArray(s.history)) s.history = [];
        const prevReport = s.turnitinCheck?.reportFile || null;
        if (reportRecord) s.files.push(reportRecord);
        s.turnitinCheck = {
          overallSimilarity,
          singleSourceSimilarity,
          aiWritingPercent,
          maxOverallAllowed: C.TURNITIN_MAX_OVERALL,
          maxSingleSourceAllowed: C.TURNITIN_MAX_SINGLE_SOURCE,
          compliant,
          status: compliant ? 'passed' : 'flagged',
          notes,
          checkedBy: req.user.username,
          checkedByName: req.user.name || req.user.username,
          checkedAt,
          reportFile: reportRecord
            ? { storedName: reportRecord.storedName, originalName: reportRecord.originalName, size: reportRecord.size, uploadedAt: reportRecord.uploadedAt }
            : prevReport
        };
        const aiText = aiWritingPercent !== null ? `, AI writing: ${aiWritingPercent}%` : '';
        s.history.push({
          at: checkedAt,
          text: `Turnitin check recorded (${compliant ? 'Compliant' : 'Exceeds Limit'}: ${overallSimilarity}% overall, ${singleSourceSimilarity}% max single source${aiText}).`,
          note: notes
        });
      });

      logActivity({
        actor: req.user,
        action: 'turnitin_check',
        targetType: 'submission',
        targetId: item.id,
        details: `Turnitin check (${compliant ? 'Compliant' : 'Exceeds Limit'}): ${overallSimilarity}% overall, ${singleSourceSimilarity}% per source${aiWritingPercent !== null ? `, ${aiWritingPercent}% AI` : ''}`
      });

      const turnitinDetails = {
        'Overall Similarity': `${overallSimilarity}% (Limit: <= ${C.TURNITIN_MAX_OVERALL}%)`,
        'Max Single Source': `${singleSourceSimilarity}% (Limit: <= ${C.TURNITIN_MAX_SINGLE_SOURCE}%)`,
        ...(aiWritingPercent !== null ? { 'Turnitin AI Writing': `${aiWritingPercent}%` } : {})
      };

      notifyAuthor(updated, {
        title: compliant ? `Turnitin Check Passed: ${item.id}` : `Turnitin Similarity Limit Exceeded: ${item.id}`,
        message: compliant
          ? `Turnitin similarity check recorded for "${item.title}": ${overallSimilarity}% overall, ${singleSourceSimilarity}% max single source (within policy limits).`
          : `Turnitin similarity check recorded for "${item.title}" exceeded conference limits (${overallSimilarity}% overall, ${singleSourceSimilarity}% max single source; policy: <= ${C.TURNITIN_MAX_OVERALL}% overall, <= ${C.TURNITIN_MAX_SINGLE_SOURCE}% per source).`,
        link: '/tracker',
        type: compliant ? 'success' : 'warning',
        details: turnitinDetails
      });

      if (req.user.role === 'admin') {
        notifyTrackChairsForSubmission(updated, {
          title: `Turnitin Check Recorded: ${item.id}`,
          message: `Admin recorded Turnitin check for "${item.title}" (${compliant ? 'Compliant' : 'Exceeds Limit'}).`,
          type: compliant ? 'info' : 'warning',
          details: { ...turnitinDetails, ...(notes ? { Notes: notes } : {}) }
        });
      } else {
        createNotification({
          recipient: 'admin',
          title: `Turnitin Check Recorded: ${item.id}`,
          message: `Track Chair ${req.user.name || req.user.username} recorded Turnitin check for "${item.title}" (${compliant ? 'Compliant' : 'Exceeds Limit'}).`,
          link: `/dashboard?tab=submissions&id=${item.id}`,
          type: compliant ? 'info' : 'warning',
          submission: updated,
          details: { ...turnitinDetails, ...(notes ? { Notes: notes } : {}) }
        });
      }

      res.json(req.user.role === 'admin' ? adminView(updated) : trackChairView(updated));
    } catch (err) {
      discard(req);
      throw err;
    }
  }
);

// Admin SMTP Email Settings & Test Delivery APIs
router.get('/smtp/settings', admin, (req, res) => {
  res.json(mailer.getMaskedSettings());
});

router.put('/smtp/settings', admin, (req, res) => {
  const updated = mailer.saveSettings(req.body || {}, req.user);
  logActivity({
    actor: req.user,
    action: 'update_smtp_settings',
    targetType: 'smtp_settings',
    targetId: 'smtp',
    details: `Admin updated SMTP settings (enabled: ${updated.enabled}, host: ${updated.host || 'none'})`
  });
  res.json({ ok: true, settings: updated });
});

router.post('/smtp/test', admin, async (req, res, next) => {
  try {
    const to = text(req.body?.to, 254) || req.user.email || conferenceSettings.getSettings().contactEmail;
    const result = await mailer.sendTestEmail(to);
    logActivity({
      actor: req.user,
      action: 'test_smtp_email',
      targetType: 'smtp_settings',
      targetId: 'smtp',
      details: `Admin sent SMTP test email to ${to}`
    });
    res.json({ ok: true, message: `Test email sent successfully to ${to}.`, result });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
