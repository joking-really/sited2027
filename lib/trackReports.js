const fs = require('fs');
const path = require('path');
const C = require('./conference');
const store = require('./store');
const tracks = require('./tracks');
const users = require('./users');
const { safeWriteJsonSync } = require('./fsSafe');

const DATA_DIR = path.resolve(__dirname, '..', process.env.DATA_DIR || 'data');
const SHARES_FILE = path.join(DATA_DIR, 'track_reports.json');

const TEST_REVIEWER_RE = /^(reg_reviewer_|audit_reviewer_|rev_test_|test_reviewer|unauth_rev_|reviewer_\d+|adm_rev_|admin_rev_|audit_adm_rev_|admin_reviewer_|legit_rev_|public_reviewer_)/i;

const PENDING_STATUSES = new Set([
  'abstract_review',
  'full_paper_due',
  'minor_revision',
  'major_revision',
  'camera_ready_track_check',
  'camera_ready_admin_check',
  'camera_ready_check'
]);
const UNDER_REVIEW_STATUSES = new Set(['under_review']);
const APPROVED_STATUSES = new Set(['accepted', 'confirmed']);
const REJECTED_STATUSES = new Set(['rejected', 'abstract_declined']);

function isTestReviewerAccount(username) {
  if (!username) return false;
  return TEST_REVIEWER_RE.test(String(username).trim());
}

function trackMatches(chairTrack, submissionTheme) {
  if (!chairTrack || !submissionTheme) return false;
  const ct = String(chairTrack).trim().toLowerCase();
  const st = String(submissionTheme).trim().toLowerCase();
  if (ct === st) return true;
  const ctBare = ct.replace(/^track\s*\d+[\.\:\-\)]?\s*/i, '').replace(/^\d+[\.\:\-\)]?\s*/, '').trim();
  const stBare = st.replace(/^track\s*\d+[\.\:\-\)]?\s*/i, '').replace(/^\d+[\.\:\-\)]?\s*/, '').trim();
  if (ctBare && stBare && ctBare === stBare) return true;
  if (ctBare.length >= 6 && stBare.length >= 6 && (stBare.includes(ctBare) || ctBare.includes(stBare))) {
    return true;
  }
  return false;
}

function getUserTracks(user) {
  if (!user) return [];
  const list = [];
  if (Array.isArray(user.tracks)) list.push(...user.tracks);
  if (Array.isArray(user.assignedTracks)) list.push(...user.assignedTracks);
  if (typeof user.track === 'string' && user.track.trim()) list.push(user.track);
  return [...new Set(list.map(t => String(t || '').trim()).filter(Boolean))];
}

function canonicalTrackMatches(trackA, trackB) {
  if (!trackA || !trackB) return false;
  if (trackMatches(trackA, trackB)) return true;
  const allTracks = tracks.getTracks();
  const findTrack = val => {
    const low = String(val || '').trim().toLowerCase();
    if (!low) return null;
    return allTracks.find(t =>
      String(t.id || '').toLowerCase() === low ||
      String(t.no || '').toLowerCase() === low ||
      String(t.slug || '').toLowerCase() === low ||
      (Array.isArray(t.aliases) && t.aliases.some(a => String(a || '').toLowerCase() === low)) ||
      trackMatches(t.title, val)
    ) || null;
  };
  const ta = findTrack(trackA);
  const tb = findTrack(trackB);
  return Boolean(ta && tb && ta.id === tb.id);
}

function userMatchesAnyTrack(user, targetTracks) {
  const uTracks = getUserTracks(user);
  if (!uTracks.length || !Array.isArray(targetTracks) || !targetTracks.length) return false;
  return uTracks.some(ut => targetTracks.some(tt => canonicalTrackMatches(ut, tt)));
}

function submissionMatchesTrack(submission, track) {
  if (!submission || !track) return false;
  const theme = submission.theme || submission.track || '';
  if (!theme) return false;
  if (canonicalTrackMatches(track.title, theme) || canonicalTrackMatches(track.id, theme)) return true;
  if (track.slug && canonicalTrackMatches(track.slug, theme)) return true;
  if (Array.isArray(track.aliases) && track.aliases.some(a => canonicalTrackMatches(a, theme))) return true;
  return false;
}

