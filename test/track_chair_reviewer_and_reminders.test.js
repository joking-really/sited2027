const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sited27-tc-rev-rem-'));
Object.assign(process.env, {
  DATA_DIR: path.join(tmp, 'data'),
  UPLOAD_DIR: path.join(tmp, 'uploads'),
  SESSION_SECRET: 'test-secret'
});

const app = require('../server');
const mailer = require('../lib/mailer');
const store = require('../lib/store');
const { setupTestServer } = require('./testEnv');
const { samplePdfBuffer, sampleSubmissionFields } = require('./e2e/helpers/fixtures');
const testEnv = setupTestServer(app);

let base;

before(async () => {
  const env = await testEnv.start();
  base = env.base;
  mailer.enableTestCapture();
  mailer.clearCapturedEmails();
});

after(() => {
  mailer.resetMailer();
  testEnv.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function callJson(method, urlPath, body, cookie) {
  const headers = { 'content-type': 'application/json' };
  if (cookie) headers.cookie = cookie;
  const res = await fetch(base + urlPath, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const setCookie = res.headers.get('set-cookie');
  return {
    status: res.status,
    body: await res.json().catch(() => null),
    cookie: setCookie ? setCookie.split(';')[0] : null
  };
}

async function createSampleSubmission(authorCookie, theme, contactEmail, presenterName = 'Dr. Bilal Ahmed') {
  const form = new FormData();
  const fields = {
    ...sampleSubmissionFields,
    theme,
    contactName: presenterName,
    contactEmail,
    presenterName,
    presenterEmail: contactEmail
  };
  for (const [k, v] of Object.entries(fields)) {
    form.append(k, String(v));
  }
  form.append('abstractFile', new Blob([samplePdfBuffer], { type: 'application/pdf' }), 'paper.pdf');

  const res = await fetch(base + '/api/submissions', {
    method: 'POST',
    headers: { cookie: authorCookie },
    body: form
  });
  const body = await res.json();
  assert.equal(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(body)}`);
  return body.id;
}

test('1. Dashboard UI exposes Send Reminder modal/buttons, Track Chair Add Reviewer UI, and track-filtered reviewer assignment', async () => {
  const dashHtml = await fetch(base + '/dashboard').then(r => r.text());
  // Updated version check to match any numeric cache-buster query string (?v=...)
  assert.match(dashHtml, /\/dashboard\.js\?v=\d+/);
  assert.match(dashHtml, /id="btnTcAddReviewer"/);
  assert.match(dashHtml, /id="btnTcViewReviewers"/);
  assert.match(dashHtml, /id="btnTcToolbarReminder"/);
  assert.match(dashHtml, /id="tcAddReviewerModal"/);
  assert.match(dashHtml, /id="tcAddReviewerForm"/);
  assert.match(dashHtml, /id="tcReviewersListModal"/);
  assert.match(dashHtml, /id="reminderModal"/);
  assert.match(dashHtml, /id="reminderPaperSelectWrap"/);
  assert.match(dashHtml, /id="reminderForm"/);
  assert.match(dashHtml, /id="reminderNote"/);
  assert.doesNotMatch(dashHtml, /<textarea[^>]*id="reminderNote"[^>]*required/i, 'Reminder note must be optional');

  const dashJs = await fetch(base + '/dashboard.js').then(r => r.text());
  assert.match(dashJs, /btn-tc-reminder/);
  assert.match(dashJs, /btnTcDrawerReminder/);
  assert.match(dashJs, /btn-rev-reminder/);
  assert.match(dashJs, /openTcAddReviewerModal/);
  assert.match(dashJs, /\/api\/staff\/track-chair\/reviewers/);
  assert.match(dashJs, /populateReminderModalForSubmission/);
  assert.match(dashJs, /\/api\/staff\/reviewers\?submissionId=/);
  assert.match(dashJs, /reminderSubmitting/);
  assert.doesNotMatch(dashJs, /\balert\s*\(/);
});

test('2. Track Chair sees and assigns ONLY reviewers in their assigned track; Admin retains full access', async () => {
  const adminLogin = await callJson('POST', '/api/auth/login', { username: 'admin', password: 'cited-admin-2027' });
  const chairAiLogin = await callJson('POST', '/api/auth/login', { username: 'chair_ai', password: 'chair-pass-27' });
  const chairCivilLogin = await callJson('POST', '/api/auth/login', { username: 'chair_civil', password: 'chair-pass-27' });
  const authorLogin = await callJson('POST', '/api/auth/login', { username: 'author1', password: 'author-pass-27' });

  const adminCookie = adminLogin.cookie;
  const chairAiCookie = chairAiLogin.cookie;
  const chairCivilCookie = chairCivilLogin.cookie;

  // Create another AI-track reviewer and an unassigned reviewer (no track)
  const aiRev2 = await callJson('POST', '/api/staff/users', {
    username: 'rev_ai_extra',
    email: 'rev_ai_extra@ptut.edu.pk',
    password: 'password123',
    name: 'Dr. AI Reviewer Two',
    role: 'reviewer',
    tracks: ['Artificial Intelligence, Computing & Digital Technologies']
  }, adminCookie);
  assert.equal(aiRev2.status, 201);

  const noTrackRev = await callJson('POST', '/api/staff/users', {
    username: 'rev_notrack',
    email: 'rev_notrack@ptut.edu.pk',
    password: 'password123',
    name: 'Dr. Unassigned Track Reviewer',
    role: 'reviewer',
    tracks: []
  }, adminCookie);
  assert.equal(noTrackRev.status, 201);

  const aiSubId = await createSampleSubmission(
    authorLogin.cookie,
    '1. Artificial Intelligence, Computing & Digital Technologies',
    'presenter_ai@ptut.edu.pk',
    'Dr. AI Presenter'
  );
  const civilSubId = await createSampleSubmission(
    authorLogin.cookie,
    '5. Civil Engineering, Construction & Infrastructure Technologies',
    'presenter_civil@ptut.edu.pk',
    'Dr. Civil Presenter'
  );

  // Track Chair (AI) sees ONLY AI reviewers (never Civil reviewer2 or unassigned rev_notrack)
  const aiPool = await callJson('GET', '/api/staff/reviewers', undefined, chairAiCookie);
  assert.equal(aiPool.status, 200);
  assert.ok(aiPool.body.some(r => r.username === 'reviewer1'));
  assert.ok(aiPool.body.some(r => r.username === 'rev_ai_extra'));
  assert.equal(aiPool.body.some(r => r.username === 'reviewer2'), false, 'AI Track Chair must NOT see Civil reviewer2');
  assert.equal(aiPool.body.some(r => r.username === 'rev_notrack'), false, 'AI Track Chair must NOT see unassigned reviewer');

  // Track Chair (AI) querying with Civil submissionId is forbidden
  const aiPoolCivilSub = await callJson('GET', `/api/staff/reviewers?submissionId=${civilSubId}`, undefined, chairAiCookie);
  assert.equal(aiPoolCivilSub.status, 403);

  // Track Chair (Civil) sees ONLY Civil reviewer2
  const civilPool = await callJson('GET', '/api/staff/reviewers', undefined, chairCivilCookie);
  assert.equal(civilPool.status, 200);
  assert.ok(civilPool.body.some(r => r.username === 'reviewer2'));
  assert.equal(civilPool.body.some(r => r.username === 'reviewer1'), false, 'Civil Track Chair must NOT see AI reviewer1');
  assert.equal(civilPool.body.some(r => r.username === 'rev_ai_extra'), false);

  // Admin retains full visibility across all tracks and unassigned reviewers
  const adminPool = await callJson('GET', '/api/staff/reviewers', undefined, adminCookie);
  assert.equal(adminPool.status, 200);
  assert.ok(adminPool.body.some(r => r.username === 'reviewer1'));
  assert.ok(adminPool.body.some(r => r.username === 'reviewer2'));
  assert.ok(adminPool.body.some(r => r.username === 'rev_ai_extra'));
  assert.ok(adminPool.body.some(r => r.username === 'rev_notrack'));

  // Track Chair (AI) CAN assign AI reviewer to AI paper
  const okAssign = await callJson('POST', `/api/staff/submissions/${aiSubId}/assign-reviewer`, {
    reviewerUsername: 'reviewer1',
    workType: 'formal_review'
  }, chairAiCookie);
  assert.equal(okAssign.status, 200);

  // Track Chair (AI) CANNOT assign Civil reviewer2 or unassigned reviewer to AI paper
  const badSingle = await callJson('POST', `/api/staff/submissions/${aiSubId}/assign-reviewer`, {
    reviewerUsername: 'reviewer2',
    workType: 'formal_review'
  }, chairAiCookie);
  assert.equal(badSingle.status, 403);

  const badNoTrack = await callJson('POST', `/api/staff/submissions/${aiSubId}/assign-reviewer`, {
    reviewerUsername: 'rev_notrack',
    workType: 'formal_review'
  }, chairAiCookie);
  assert.equal(badNoTrack.status, 403);

  const badBulk = await callJson('POST', `/api/staff/submissions/${aiSubId}/reviewers`, {
    reviewers: ['reviewer1', 'reviewer2']
  }, chairAiCookie);
  assert.equal(badBulk.status, 403);

  // Admin CAN assign any reviewer (including cross-track reviewer2) to any paper
  const adminAssign = await callJson('POST', `/api/staff/submissions/${aiSubId}/assign-reviewer`, {
    reviewerUsername: 'reviewer2',
    workType: 'screening_only'
  }, adminCookie);
  assert.equal(adminAssign.status, 200);
});

test('3. Track Chair & Reviewer Send Reminder: optional note, DB persistence, email/notification delivery, double-blind & duplicate guards', async () => {
  const adminLogin = await callJson('POST', '/api/auth/login', { username: 'admin', password: 'cited-admin-2027' });
  const chairAiLogin = await callJson('POST', '/api/auth/login', { username: 'chair_ai', password: 'chair-pass-27' });
  const chairCivilLogin = await callJson('POST', '/api/auth/login', { username: 'chair_civil', password: 'chair-pass-27' });
  const rev1Login = await callJson('POST', '/api/auth/login', { username: 'reviewer1', password: 'review-one-27' });
  const rev2Login = await callJson('POST', '/api/auth/login', { username: 'reviewer2', password: 'review-two-27' });
  const authorLogin = await callJson('POST', '/api/auth/login', { username: 'author1', password: 'author-pass-27' });

  const subId = await createSampleSubmission(
    authorLogin.cookie,
    '1. Artificial Intelligence, Computing & Digital Technologies',
    'author@ptut.edu.pk',
    'Dr. Reminder Author'
  );

  // Assign reviewer1 (AI) to this paper
  const assignRes = await callJson('POST', `/api/staff/submissions/${subId}/assign-reviewer`, {
    reviewerUsername: 'reviewer1',
    workType: 'formal_review'
  }, chairAiLogin.cookie);
  assert.equal(assignRes.status, 200);

  // Unauthorized checks: anonymous (401), author (403), unassigned reviewer2 (403), cross-track chair_civil (403)
  assert.equal((await callJson('POST', `/api/staff/submissions/${subId}/reminder`, { note: 'Unauth' })).status, 401);
  assert.equal((await callJson('POST', `/api/staff/submissions/${subId}/reminder`, { note: 'Author' }, authorLogin.cookie)).status, 403);
  assert.equal((await callJson('POST', `/api/staff/submissions/${subId}/reminder`, { note: 'Unassigned' }, rev2Login.cookie)).status, 403);
  assert.equal((await callJson('POST', `/api/staff/submissions/${subId}/reminder`, { note: 'Wrong track' }, chairCivilLogin.cookie)).status, 403);

  // A. Track Chair sends reminder WITHOUT a note
  mailer.clearCapturedEmails();
  const tcNoNote = await callJson('POST', `/api/staff/submissions/${subId}/reminder`, {
    note: '',
    requestId: 'req_tc_1'
  }, chairAiLogin.cookie);
  assert.equal(tcNoNote.status, 201);
  assert.equal(tcNoNote.body.ok, true);
  assert.equal(tcNoNote.body.reminder.sender, 'chair_ai');
  assert.equal(tcNoNote.body.reminder.recipient, 'author@ptut.edu.pk');
  assert.equal(tcNoNote.body.reminder.paperId, subId);
  assert.equal(tcNoNote.body.reminder.note, '');
  assert.ok(tcNoNote.body.reminder.sentAt);
  assert.equal(tcNoNote.body.reminder.emailSent, true);
  assert.equal(tcNoNote.body.reminder.notificationSent, true);

  let emails = mailer.getCapturedEmails();
  assert.equal(emails.length, 1);
  assert.match(String(emails[0].to), /author@ptut\.edu\.pk/);
  assert.match(emails[0].subject, new RegExp(subId));

  // Duplicate submission guard: repeating exact requestId or identical note within 15s returns 409
  const tcDup = await callJson('POST', `/api/staff/submissions/${subId}/reminder`, {
    note: '',
    requestId: 'req_tc_1'
  }, chairAiLogin.cookie);
  assert.equal(tcDup.status, 409);

  const tcRapidDup = await callJson('POST', `/api/staff/submissions/${subId}/reminder`, {
    note: ''
  }, chairAiLogin.cookie);
  assert.equal(tcRapidDup.status, 409);

  // B. Track Chair sends reminder WITH a note
  mailer.clearCapturedEmails();
  const tcWithNote = await callJson('POST', `/api/staff/submissions/${subId}/reminder`, {
    note: 'Please upload the full manuscript before Friday.',
    requestId: 'req_tc_2'
  }, chairAiLogin.cookie);
  assert.equal(tcWithNote.status, 201);
  assert.equal(tcWithNote.body.reminder.note, 'Please upload the full manuscript before Friday.');
  emails = mailer.getCapturedEmails();
  assert.equal(emails.length, 1);
  assert.match(emails[0].text, /Please upload the full manuscript before Friday\./);

  // C. Reviewer sends reminder WITHOUT a note -> double-blind preserved on response, email, and notifications
  mailer.clearCapturedEmails();
  const revNoNote = await callJson('POST', `/api/staff/submissions/${subId}/reminder`, {
    requestId: 'req_rev_1'
  }, rev1Login.cookie);
  assert.equal(revNoNote.status, 201);
  assert.equal(revNoNote.body.ok, true);
  assert.equal(revNoNote.body.reminder.recipient, undefined, 'Reviewer must NOT receive author email in response');
  assert.equal(revNoNote.body.reminder.recipientMasked, 'Corresponding Author (Double-Blind)');
  assert.equal(revNoNote.body.reminder.emailSent, true);

  emails = mailer.getCapturedEmails();
  assert.equal(emails.length, 1);
  assert.match(String(emails[0].to), /author@ptut\.edu\.pk/);
  assert.doesNotMatch(`${emails[0].subject}\n${emails[0].text}\n${emails[0].html}`, /reviewer1|Muhammad Imran|m\.imran@ptut\.edu\.pk/i, 'Email from reviewer must preserve double-blind');

  // D. Reviewer sends reminder WITH a note -> delivered and reviewer identity scrubbed even if mentioned
  mailer.clearCapturedEmails();
  const revWithNote = await callJson('POST', `/api/staff/submissions/${subId}/reminder`, {
    note: 'Please clarify Section 3 methodology (from Dr. Muhammad Imran).',
    requestId: 'req_rev_2'
  }, rev1Login.cookie);
  assert.equal(revWithNote.status, 201);
  emails = mailer.getCapturedEmails();
  assert.equal(emails.length, 1);
  assert.match(emails[0].text, /Please clarify Section 3 methodology/);
  assert.doesNotMatch(`${emails[0].text}\n${emails[0].html}`, /Muhammad Imran|reviewer1/i);

  // Verify database persistence on submission record
  const stored = store.get(subId);
  assert.equal(stored.reminders.length, 4);
  assert.ok(stored.reminders.every(r => r.sender && r.recipient && r.paperId === subId && r.sentAt));

  // Verify Author received portal notifications (without leaking reviewer identity)
  const authorNotifs = await callJson('GET', '/api/auth/notifications', undefined, authorLogin.cookie);
  assert.equal(authorNotifs.status, 200);
  const subNotifs = authorNotifs.body.filter(n => n.title.includes(subId));
  assert.ok(subNotifs.length >= 4);
  for (const n of subNotifs) {
    assert.doesNotMatch(`${n.title} ${n.message}`, /reviewer1|Muhammad Imran/i);
  }

  // Verify Reviewer assignments endpoint reflects myReminders count without exposing author PII
  const revAsgs = await callJson('GET', '/api/staff/reviewer/assignments', undefined, rev1Login.cookie);
  assert.equal(revAsgs.status, 200);
  const asg = revAsgs.body.find(a => a.submissionId === subId);
  assert.ok(asg);
  assert.equal(asg.remindersCount, 2);
  assert.doesNotMatch(JSON.stringify(asg), /author@ptut\.edu\.pk|Dr\. Bilal Ahmed/);

  // Verify terminal paper cannot receive reminders
  const adminNote = await callJson('POST', `/api/staff/submissions/${subId}/abstract`, { decision: 'decline', note: 'Out of scope' }, adminLogin.cookie);
  assert.equal(adminNote.status, 200);
  const closedRem = await callJson('POST', `/api/staff/submissions/${subId}/reminder`, { note: 'After close' }, chairAiLogin.cookie);
  assert.equal(closedRem.status, 409);
});

test('4. Track Chair can add a reviewer strictly within their assigned track and assign them immediately', async () => {
  const chairAiLogin = await callJson('POST', '/api/auth/login', { username: 'chair_ai', password: 'chair-pass-27' });
  const chairCivilLogin = await callJson('POST', '/api/auth/login', { username: 'chair_civil', password: 'chair-pass-27' });
  const authorLogin = await callJson('POST', '/api/auth/login', { username: 'author1', password: 'author-pass-27' });
  const rev1Login = await callJson('POST', '/api/auth/login', { username: 'reviewer1', password: 'review-one-27' });
  assert.equal(rev1Login.status, 200);

  // Author or regular reviewer cannot create reviewers via Track Chair endpoint
  const authorAttempt = await callJson('POST', '/api/staff/track-chair/reviewers', {
    name: 'Blocked Author Rev',
    username: 'blocked_author_rev',
    email: 'blocked_author_rev@ptut.edu.pk',
    password: 'Password123'
  }, authorLogin.cookie);
  assert.equal(authorAttempt.status, 403);

  const revAttempt = await callJson('POST', '/api/staff/track-chair/reviewers', {
    name: 'Blocked Rev',
    username: 'blocked_rev_user',
    email: 'blocked_rev_user@ptut.edu.pk',
    password: 'Password123'
  }, rev1Login.cookie);
  assert.equal(revAttempt.status, 403);

  // Track Chair cannot escalate created user role to admin or track_chair
  const roleEscalation = await callJson('POST', '/api/staff/track-chair/reviewers', {
    role: 'admin',
    name: 'Bad Role Escalation',
    username: 'bad_role_rev',
    email: 'bad_role_rev@ptut.edu.pk',
    password: 'Password123'
  }, chairAiLogin.cookie);
  assert.equal(roleEscalation.status, 403);

  // Track Chair cannot create a reviewer for another track
  const crossTrackCreate = await callJson('POST', '/api/staff/track-chair/reviewers', {
    track: '2. Civil, Structural & Sustainable Infrastructure',
    name: 'Wrong Track Rev',
    username: 'wrong_track_rev',
    email: 'wrong_track_rev@ptut.edu.pk',
    password: 'Password123'
  }, chairAiLogin.cookie);
  assert.equal(crossTrackCreate.status, 403);

  // AI Track Chair creates a reviewer scoped to their own track
  const createRes = await callJson('POST', '/api/staff/track-chair/reviewers', {
    name: 'Dr. Sanaullah Malik',
    username: 'sanaullah_ai_rev',
    email: 'sanaullah_ai_rev@ptut.edu.pk',
    password: 'Password123',
    affiliation: 'PTUT',
    department: 'Computer Science'
  }, chairAiLogin.cookie);
  assert.equal(createRes.status, 201);
  assert.equal(createRes.body.ok, true);
  assert.equal(createRes.body.reviewer.username, 'sanaullah_ai_rev');
  assert.equal(createRes.body.reviewer.role, 'reviewer');
  assert.match(createRes.body.reviewer.track, /Artificial Intelligence/i);

  // Newly added reviewer appears in AI Chair's reviewer list, NOT in Civil Chair's reviewer list
  const aiRevs = await callJson('GET', '/api/staff/reviewers', undefined, chairAiLogin.cookie);
  assert.equal(aiRevs.status, 200);
  assert.ok(aiRevs.body.some(r => r.username === 'sanaullah_ai_rev'));

  const civilRevs = await callJson('GET', '/api/staff/reviewers', undefined, chairCivilLogin.cookie);
  assert.equal(civilRevs.status, 200);
  assert.ok(!civilRevs.body.some(r => r.username === 'sanaullah_ai_rev'));

  // Newly added reviewer can sign in and be assigned to an AI submission
  const newRevLogin = await callJson('POST', '/api/auth/login', { username: 'sanaullah_ai_rev', password: 'Password123' });
  assert.equal(newRevLogin.status, 200);

  const aiSubId = await createSampleSubmission(
    authorLogin.cookie,
    '1. Artificial Intelligence, Computing & Digital Technologies',
    'author@ptut.edu.pk'
  );
  const assignNewRev = await callJson('POST', `/api/staff/submissions/${aiSubId}/assign-reviewer`, {
    reviewerUsername: 'sanaullah_ai_rev',
    workType: 'formal_review'
  }, chairAiLogin.cookie);
  assert.equal(assignNewRev.status, 200);
  assert.ok(assignNewRev.body.reviewers.includes('sanaullah_ai_rev'));
});
