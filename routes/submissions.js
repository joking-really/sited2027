// Author-facing API: conference metadata, dynamic tracks, abstract submission, tracking and later uploads.
const express = require('express');
const C = require('../lib/conference');
const store = require('../lib/store');
const { accept, record, MAX_MB } = require('../lib/upload');
const { text, wordCount, isEmail, keywordList, httpError } = require('../lib/validate');
const path = require('path');
const tracks = require('../lib/tracks');
const { readSession } = require('../lib/auth');
const { logActivity } = require('../lib/activityLogger');
const { createNotification } = require('../lib/notifications');
const conferenceSettings = require('../lib/conferenceSettings');
const siteContent = require('../lib/siteContent');
const users = require('../lib/users');
const mailer = require('../lib/mailer');

const router = express.Router();
const now = () => new Date().toISOString();

function safeDispatch(label, fn) {
  try {
    Promise.resolve(fn()).catch(err => {
      console.error(`[submissions] ${label} email error:`, err?.message || err);
    });
  } catch (err) {
    console.error(`[submissions] ${label} email dispatch error:`, err?.message || err);
  }
}

function dispatchAuthorUploadEmails(payload) {
  safeDispatch('Author upload', () => mailer.notifyAuthorUpload(payload));
  safeDispatch('Author confirmation', () => mailer.notifyAuthorSubmissionConfirmation(payload));
}

router.get('/meta', (req, res) => {
  const confSettings = conferenceSettings.getSettings();
  res.json({
    themes: tracks.getActiveTracks().map(t => t.title),
    paperTypes: C.PAPER_TYPES,
    formats: C.FORMATS,
    modes: C.MODES,
    fees: C.FEES,
    statuses: C.STATUS,
    criteria: C.CRITERIA,
    recommendations: C.RECOMMENDATIONS,
    minReviews: C.MIN_REVIEWS,
    maxUploadMb: MAX_MB,
    dates: confSettings.dates,
    settings: confSettings
  });
});

router.get('/conference/settings', (req, res) => {
  res.json(conferenceSettings.getSettings());
});

router.get('/site-content', (req, res) => {
  res.json(siteContent.getSiteContent());
});

router.get('/tracks', (req, res) => {
  res.json(tracks.getActiveTracks());
});

router.get('/tracks/:id', (req, res) => {
  const t = tracks.findTrackBySlug(req.params.id) || tracks.getTracks().find(x => x.id === req.params.id || x.no === req.params.id);
  if (!t) return res.status(404).json({ error: 'Track not found.' });
  res.json(t);
});

router.put('/tracks/:id', (req, res) => {
  const sessionUser = readSession(req);
  if (!sessionUser || sessionUser.role !== 'admin') {
    return res.status(403).json({ error: 'Admin permission required.' });
  }
  const updated = tracks.updateTrack(req.params.id, req.body || {});
  if (!updated) return res.status(404).json({ error: 'Track not found.' });
  res.json(updated);
});