function userIsChairOfTrack(user, track) {
  if (!user || !track) return false;
  if (user.role === 'admin') return true;
  if (user.role !== 'track_chair') return false;
  const uName = String(user.username || '').trim().toLowerCase();
  if (track.chairUsername && String(track.chairUsername).trim().toLowerCase() === uName) {
    return true;
  }
  const uTracks = getUserTracks(user);
  return uTracks.some(ut =>
    canonicalTrackMatches(ut, track.title) ||
    canonicalTrackMatches(ut, track.id) ||
    (track.slug && canonicalTrackMatches(ut, track.slug))
  );
}

function resolveTrackByIdOrSlug(idOrSlug) {
  const key = String(idOrSlug || '').trim();
  if (!key) return null;
  const low = key.toLowerCase();
  const num = parseInt(key, 10);
  return tracks.getTracks().find(t =>
    String(t.id || '').toLowerCase() === low ||
    String(t.slug || '').toLowerCase() === low ||
    String(t.no || '').toLowerCase() === low ||
    (!Number.isNaN(num) && parseInt(t.no, 10) === num) ||
    (Array.isArray(t.aliases) && t.aliases.some(a => String(a || '').toLowerCase() === low))
  ) || null;
}

function getAllShares() {
  try {
    if (!fs.existsSync(SHARES_FILE)) return {};
    const raw = JSON.parse(fs.readFileSync(SHARES_FILE, 'utf8'));
    if (Array.isArray(raw)) {
      const map = {};
      for (const item of raw) {
        if (item && item.trackId) map[item.trackId] = item;
      }
      return map;
    }
    return raw && typeof raw === 'object' ? raw : {};
  } catch (err) {
    console.error('[trackReports] Error reading track_reports.json:', err.message);
    return {};
  }
}

function getShareRecord(trackId) {
  if (!trackId) return null;
  const all = getAllShares();
  return all[trackId] || null;
}

function saveShareRecord(track, {
  sharedBy = '',
  sharedByName = '',
  sharedToUsernames = [],
  sharedToNames = [],
  note = '',
  summarySnapshot = null
} = {}) {
  if (!track || !track.id) return null;
  const all = getAllShares();
  const existing = all[track.id] || null;
  const nowIso = new Date().toISOString();
  const cleanRecipients = [...new Set((sharedToUsernames || []).map(u => String(u || '').trim().toLowerCase()).filter(Boolean))];
  const cleanNames = [...new Set((sharedToNames || []).map(n => String(n || '').trim()).filter(Boolean))];

  const record = {
    trackId: track.id,
    trackNo: track.no || '',
    trackTitle: track.title || '',
    sharedBy: String(sharedBy || '').trim(),
    sharedByName: String(sharedByName || sharedBy || 'Conference Admin').trim(),
    sharedToUsernames: cleanRecipients,
    sharedToNames: cleanNames,
    note: String(note || '').trim(),
    sharedAt: existing?.sharedAt || nowIso,
    updatedAt: nowIso,
    shareCount: (existing?.shareCount || 0) + 1,
    isUpdate: Boolean(existing),
    lastSnapshot: summarySnapshot || existing?.lastSnapshot || null
  };

  all[track.id] = record;
  safeWriteJsonSync(SHARES_FILE, all);
  return record;
}

function resolveTrackChairs(track, allUsers) {
  const chairs = [];
  const seen = new Set();

  const addChairUser = u => {
    if (!u) return;
    const uname = String(u.username || '').trim().toLowerCase();
    if (!uname || seen.has(uname)) return;
    seen.add(uname);
    chairs.push({
      username: u.username,
      name: u.name || u.username,
      email: u.email || '',
      affiliation: u.affiliation || '',
      department: u.department || ''
    });
  };

  if (track.chairUsername) {
    const primary = allUsers.find(u =>
      String(u.username || '').trim().toLowerCase() === String(track.chairUsername).trim().toLowerCase() &&
      u.active !== false
    );
    if (primary) addChairUser(primary);
  }

  for (const u of allUsers) {
    if (u.role !== 'track_chair' || u.active === false) continue;
    const uTracks = getUserTracks(u);
    if (uTracks.some(ut =>
      canonicalTrackMatches(ut, track.title) ||
      canonicalTrackMatches(ut, track.id) ||
      (track.slug && canonicalTrackMatches(ut, track.slug))
    )) {
      addChairUser(u);
    }
  }

  const displayName = chairs.length
    ? chairs.map(c => c.name).join(', ')
    : (track.chair || 'Unassigned');

  return {
    chairs,
    chairNames: chairs.length ? chairs.map(c => c.name) : (track.chair ? [track.chair] : []),
    chairUsernames: chairs.map(c => c.username),
    primaryChairName: displayName,
    primaryChairUsername: chairs[0]?.username || track.chairUsername || ''
  };
}

