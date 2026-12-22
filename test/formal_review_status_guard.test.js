const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sited27-formal-rev-guard-'));
Object.assign(process.env, {
  DATA_DIR: path.join(tmp, 'data'),
  UPLOAD_DIR: path.join(tmp, 'uploads'),
  SESSION_SECRET: 'test-secret-formal-guard'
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

async function createSampleSubmission(authorCookie, email, titleSuffix) {
  const form = new FormData();
  const fields = {
    ...sampleSubmissionFields,
    title: `Crisis Resilience System ${titleSuffix}`,
    theme: '1. Artificial Intelligence, Computing & Digital Technologies',
    contactName: 'Dr. Bilal Ahmed',
    contactEmail: email,
    presenterName: 'Dr. Bilal Ahmed',
    presenterEmail: email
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

const VALID_REVIEW_PAYLOAD = {
  scores: { originality: 8, quality: 8, clarity: 8, relevance: 9, significance: 8 },
  recommendation: 'Accept',
  comments: 'Detailed scholarly evaluation with clear methodology and reproducible experimental validation.'
};

test('1. Frontend dashboard.js enforces screening_only default during abstract_review and disables formal review on ineligible statuses', async () => {
  const dashJs = await fetch(base + '/dashboard.js').then(r => r.text());
  assert.match(dashJs, /FORMAL_REVIEW_ELIGIBLE_STATUSES/);
  assert.match(dashJs, /getFormalReviewIneligibleReason/);
  assert.match(dashJs, /isAbstractReview/);
  assert.match(dashJs, /screeningRadio\.checked\s*=\s*true/);
  assert.match(dashJs, /formalRadio\.disabled\s*=\s*true/);
  assert.match(dashJs, /Formal Review Unavailable:/);
  assert.match(dashJs, /btn-open-formal[\s\S]*isFormalEligible\s*\?\s*''\s*:\s*` disabled/);
});

test('2. screening_only assignment and screening submission remain allowed during abstract_review', async () => {
  const authorLogin = await callJson('POST', '/api/auth/login', { username: 'author1', password: 'author-pass-27' });
  const chairLogin = await callJson('POST', '/api/auth/login', { username: 'chair_ai', password: 'chair-pass-27' });
  const rev1Login = await callJson('POST', '/api/auth/login', { username: 'reviewer1', password: 'review-one-27' });

  const subId = await createSampleSubmission(authorLogin.cookie, 'screen_only_test@ptut.edu.pk', 'Screening Case');

  const assignRes = await callJson('POST', `/api/staff/submissions/${subId}/assign-reviewer`, {
    reviewerUsername: 'reviewer1',
    workType: 'screening_only',
    instructions: 'Check track scope.'
  }, chairLogin.cookie);
  assert.equal(assignRes.status, 200);
  assert.equal(assignRes.body.status, 'abstract_review');
  const asg = assignRes.body.reviewerAssignments.find(a => a.reviewerUsername === 'reviewer1');
  assert.equal(asg.type, 'screening_only');

  const screenRes = await callJson('POST', `/api/staff/assignments/${asg.id}/screen`, {
    recommendation: 'proceed',
    comments: 'Fits conference scope.'
  }, rev1Login.cookie);
  assert.equal(screenRes.status, 200);
  assert.equal(screenRes.body.assignmentStatus, 'screening_completed');
});

test('3. Rejects formal_review assignment and formal review submission across ineligible statuses', async () => {
  const adminLogin = await callJson('POST', '/api/auth/login', { username: 'admin', password: 'cited-admin-2027' });
  const authorLogin = await callJson('POST', '/api/auth/login', { username: 'author1', password: 'author-pass-27' });
  const chairLogin = await callJson('POST', '/api/auth/login', { username: 'chair_ai', password: 'chair-pass-27' });
  const rev1Login = await callJson('POST', '/api/auth/login', { username: 'reviewer1', password: 'review-one-27' });

  // Create a second reviewer in AI track so reviewer1 can test existing assignment rejection while reviewer2 tests new assignment rejection
  await callJson('POST', '/api/staff/users', {
    username: 'rev_ai_guard',
    email: 'rev_ai_guard@ptut.edu.pk',
    password: 'password123',
    name: 'Dr. Guard Reviewer',
    role: 'reviewer',
    tracks: ['1. Artificial Intelligence, Computing & Digital Technologies']
  }, adminLogin.cookie);

  const subId = await createSampleSubmission(authorLogin.cookie, 'ineligible_guard@ptut.edu.pk', 'Ineligible Case');

  // Cannot assign formal_review via /assign-reviewer or /reviewers while in abstract_review
  const badAssign = await callJson('POST', `/api/staff/submissions/${subId}/assign-reviewer`, {
    reviewerUsername: 'reviewer1',
    workType: 'formal_review'
  }, chairLogin.cookie);
  assert.equal(badAssign.status, 409);

  const badBulkAssign = await callJson('POST', `/api/staff/submissions/${subId}/reviewers`, {
    reviewers: ['reviewer1']
  }, adminLogin.cookie);
  assert.equal(badBulkAssign.status, 409);

  // Legacy/existing assignment on an ineligible status must still reject formal review submission cleanly
  store.update(subId, s => {
    s.reviewers = ['reviewer1'];
    s.reviewerAssignments = [{
      id: 'asg_legacy_guard',
      reviewerUsername: 'reviewer1',
      reviewerName: 'Reviewer One',
      type: 'formal_review',
      status: 'assigned'
    }];
  });

  const ineligibleStatuses = [
    'abstract_review',
    'abstract_declined',
    'rejected',
    'accepted',
    'camera_ready_track_check',
    'camera_ready_admin_check',
    'camera_ready_check'
  ];

  for (const st of ineligibleStatuses) {
    store.update(subId, s => { s.status = st; });

    const badAsgAssign = await callJson('POST', `/api/staff/submissions/${subId}/assign-reviewer`, {
      reviewerUsername: 'rev_ai_guard',
      workType: 'formal_review'
    }, chairLogin.cookie);
    assert.equal(badAsgAssign.status, 409, `Expected 409 for /assign-reviewer in status ${st}`);

    const badBulkNew = await callJson('POST', `/api/staff/submissions/${subId}/reviewers`, {
      reviewers: ['reviewer1', 'rev_ai_guard']
    }, adminLogin.cookie);
    assert.equal(badBulkNew.status, 409, `Expected 409 for /reviewers adding new reviewer in status ${st}`);

    const badAsgReview = await callJson('POST', `/api/staff/assignments/asg_legacy_guard/review`, VALID_REVIEW_PAYLOAD, rev1Login.cookie);
    assert.equal(badAsgReview.status, 409, `Expected 409 for /assignments/:id/review in status ${st}`);
    assert.match(badAsgReview.body.error, /Formal reviews can only be submitted/);

    const badSubReview = await callJson('POST', `/api/staff/submissions/${subId}/reviews`, VALID_REVIEW_PAYLOAD, rev1Login.cookie);
    assert.equal(badSubReview.status, 409, `Expected 409 for /submissions/:id/reviews in status ${st}`);
    assert.match(badSubReview.body.error, /Formal reviews can only be submitted/);
  }
});

test('4. Allows formal_review assignment and submission across all eligible statuses and syncs status when full paper exists', async () => {
  const adminLogin = await callJson('POST', '/api/auth/login', { username: 'admin', password: 'cited-admin-2027' });
  const authorLogin = await callJson('POST', '/api/auth/login', { username: 'author1', password: 'author-pass-27' });
  const chairLogin = await callJson('POST', '/api/auth/login', { username: 'chair_ai', password: 'chair-pass-27' });
  const rev1Login = await callJson('POST', '/api/auth/login', { username: 'reviewer1', password: 'review-one-27' });

  const eligibleStatuses = ['full_paper_due', 'under_review', 'minor_revision', 'major_revision'];

  for (const st of eligibleStatuses) {
    const subId = await createSampleSubmission(authorLogin.cookie, `eligible_${st}@ptut.edu.pk`, `Eligible ${st}`);
    store.update(subId, s => {
      s.status = st;
      s.round = 1;
    });

    const assignRes = await callJson('POST', `/api/staff/submissions/${subId}/assign-reviewer`, {
      reviewerUsername: 'reviewer1',
      workType: 'formal_review'
    }, chairLogin.cookie);
    assert.equal(assignRes.status, 200, `Expected 200 assigning formal_review in ${st}`);
    const asg = assignRes.body.reviewerAssignments.find(a => a.reviewerUsername === 'reviewer1');
    assert.ok(asg);

    const revRes = await callJson('POST', `/api/staff/assignments/${asg.id}/review`, VALID_REVIEW_PAYLOAD, rev1Login.cookie);
    assert.equal(revRes.status, 200, `Expected 200 submitting formal review in ${st}`);
    assert.equal(revRes.body.assignmentStatus, 'review_submitted');
  }

  // Status sync check via /reviewers when full_paper_due already has a full paper file attached
  const syncSubId = await createSampleSubmission(authorLogin.cookie, 'sync_check@ptut.edu.pk', 'Sync Check');
  store.update(syncSubId, s => {
    s.status = 'full_paper_due';
    s.round = 1;
    s.files.push({ kind: 'paper-pdf', round: 1, storedName: 'demo-full.pdf', originalName: 'full.pdf', size: 1200 });
  });

  const bulkSyncRes = await callJson('POST', `/api/staff/submissions/${syncSubId}/reviewers`, {
    reviewers: ['reviewer1']
  }, adminLogin.cookie);
  assert.equal(bulkSyncRes.status, 200);
  assert.equal(bulkSyncRes.body.status, 'under_review', 'Bulk /reviewers must advance full_paper_due -> under_review when full paper exists');
});

test('5. Reviewer removal and empty reviewer arrays preserve existing reviews and work cleanly', async () => {
  const adminLogin = await callJson('POST', '/api/auth/login', { username: 'admin', password: 'cited-admin-2027' });
  const authorLogin = await callJson('POST', '/api/auth/login', { username: 'author1', password: 'author-pass-27' });
  const rev1Login = await callJson('POST', '/api/auth/login', { username: 'reviewer1', password: 'review-one-27' });

  const subId = await createSampleSubmission(authorLogin.cookie, 'remove_preserve@ptut.edu.pk', 'Removal Preserve');
  store.update(subId, s => {
    s.status = 'under_review';
    s.round = 1;
  });

  const assignTwo = await callJson('POST', `/api/staff/submissions/${subId}/reviewers`, {
    reviewers: ['reviewer1', 'rev_ai_guard']
  }, adminLogin.cookie);
  assert.equal(assignTwo.status, 200);
  assert.deepEqual(assignTwo.body.reviewers, ['reviewer1', 'rev_ai_guard']);

  // reviewer1 submits a formal review
  const revRes = await callJson('POST', `/api/staff/submissions/${subId}/reviews`, VALID_REVIEW_PAYLOAD, rev1Login.cookie);
  assert.equal(revRes.status, 200);

  // Remove rev_ai_guard while keeping reviewer1 -> reviewer1's assignment & formalReview and submission reviews must be preserved
  const pruneOne = await callJson('POST', `/api/staff/submissions/${subId}/reviewers`, {
    reviewers: ['reviewer1']
  }, adminLogin.cookie);
  assert.equal(pruneOne.status, 200);
  assert.deepEqual(pruneOne.body.reviewers, ['reviewer1']);
  assert.equal(pruneOne.body.reviewerAssignments.length, 1);
  assert.equal(pruneOne.body.reviewerAssignments[0].status, 'review_submitted');
  assert.equal(pruneOne.body.reviews.length, 1);

  // Empty reviewer array [] succeeds even after paper moves to accepted, while preserving existing submitted reviews
  store.update(subId, s => { s.status = 'accepted'; });
  const clearAll = await callJson('POST', `/api/staff/submissions/${subId}/reviewers`, {
    reviewers: []
  }, adminLogin.cookie);
  assert.equal(clearAll.status, 200);
  assert.deepEqual(clearAll.body.reviewers, []);
  assert.deepEqual(clearAll.body.reviewerAssignments, []);
  assert.equal(clearAll.body.reviews.length, 1, 'Existing review records must be preserved when reviewers array is cleared');
});