router.post('/submissions', accept({ abstractFile: { label: 'The initial paper or abstract', types: ['.pdf', '.docx'] } }), (req, res) => {
  const sessionUser = readSession(req);
  const b = req.body || {};
  const contact = {
    name: text(b.contactName || sessionUser?.name, 120),
    email: text(b.contactEmail || sessionUser?.email, 254).toLowerCase(),
    phone: text(b.contactPhone, 40)
  };
  const differentPresenter = b.presenterDifferent === 'yes';
  const presenter = differentPresenter
    ? { name: text(b.presenterName, 120), email: text(b.presenterEmail, 254).toLowerCase(), phone: text(b.presenterPhone, 40) }
    : { ...contact };
  const s = {
    title: text(b.title, 300).replace(/^[\\/]+\s*/, ''),
    abstract: text(b.abstract, 4000),
    keywords: keywordList(text(b.keywords, 500)),
    theme: text(b.theme, 150),
    paperType: text(b.paperType, 60),
    format: text(b.format, 20),
    mode: text(b.mode, 20),
    authors: text(b.authors, 2000),
    country: text(b.country || sessionUser?.country, 80),
    region: b.region === 'international' ? 'international' : 'local',
    student: b.student === 'yes'
  };

  const activeTrackTitles = tracks.getActiveTracks().map(t => t.title);

  const problems = [];
  const titleWords = wordCount(s.title);
  const abstractWords = wordCount(s.abstract);
  if (!titleWords) problems.push('Add a title for your paper.');
  else if (titleWords > 20) problems.push(`Keep the title to 20 words or fewer (yours has ${titleWords}).`);
  if (abstractWords < 200 || abstractWords > 300) problems.push(`The abstract should be 200–300 words (yours has ${abstractWords}).`);
  if (s.keywords.length < 4 || s.keywords.length > 6) problems.push(`Give 4–6 keywords separated by semicolons (you gave ${s.keywords.length}).`);
  if (!activeTrackTitles.some(t => s.theme === t || s.theme.includes(t) || t.includes(s.theme))) {
    problems.push('Choose one of the active conference tracks.');
  }
  if (!C.PAPER_TYPES.includes(s.paperType)) problems.push('Choose the type of paper.');
  if (!C.FORMATS.includes(s.format) || !C.MODES.includes(s.mode)) problems.push('Tell us how you would like to present (oral or poster, in person or online).');
  if (!s.authors) problems.push('List every author with their department, institution, city and country.');
  if (!s.country) problems.push('Add the country of the corresponding author.');
  if (!contact.name) problems.push("Add the corresponding author's name.");
  if (!isEmail(contact.email)) problems.push('Add a working email address for the corresponding author.');
  if (differentPresenter && (!presenter.name || !isEmail(presenter.email))) problems.push("Add the presenting author's name and email.");
  if (b.originality !== 'yes') problems.push('Please confirm the work is original and not published or under review elsewhere.');
  if (b.policies !== 'yes') problems.push('Please confirm you have read the ethics and similarity rules.');
  if (!req.files?.abstractFile) problems.push('Attach your initial paper or abstract file (.pdf or .docx).');

  const list = store.all();
  const presenting = list.filter(x => x.presenter?.email === presenter.email && (x.status === 'confirmed' || !C.STATUS[x.status]?.closed)).length;
  if (presenter.email && presenting >= C.MAX_PAPERS_PER_PRESENTER) {
    problems.push(`${presenter.email} is already presenting ${presenting} papers. Each person can present at most ${C.MAX_PAPERS_PER_PRESENTER}.`);
  }

  if (problems.length) throw httpError(400, 'A few things need fixing before we can accept this abstract.', problems);

  const at = now();
  const uploadedAbstract = req.files.abstractFile[0];
  const abstractExt = (path.extname(uploadedAbstract.originalname) || '').toLowerCase();
  const initialKind = abstractExt === '.pdf' ? 'initial-pdf' : 'abstract';

  const item = {
    id: store.nextId(list),
    ...s,
    authorUsername: sessionUser ? sessionUser.username : null,
    contact,
    presenter,
    status: 'abstract_review',
    round: 0,
    fee: { category: `${s.region}-${s.student ? 'student' : 'author'}`, status: 'unpaid' },
    reviewers: [],
    reviewerAssignments: [],
    reviews: [],
    decisions: [],
    abstractScreening: {
      status: 'pending',
      comments: '',
      decidedBy: null,
      decidedAt: null
    },
    files: [record(uploadedAbstract, initialKind, 0)],
    history: [{ at, text: 'Abstract received.' }],
    createdAt: at,
    updatedAt: at
  };

  list.push(item);
  store.saveAll(list);

  logActivity({
    actor: sessionUser || { username: contact.email, name: contact.name, role: 'author' },
    action: 'submit_abstract',
    targetType: 'submission',
    targetId: item.id,
    details: `Abstract submitted: "${item.title}" (${item.id}) by ${contact.name}`
  });

  // Notify Admin
  createNotification({
    recipient: 'admin',
    title: `New Abstract Submitted: ${item.id}`,
    message: `"${item.title}" was submitted to track "${item.theme}" by ${contact.name}.`,
    link: `/dashboard?tab=submissions&id=${item.id}`,
    type: 'info'
  });

  // Notify Track Chair if assigned
  const matchedTrack = tracks.findTrackByTitle(item.theme);
  if (matchedTrack && matchedTrack.chairUsername) {
    createNotification({
      recipient: matchedTrack.chairUsername,
      title: `New Abstract for Your Track: ${item.id}`,
      message: `"${item.title}" was submitted to your track "${matchedTrack.title}". Please screen the abstract.`,
      link: `/dashboard?tab=submissions&id=${item.id}`,
      type: 'action'
    });
  }

  // Notify Author
  const authorTarget = sessionUser?.username || contact.email;
  createNotification({
    recipient: authorTarget,
    title: `Abstract Submission Confirmed: ${item.id}`,
    message: `Your abstract "${item.title}" has been received and assigned ID ${item.id}. You can track it in your Author Dashboard.`,
    link: '/dashboard',
    type: 'success'
  });

  dispatchAuthorUploadEmails({
    submission: item,
    uploadType: 'initial_abstract',
    files: item.files
  });

  res.status(201).json({ id: item.id, email: contact.email, name: contact.name });
});