function normalizeAssignmentsForPaper(s, userByUsername) {
  const asgList = Array.isArray(s.reviewerAssignments) ? s.reviewerAssignments : [];
  const rawReviews = Array.isArray(s.reviews) ? s.reviews : [];
  const seenReviewers = new Set();
  const assignments = [];

  for (const a of asgList) {
    if (!a || !a.reviewerUsername) continue;
    const uname = String(a.reviewerUsername).trim().toLowerCase();
    seenReviewers.add(uname);
    const u = userByUsername.get(uname);
    const hasCompletedReview =
      a.status === 'review_submitted' ||
      a.status === 'screening_completed' ||
      rawReviews.some(r => String(r.reviewer || '').trim().toLowerCase() === uname && !r.draft && r.status !== 'draft');

    assignments.push({
      username: a.reviewerUsername,
      name: a.reviewerName || u?.name || a.reviewerUsername,
      workType: a.workType || a.type || 'formal_review',
      status: a.status || 'pending',
      deadline: a.deadline || '',
      completed: Boolean(hasCompletedReview),
      declined: a.status === 'declined'
    });
  }

  // Fallback for legacy submissions that only populate s.reviewers[]
  for (const revUsername of (s.reviewers || [])) {
    const uname = String(revUsername || '').trim().toLowerCase();
    if (!uname || seenReviewers.has(uname)) continue;
    seenReviewers.add(uname);
    const u = userByUsername.get(uname);
    const hasCompletedReview = rawReviews.some(
      r => String(r.reviewer || '').trim().toLowerCase() === uname && !r.draft && r.status !== 'draft'
    );
    assignments.push({
      username: revUsername,
      name: u?.name || revUsername,
      workType: 'formal_review',
      status: hasCompletedReview ? 'review_submitted' : 'pending',
      deadline: '',
      completed: Boolean(hasCompletedReview),
      declined: false
    });
  }

  return assignments;
}

