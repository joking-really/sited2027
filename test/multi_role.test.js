const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cited27-multirole-'));
Object.assign(process.env, {
  DATA_DIR: path.join(tmp, 'data'),
  UPLOAD_DIR: path.join(tmp, 'uploads'),
  ADMIN_PASSWORD: 'admin-password-test',
  SESSION_SECRET: 'test-secret-multirole'
});

const app = require('../server');
const users = require('../lib/users');
const tracks = require('../lib/tracks');
const { assessContent } = require('../lib/aiDetection');

const { setupTestServer } = require('./testEnv');
const testEnv = setupTestServer(app);

let base;

before(async () => {
  const env = await testEnv.start();
  base = env.base;
});

after(() => {
  testEnv.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function call(method, url, { body, cookie } = {}) {
  const headers = cookie ? { cookie } : {};
  let payload = body;
  if (body && !(body instanceof FormData)) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(base + url, { method, headers, body: payload });
  const setCookie = res.headers.get('set-cookie');
  return { status: res.status, body: await res.json().catch(() => null), cookie: setCookie && setCookie.split(';')[0] };
}

test('1. Stylometric AI Content Assessment Engine', () => {
  // Insufficient text
  const shortText = 'This is a short text.';
  const resShort = assessContent(shortText);
  assert.equal(resShort.band, 'unassessed');
  assert.equal(resShort.label, 'Not Assessed');
  assert.ok(resShort.disclaimer);

  // Standard academic abstract text
  const academicText = 'In this paper, we propose a novel deep learning framework for predictive energy management in educational campus buildings. ' +
    'The experimental methodology combines convolutional neural networks with long short-term memory recurrent architectures. ' +
    'Our empirical evaluation indicates a reduction of 18.4% in peak electricity demand compared to traditional baselines. ' +
    'Furthermore, we conduct an extensive sensitivity analysis regarding varying seasonal weather distributions and occupancy profiles. ' +
    'The practical implementation demonstrates substantial cost reduction and improved environmental sustainability across multi-zone academic facilities.';
  const resAcademic = assessContent(academicText);
  assert.ok(['low', 'moderate', 'high'].includes(resAcademic.band));
  assert.ok(typeof resAcademic.score === 'number');
  assert.ok(resAcademic.indicators);
  assert.ok(resAcademic.disclaimer);
});

test('2. Multi-Role Authentication & Access Control', async () => {
  // Author registration
  const newAuthor = {
    name: 'Dr. Test Author',
    email: 'testauthor@university.edu.pk',
    affiliation: 'PTUT Lahore',
    country: 'Pakistan',
    password: 'password123',
    confirmPassword: 'password123'
  };
  const regRes = await call('POST', '/api/auth/register-author', { body: newAuthor });
  assert.equal(regRes.status, 201);
  assert.equal(regRes.body.user.role, 'author');
  assert.equal(regRes.body.user.email, newAuthor.email);

  // Author login with role verification
  const authorLogin = await call('POST', '/api/auth/login', {
    body: { identifier: newAuthor.email, password: newAuthor.password, requestedRole: 'author' }
  });
  assert.equal(authorLogin.status, 200);
  assert.equal(authorLogin.body.role, 'author');

  // Attempt Author login under Track Chair role tab (should fail with 403)
  const wrongRoleLogin = await call('POST', '/api/auth/login', {
    body: { identifier: newAuthor.email, password: newAuthor.password, requestedRole: 'track_chair' }
  });
  assert.equal(wrongRoleLogin.status, 403);

  // Default seeded Track Chair login
  const chairLogin = await call('POST', '/api/auth/login', {
    body: { identifier: 'chair_ai', password: 'chair-pass-27', requestedRole: 'track_chair' }
  });
  assert.equal(chairLogin.status, 200);
  assert.equal(chairLogin.body.role, 'track_chair');

  // Default seeded Reviewer login
  const revLogin = await call('POST', '/api/auth/login', {
    body: { identifier: 'reviewer1', password: 'review-one-27', requestedRole: 'reviewer' }
  });
  assert.equal(revLogin.status, 200);
  assert.equal(revLogin.body.role, 'reviewer');

  // Admin login via env or seeded password
  const adminLogin = await call('POST', '/api/auth/login', {
    body: { identifier: 'admin', password: 'admin-password-test', requestedRole: 'admin' }
  });
  assert.equal(adminLogin.status, 200);
  assert.equal(adminLogin.body.role, 'admin');

  // Author cannot access Admin-only endpoints
  const adminEndpointCheck = await call('GET', '/api/staff/admin-stats', { cookie: authorLogin.cookie });
  assert.equal(adminEndpointCheck.status, 403);
});

test('3. Dynamic Track Management & Conference Metadata', async () => {
  const adminLogin = await call('POST', '/api/auth/login', {
    body: { identifier: 'admin', password: 'admin-password-test', requestedRole: 'admin' }
  });

  // Fetch dynamic tracks
  const tracksRes = await call('GET', '/api/staff/tracks', { cookie: adminLogin.cookie });
  assert.equal(tracksRes.status, 200);
  assert.ok(Array.isArray(tracksRes.body));
  assert.ok(tracksRes.body.length >= 10);

  // Create a new track
  const newTrack = {
    no: '11',
    title: 'Biomedical & Healthcare Engineering',
    chairName: 'Dr. Ayesha Malik',
    chairUsername: 'chair_ai',
    summary: 'Medical informatics and biomedical instrumentation.',
    topics: ['Medical imaging', 'Biosensors', 'Health informatics']
  };
  const createTrackRes = await call('POST', '/api/staff/tracks', { cookie: adminLogin.cookie, body: newTrack });
  assert.equal(createTrackRes.status, 201);
  assert.ok(createTrackRes.body.title.includes(newTrack.title));

  // Check /api/meta reflects new track dynamically
  const metaRes = await call('GET', '/api/meta');
  assert.ok(metaRes.body.themes.some(t => t.includes(newTrack.title)));
});

test('4. End-to-End Submission, Screening & Multi-Role Review Workflow', async () => {
  const adminLogin = await call('POST', '/api/auth/login', {
    body: { identifier: 'admin', password: 'admin-password-test', requestedRole: 'admin' }
  });
  const chairLogin = await call('POST', '/api/auth/login', {
    body: { identifier: 'chair_ai', password: 'chair-pass-27', requestedRole: 'track_chair' }
  });
  const authorLogin = await call('POST', '/api/auth/login', {
    body: { identifier: 'testauthor@university.edu.pk', password: 'password123', requestedRole: 'author' }
  });
  const revLogin = await call('POST', '/api/auth/login', {
    body: { identifier: 'reviewer1', password: 'review-one-27', requestedRole: 'reviewer' }
  });

  const words220 = Array.from({ length: 220 }, (_, i) => `word${i}`).join(' ');

  // Author submits an abstract
  const formPayload = new FormData();
  formPayload.append('title', 'AI-Driven Grid Optimization for Smart Megacities');
  formPayload.append('abstract', words220);
  formPayload.append('keywords', 'smart grid; artificial intelligence; reinforcement learning; energy storage; optimization');
  formPayload.append('theme', '1. Artificial Intelligence, Computing & Digital Technologies');
  formPayload.append('paperType', 'Original Research');
  formPayload.append('format', 'Oral');
  formPayload.append('mode', 'In person');
  formPayload.append('authors', 'Dr. Test Author, Department of Electrical Engineering, PTUT Lahore, Pakistan');
  formPayload.append('country', 'Pakistan');
  formPayload.append('region', 'local');
  formPayload.append('student', 'no');
  formPayload.append('contactName', 'Dr. Test Author');
  formPayload.append('contactEmail', 'testauthor@university.edu.pk');
  formPayload.append('originality', 'yes');
  formPayload.append('policies', 'yes');
  formPayload.append('abstractFile', new Blob([Buffer.from('504b0304140000000800', 'hex')]), 'abstract.docx');

  // Submit via POST /api/submissions
  const subRes = await fetch(`${base}/api/submissions`, {
    method: 'POST',
    headers: { cookie: authorLogin.cookie },
    body: formPayload
  });
  const subData = await subRes.json();
  assert.equal(subRes.status, 201);
  const subId = subData.id;
  assert.ok(subId);

  // Author checks my-submissions
  const mySubs = await call('GET', '/api/staff/my-submissions', { cookie: authorLogin.cookie });
  assert.equal(mySubs.status, 200);
  assert.ok(mySubs.body.some(s => s.id === subId));

  // Track Chair checks track submissions
  const trackSubs = await call('GET', '/api/staff/track-chair/submissions', { cookie: chairLogin.cookie });
  assert.equal(trackSubs.status, 200);
  assert.ok(trackSubs.body.some(s => s.id === subId));

  // Track Chair screens abstract: Approve
  const screenRes = await call('POST', `/api/staff/submissions/${subId}/screen-abstract`, {
    cookie: chairLogin.cookie,
    body: { action: 'approve', comments: 'Strong technical fit for Track 01. Please submit full paper.' }
  });
  assert.equal(screenRes.status, 200);

  // Track Chair assigns Reviewer with Type 1: Screening Only
  const assignRes = await call('POST', `/api/staff/submissions/${subId}/assign-reviewer`, {
    cookie: chairLogin.cookie,
    body: { reviewerUsername: 'reviewer1', workType: 'screening_only', deadline: '2027-02-14', instructions: 'Check methodology and scope.' }
  });
  assert.equal(assignRes.status, 200);

  // Reviewer checks assignments
  const revAssignments = await call('GET', '/api/staff/reviewer/assignments', { cookie: revLogin.cookie });
  assert.equal(revAssignments.status, 200);
  const myAsg = revAssignments.body.find(a => a.submissionId === subId);
  assert.ok(myAsg);
  assert.equal(myAsg.workType, 'screening_only');

  // Reviewer submits screening assessment
  const revScreenRes = await call('POST', `/api/staff/assignments/${myAsg.id}/screen`, {
    cookie: revLogin.cookie,
    body: { recommendation: 'proceed', comments: 'Scope is suitable and contribution is sound.' }
  });
  assert.equal(revScreenRes.status, 200);
  assert.ok(['screening_completed', 'screening_submitted'].includes(revScreenRes.body.status));

  // Track Chair submits recommendation to Admin
  const recRes = await call('POST', `/api/staff/submissions/${subId}/track-chair-recommendation`, {
    cookie: chairLogin.cookie,
    body: { recommendation: 'accept', notes: 'Recommended for acceptance by Track Chair.' }
  });
  assert.equal(recRes.status, 200);
  assert.equal(recRes.body.trackChairRecommendation.recommendation.toLowerCase(), 'accept');

  // Notifications verification
  const notifs = await call('GET', '/api/auth/notifications', { cookie: authorLogin.cookie });
  assert.equal(notifs.status, 200);
  assert.ok(Array.isArray(notifs.body));

  // Activity logs verification
  const logs = await call('GET', '/api/staff/activity-logs', { cookie: adminLogin.cookie });
  assert.equal(logs.status, 200);
  assert.ok(logs.body.some(l => l.targetId === subId));
});