// Same message for a wrong ID and a wrong email, so the tracker can't be used to probe which IDs exist.
function findForAuthor(id, email, req) {
  const item = store.get(text(id, 20).toUpperCase());
  const sessionUser = req ? readSession(req) : null;
  const cleanEmail = text(email, 254).toLowerCase();

  if (!item) {
    throw httpError(404, "We couldn't find a submission with that ID. Check against your confirmation and try again.");
  }

  if (sessionUser) {
    const isOwner = (item.authorUsername && item.authorUsername === sessionUser.username) ||
      (item.contact?.email && item.contact.email.toLowerCase() === (sessionUser.email || '').toLowerCase()) ||
      sessionUser.role === 'admin';
    if (isOwner) return item;
  }

  if (!cleanEmail || item.contact?.email?.toLowerCase() !== cleanEmail) {
    throw httpError(404, "We couldn't find a submission with that ID and email. Check both against your confirmation and try again.");
  }
  return item;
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

function authorView(s) {
  const decidedRounds = new Set((s.decisions || []).map(d => d.round));
  return {
    id: s.id,
    title: s.title,
    abstract: s.abstract,
    theme: s.theme,
    paperType: s.paperType,
    format: s.format,
    mode: s.mode,
    authors: s.authors,
    contact: { name: s.contact?.name, email: s.contact?.email },
    presenter: { name: s.presenter?.name },
    status: s.status,
    ...C.STATUS[s.status],
    round: s.round,
    fee: { ...C.FEES[s.fee?.category || 'local-author'], status: s.fee?.status },
    reviews: (s.reviews || [])
      .filter(r => decidedRounds.has(r.round) && r.approved === true)
      .map(r => ({
        round: r.round,
        reviewer: `Reviewer ${r.slot}`,
        scores: C.CRITERIA.map(c => ({ label: c.label, value: r.scores?.[c.key] })),
        average: r.average,
        recommendation: r.recommendation,
        comments: r.editedRemarks?.comments ?? r.comments,
        strengths: r.editedRemarks?.strengths ?? r.strengths,
        weaknesses: r.editedRemarks?.weaknesses ?? r.weaknesses
      })),
    files: (s.files || []).map(f => ({ kind: f.kind, round: f.round, originalName: f.originalName, uploadedAt: f.uploadedAt })),
    history: sanitizeHistoryForAuthor(s.history, s),
    createdAt: s.createdAt
  };
}

router.post('/track', (req, res) => {
  res.json(authorView(findForAuthor(req.body?.id, req.body?.email, req)));
});

const paperFields = {
  paperDocx: { label: 'The Word version', types: ['.docx'] },
  paperPdf: { label: 'The PDF version', types: ['.pdf'] },
  response: { label: 'The response to reviewers', types: ['.pdf', '.docx'] }
};

router.post('/track/:id/paper', accept(paperFields), (req, res) => {
  const item = findForAuthor(req.params.id, req.body?.email, req);
  if (!['full_paper_due', 'minor_revision', 'major_revision'].includes(item.status)) {
    throw httpError(409, "This submission isn't waiting for a paper right now.");
  }
  const files = req.files || {};
  const isRevision = item.status !== 'full_paper_due';
  if (!files.paperPdf && !files.paperDocx) throw httpError(400, 'Please attach your full paper manuscript (.pdf or .docx).');
  if (isRevision && !files.response) throw httpError(400, 'With a revised paper, please include a short response explaining how you addressed each reviewer comment.');

  const uploadedFiles = [];
  const updated = store.update(item.id, s => {
    s.round = (s.round || 0) + 1;
    if (!Array.isArray(s.files)) s.files = [];
    if (files.paperDocx) {
      const rec = record(files.paperDocx[0], 'paper-docx', s.round);
      s.files.push(rec);
      uploadedFiles.push(rec);
    }
    if (files.paperPdf) {
      const rec = record(files.paperPdf[0], 'paper-pdf', s.round);
      s.files.push(rec);
      uploadedFiles.push(rec);
    }
    if (files.response) {
      const rec = record(files.response[0], 'response', s.round);
      s.files.push(rec);
      uploadedFiles.push(rec);
    }
    s.status = 'under_review';
    s.history.push({
      at: now(),
      text: isRevision
        ? `Revised paper received (version ${s.round}).`
        : 'Full paper received and entered peer review.'
    });
  });

  const sessionUser = readSession(req);
  logActivity({
    actor: sessionUser || { username: item.contact.email, name: item.contact.name, role: 'author' },
    action: isRevision ? 'upload_revision' : 'upload_full_paper',
    targetType: 'submission',
    targetId: item.id,
    details: `${isRevision ? 'Uploaded revision' : 'Uploaded full paper'} for ${item.id}`
  });

  // Notify Track Chair
  const matchedTrack = tracks.findTrackByTitle(item.theme);
  if (matchedTrack && matchedTrack.chairUsername) {
    createNotification({
      recipient: matchedTrack.chairUsername,
      title: `Full Paper Uploaded: ${item.id}`,
      message: `Author uploaded ${isRevision ? 'a revised manuscript' : 'full paper'} for "${item.title}". Ready for reviewer assignments.`,
      link: `/dashboard?tab=submissions&id=${item.id}`,
      type: 'action'
    });
  }

  dispatchAuthorUploadEmails({
    submission: updated || item,
    uploadType: isRevision ? 'revision' : 'full_paper',
    files: uploadedFiles,
    isRevision
  });

  res.json(authorView(updated));
});

const cameraReadyFields = {
  finalDocx: { label: 'The final Word file', types: ['.docx'] },
  finalPdf: { label: 'The final PDF', types: ['.pdf'] },
  response: { label: 'The response to reviewers', types: ['.pdf', '.docx'] },
  copyright: { label: 'The signed copyright form', types: ['.pdf', '.jpg', '.jpeg', '.png'] },
  feeProof: { label: 'The proof of payment', types: ['.pdf', '.jpg', '.jpeg', '.png'] }
};

router.post('/track/:id/camera-ready', accept(cameraReadyFields), (req, res) => {
  const item = findForAuthor(req.params.id, req.body?.email, req);
  if (item.status !== 'accepted') throw httpError(409, "Camera-ready files can only be sent after your paper is accepted.");
  if (item.status === 'confirmed' || C.STATUS[item.status]?.terminal) {
    throw httpError(409, 'Submission has been confirmed for proceedings and cannot be modified.');
  }
  const files = req.files || {};
  const missing = Object.entries(cameraReadyFields).filter(([name]) => !files[name]).map(([, rule]) => rule.label.replace(/^The /, ''));
  if (missing.length) throw httpError(400, `Still missing: ${missing.join(', ')}.`);

  const kinds = { finalDocx: 'final-docx', finalPdf: 'final-pdf', response: 'final-response', copyright: 'copyright', feeProof: 'fee-proof' };
  const uploadedFiles = [];
  const updated = store.update(item.id, s => {
    if (!Array.isArray(s.files)) s.files = [];
    for (const [field, kind] of Object.entries(kinds)) {
      const rec = record(files[field][0], kind, s.round || 0);
      s.files.push(rec);
      uploadedFiles.push(rec);
    }
    if (!s.fee) s.fee = { category: `${s.region || 'local'}-${s.student ? 'student' : 'author'}`, status: 'unpaid' };
    if (s.fee.status !== 'verified') s.fee.status = 'proof_uploaded';
    s.status = 'camera_ready_track_check';
    s.history.push({ at: now(), text: 'Camera-ready files received for Track Chair verification.' });
  });

  const sessionUser = readSession(req);
  logActivity({
    actor: sessionUser || { username: item.contact.email, name: item.contact.name, role: 'author' },
    action: 'upload_camera_ready',
    targetType: 'submission',
    targetId: item.id,
    details: `Uploaded camera-ready files and fee proof for ${item.id}`
  });

  // Notify Track Chair
  const matchedTrack = tracks.findTrackByTitle(item.theme);
  const chairUsername = matchedTrack?.chairUsername || users.getUsers().find(u => u.role === 'track_chair' && (u.tracks || [u.track]).some(t => t && item.theme && (item.theme.toLowerCase().includes(t.toLowerCase()) || t.toLowerCase().includes(item.theme.toLowerCase()))))?.username;
  if (chairUsername) {
    createNotification({
      recipient: chairUsername,
      title: `Camera-Ready Received: ${item.id}`,
      message: `Camera-ready files and payment proof uploaded for "${item.title}". Please verify track formatting and metadata.`,
      link: `/dashboard?tab=submissions&id=${item.id}`,
      type: 'action'
    });
  }

  // Notify Admin
  createNotification({
    recipient: 'admin',
    title: `Camera-Ready Received: ${item.id}`,
    message: `Camera-ready files and payment proof uploaded for "${item.title}". Track Chair verification in progress.`,
    link: `/dashboard?tab=submissions&id=${item.id}`,
    type: 'action'
  });

  dispatchAuthorUploadEmails({
    submission: updated || item,
    uploadType: 'camera_ready',
    files: uploadedFiles
  });

  res.json(authorView(updated));
});

module.exports = router;