function buildTrackReport(track, context = {}) {
  const allSubs = context.allSubmissions || store.all();
  const allUsers = context.allUsers || users.getUsers();
  const shareMap = context.shareMap || getAllShares();

  const userByUsername = new Map();
  const userByEmail = new Map();
  for (const u of allUsers) {
    if (u.username) userByUsername.set(String(u.username).trim().toLowerCase(), u);
    if (u.email) userByEmail.set(String(u.email).trim().toLowerCase(), u);
  }

  const chairInfo = resolveTrackChairs(track, allUsers);
  const trackSubs = allSubs
    .filter(s => submissionMatchesTrack(s, track))
    .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));

  // Build deduplicated author directory & paper details
  const authorMap = new Map();
  const paperReviewerSet = new Set();

  let fullPapers = 0;
  let pendingPapers = 0;
  let underReviewPapers = 0;
  let approvedPapers = 0;
  let rejectedPapers = 0;
  let pendingAbstractScreening = 0;
  let awaitingFullPaper = 0;
  let completedReviews = 0;
  let pendingReviews = 0;

  const papers = [];

  for (const s of trackSubs) {
    const files = Array.isArray(s.files) ? s.files : [];
    const hasFullPaper = files.some(f => f.kind === 'paper-pdf' || f.kind === 'paper-docx');
    const hasAbstract = Boolean(s.abstract || files.some(f => f.kind === 'abstract' || f.kind === 'initial-pdf'));
    if (hasFullPaper) fullPapers++;

    const status = s.status || 'abstract_review';
    if (PENDING_STATUSES.has(status)) pendingPapers++;
    else if (UNDER_REVIEW_STATUSES.has(status)) underReviewPapers++;
    else if (APPROVED_STATUSES.has(status)) approvedPapers++;
    else if (REJECTED_STATUSES.has(status)) rejectedPapers++;
    else pendingPapers++;

    if (status === 'abstract_review') pendingAbstractScreening++;
    if (status === 'full_paper_due') awaitingFullPaper++;

    const contactUser = s.authorUsername
      ? userByUsername.get(String(s.authorUsername).trim().toLowerCase())
      : (s.contact?.email ? userByEmail.get(String(s.contact.email).trim().toLowerCase()) : null);

    const assignments = normalizeAssignmentsForPaper(s, userByUsername);
    let paperCompleted = 0;
    let paperPending = 0;
    for (const a of assignments) {
      paperReviewerSet.add(String(a.username).trim().toLowerCase());
      if (a.declined) continue;
      if (a.completed) {
        paperCompleted++;
        completedReviews++;
      } else {
        paperPending++;
        pendingReviews++;
      }
    }

    // Track authors from this paper
    const registerAuthor = ({ name, email, username, roleLabel, country, affiliation }) => {
      const cleanEmail = String(email || '').trim().toLowerCase();
      const cleanName = String(name || '').trim();
      if (!cleanEmail && !cleanName) return;
      const key = cleanEmail || `name:${cleanName.toLowerCase()}`;
      let entry = authorMap.get(key);
      if (!entry) {
        const matchedUser = (username && userByUsername.get(String(username).trim().toLowerCase())) ||
          (cleanEmail && userByEmail.get(cleanEmail)) || null;
        entry = {
          name: cleanName || matchedUser?.name || 'Author',
          email: cleanEmail || matchedUser?.email || '',
          username: matchedUser?.username || username || '',
          affiliation: affiliation || matchedUser?.affiliation || '',
          department: matchedUser?.department || '',
          country: country || matchedUser?.country || s.country || '',
          roles: [],
          paperIds: [],
          papers: []
        };
        authorMap.set(key, entry);
      }
      if (roleLabel && !entry.roles.includes(roleLabel)) entry.roles.push(roleLabel);
      if (!entry.paperIds.includes(s.id)) {
        entry.paperIds.push(s.id);
        entry.papers.push({
          id: s.id,
          title: s.title || '',
          status,
          statusLabel: C.STATUS[status]?.label || status,
          createdAt: s.createdAt || ''
        });
      }
    };

    registerAuthor({
      name: s.contact?.name || contactUser?.name || '',
      email: s.contact?.email || contactUser?.email || '',
      username: s.authorUsername || '',
      roleLabel: 'Corresponding Author',
      country: s.country || contactUser?.country || '',
      affiliation: contactUser?.affiliation || ''
    });

    if (s.presenter?.email || s.presenter?.name) {
      const sameEmail = s.presenter?.email && s.contact?.email &&
        String(s.presenter.email).trim().toLowerCase() === String(s.contact.email).trim().toLowerCase();
      if (!sameEmail) {
        registerAuthor({
          name: s.presenter.name || '',
          email: s.presenter.email || '',
          roleLabel: 'Presenting Author',
          country: s.country || ''
        });
      }
    }

    papers.push({
      id: s.id,
      title: s.title || 'Untitled Submission',
      theme: s.theme || track.title,
      paperType: s.paperType || '',
      format: s.format || '',
      mode: s.mode || '',
      round: s.round || 0,
      createdAt: s.createdAt || '',
      updatedAt: s.updatedAt || '',
      status,
      statusLabel: C.STATUS[status]?.label || status,
      tone: C.STATUS[status]?.tone || 'info',
      authorName: s.contact?.name || contactUser?.name || '',
      authorEmail: s.contact?.email || contactUser?.email || '',
      authorsText: s.authors || '',
      presenterName: s.presenter?.name || '',
      presenterEmail: s.presenter?.email || '',
      country: s.country || contactUser?.country || '',
      affiliation: contactUser?.affiliation || '',
      hasAbstract,
      hasFullPaper,
      reviewers: assignments,
      completedReviewsCount: paperCompleted,
      pendingReviewsCount: paperPending,
      trackChairRecommendation: s.trackChairRecommendation?.recommendation || '',
      finalDecision: Array.isArray(s.decisions) && s.decisions.length ? s.decisions.at(-1).decision : ''
    });
  }

  // Build track reviewers list & track-scoped review progress
  const trackReviewerUsers = allUsers.filter(u => {
    if (u.active === false || u.approved === false || isTestReviewerAccount(u.username)) return false;
    const uname = String(u.username || '').trim().toLowerCase();
    const assignedToTrackSub = paperReviewerSet.has(uname);
    if (u.role !== 'reviewer' && !assignedToTrackSub) return false;
    const uTracks = getUserTracks(u);
    const inTrack = uTracks.some(ut =>
      canonicalTrackMatches(ut, track.title) ||
      canonicalTrackMatches(ut, track.id) ||
      (track.slug && canonicalTrackMatches(ut, track.slug))
    );
    return inTrack || assignedToTrackSub;
  });

  const reviewers = trackReviewerUsers.map(u => {
    const uname = String(u.username || '').trim().toLowerCase();
    let assignedCount = 0;
    let revCompleted = 0;
    let revPending = 0;
    for (const p of papers) {
      const match = p.reviewers.find(a => String(a.username || '').trim().toLowerCase() === uname && !a.declined);
      if (match) {
        assignedCount++;
        if (match.completed) revCompleted++;
        else revPending++;
      }
    }
    return {
      username: u.username,
      name: u.name || u.username,
      email: u.email || '',
      affiliation: u.affiliation || '',
      department: u.department || '',
      assignedCount,
      completedReviews: revCompleted,
      pendingReviews: revPending
    };
  });

  const authors = [...authorMap.values()].map(a => ({
    ...a,
    paperCount: a.paperIds.length
  }));

  const stats = {
    totalAuthors: authors.length,
    totalPapers: papers.length,
    totalAbstracts: papers.filter(p => p.hasAbstract).length,
    totalFullPapers: fullPapers,
    pendingPapers,
    approvedPapers,
    rejectedPapers,
    underReviewPapers,
    pendingAbstractScreening,
    awaitingFullPaper,
    totalReviewers: reviewers.length,
    completedReviews,
    pendingReviews
  };

  const share = shareMap[track.id] || null;

  return {
    trackId: track.id,
    trackNo: track.no || '',
    trackSlug: track.slug || '',
    trackTitle: track.title || '',
    active: track.active !== false && !track.archived,
    chairName: chairInfo.primaryChairName,
    chairUsername: chairInfo.primaryChairUsername,
    chairs: chairInfo.chairs,
    chairNames: chairInfo.chairNames,
    chairUsernames: chairInfo.chairUsernames,
    stats,
    authors,
    papers,
    reviewers,
    share,
    isShared: Boolean(share),
    generatedAt: new Date().toISOString()
  };
}

function buildAllTrackReports() {
  const allTracks = tracks.getTracks();
  const context = {
    allSubmissions: store.all(),
    allUsers: users.getUsers(),
    shareMap: getAllShares()
  };
  return allTracks.map(t => buildTrackReport(t, context));
}

function buildReportsForChairUser(user) {
  if (!user) return [];
  const allTracks = tracks.getTracks();
  const scopedTracks = user.role === 'admin'
    ? allTracks
    : allTracks.filter(t => userIsChairOfTrack(user, t));
  const context = {
    allSubmissions: store.all(),
    allUsers: users.getUsers(),
    shareMap: getAllShares()
  };
  return scopedTracks.map(t => buildTrackReport(t, context));
}

module.exports = {
  trackMatches,
  getUserTracks,
  canonicalTrackMatches,
  userMatchesAnyTrack,
  userIsChairOfTrack,
  resolveTrackByIdOrSlug,
  resolveTrackChairs,
  getAllShares,
  getShareRecord,
  saveShareRecord,
  buildTrackReport,
  buildAllTrackReports,
  buildReportsForChairUser
};
