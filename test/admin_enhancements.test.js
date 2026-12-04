const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sited27-admin-enh-'));
Object.assign(process.env, {
  DATA_DIR: path.join(tmp, 'data'),
  UPLOAD_DIR: path.join(tmp, 'uploads'),
  SESSION_SECRET: 'test-secret'
});

const app = require('../server');
const mailer = require('../lib/mailer');
const { setupTestServer } = require('./testEnv');
const testEnv = setupTestServer(app);

let base;
const createdCommitteeUploads = [];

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
  for (const relPath of createdCommitteeUploads) {
    const absPath = path.join(__dirname, '..', 'public', relPath.replace(/^\//, ''));
    if (fs.existsSync(absPath)) fs.unlinkSync(absPath);
  }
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

test('1. Admin User Management Edit button, UI modal, and API guards', async () => {
  const dashHtml = await fetch(base + '/dashboard').then(r => r.text());
  assert.match(dashHtml, /id="editUserModal"/);
  assert.match(dashHtml, /id="editUserForm"/);
  assert.match(dashHtml, /id="btnSaveEditUser"/);

  const dashJs = await fetch(base + '/dashboard.js').then(r => r.text());
  assert.match(dashJs, /btn-edit-user/);
  assert.doesNotMatch(dashJs, /\balert\s*\(/);

  // Non-admin rejected
  const authorLogin = await callJson('POST', '/api/auth/login', {
    username: 'author1',
    password: 'author-pass-27'
  });
  assert.equal(authorLogin.status, 200);
  const forbidden = await callJson('PUT', '/api/staff/users/reviewer1', { name: 'Hacked' }, authorLogin.cookie);
  assert.equal(forbidden.status, 403);

  // Admin login
  const adminLogin = await callJson('POST', '/api/auth/login', {
    username: 'admin',
    password: 'cited-admin-2027'
  });
  assert.equal(adminLogin.status, 200);
  const adminCookie = adminLogin.cookie;

  // Create a user, then edit all fields including track clearing & password update
  const created = await callJson('POST', '/api/staff/users', {
    username: 'edit_target',
    email: 'edit_target@ptut.edu.pk',
    password: 'initial-pass-27',
    name: 'Dr. Initial Name',
    role: 'author',
    affiliation: 'Old University'
  }, adminCookie);
  assert.equal(created.status, 201);

  const updated = await callJson('PUT', '/api/staff/users/edit_target', {
    name: 'Prof. Dr. Updated Name',
    role: 'track_chair',
    title: 'Prof. Dr.',
    email: 'updated_target@ptut.edu.pk',
    affiliation: 'PTUT Lahore',
    department: 'Computer Science',
    country: 'Pakistan',
    tracks: ['Artificial Intelligence, Computing & Digital Technologies'],
    active: true
  }, adminCookie);
  assert.equal(updated.status, 200);
  assert.equal(updated.body.name, 'Prof. Dr. Updated Name');
  assert.equal(updated.body.role, 'track_chair');
  assert.equal(updated.body.email, 'updated_target@ptut.edu.pk');
  assert.deepEqual(updated.body.tracks, ['Artificial Intelligence, Computing & Digital Technologies']);

  // Clear tracks and change password
  const cleared = await callJson('PUT', '/api/staff/users/edit_target', {
    role: 'reviewer',
    tracks: [],
    password: 'new-pass-2027'
  }, adminCookie);
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.track, '');
  assert.deepEqual(cleared.body.tracks, []);

  // New password works for login
  const loginNew = await callJson('POST', '/api/auth/login', {
    username: 'edit_target',
    password: 'new-pass-2027'
  });
  assert.equal(loginNew.status, 200);

  // Self-deactivation / self-demotion guard
  const selfDemote = await callJson('PUT', '/api/staff/users/admin', { role: 'author' }, adminCookie);
  assert.equal(selfDemote.status, 400);
  const selfDeactivate = await callJson('PUT', '/api/staff/users/admin', { active: false }, adminCookie);
  assert.equal(selfDeactivate.status, 400);
});

test('2. Admin Organizing Committee CRUD, photo upload, visibility, and dynamic rendering', async () => {
  const dashHtml = await fetch(base + '/dashboard').then(r => r.text());
  assert.match(dashHtml, /data-admin-tab="committee"/);
  assert.match(dashHtml, /id="adminView_committee"/);
  assert.match(dashHtml, /id="committeeModal"/);
  assert.match(dashHtml, /id="deleteCommitteeModal"/);

  // Unauthenticated & non-admin blocked
  const anon = await callJson('GET', '/api/staff/committee');
  assert.equal(anon.status, 401);

  const authorLogin = await callJson('POST', '/api/auth/login', {
    username: 'author1',
    password: 'author-pass-27'
  });
  const authorCommittee = await callJson('POST', '/api/staff/committee', { name: 'Unauthorized' }, authorLogin.cookie);
  assert.equal(authorCommittee.status, 403);

  const adminLogin = await callJson('POST', '/api/auth/login', {
    username: 'admin',
    password: 'cited-admin-2027'
  });
  const adminCookie = adminLogin.cookie;

  // Initial list has 12 default members and renders on /committee
  const initialList = await callJson('GET', '/api/staff/committee', undefined, adminCookie);
  assert.equal(initialList.status, 200);
  assert.equal(initialList.body.length, 12);

  // Add new committee member
  const added = await callJson('POST', '/api/staff/committee', {
    order: 12,
    name: 'Dr. Ayesha Siddiqa',
    badge: 'Publication Chair',
    badgeStyle: 'chair',
    role: 'Associate Professor, Electrical Engineering',
    department: 'PTUT Lahore',
    trackTitle: 'Power Electronics & Smart Grids',
    email: 'ayesha.siddiqa@ptut.edu.pk',
    active: true
  }, adminCookie);
  assert.equal(added.status, 201);
  assert.ok(added.body.id);
  const memberId = added.body.id;

  // Upload photo for new member
  const form = new FormData();
  form.append('picture', new Blob([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], { type: 'image/png' }), 'test-avatar.png');
  const picRes = await fetch(`${base}/api/staff/committee/${encodeURIComponent(memberId)}/picture`, {
    method: 'POST',
    headers: { cookie: adminCookie },
    body: form
  });
  assert.equal(picRes.status, 200);
  const picBody = await picRes.json();
  assert.match(picBody.photo, /^\/images\/committee\//);
  createdCommitteeUploads.push(picBody.photo);

  // Verify live rendering on /committee and /
  const committeeHtml = await fetch(base + '/committee').then(r => r.text());
  assert.match(committeeHtml, /Dr\. Ayesha Siddiqa/);
  assert.match(committeeHtml, /Publication Chair/);
  assert.match(committeeHtml, /Power Electronics &amp; Smart Grids/);
  assert.match(committeeHtml, /class="committee-card__badge-wrap"/);

  const cssText = await fetch(base + '/style.css').then(r => r.text());
  assert.match(cssText, /\.committee-card__badge-wrap\s*\{[\s\S]*min-height:\s*2\.9rem/);

  const homeHtml = await fetch(base + '/').then(r => r.text());
  assert.match(homeHtml, /Dr\. Ayesha Siddiqa/);

  // Update member and hide it
  const edited = await callJson('PUT', `/api/staff/committee/${encodeURIComponent(memberId)}`, {
    name: 'Prof. Dr. Ayesha Siddiqa',
    badge: 'General Secretary',
    active: false
  }, adminCookie);
  assert.equal(edited.status, 200);
  assert.equal(edited.body.name, 'Prof. Dr. Ayesha Siddiqa');
  assert.equal(edited.body.active, false);

  const hiddenCommitteeHtml = await fetch(base + '/committee').then(r => r.text());
  assert.doesNotMatch(hiddenCommitteeHtml, /Prof\. Dr\. Ayesha Siddiqa/);

  // Show member again, then delete
  const shown = await callJson('PUT', `/api/staff/committee/${encodeURIComponent(memberId)}`, { active: true }, adminCookie);
  assert.equal(shown.status, 200);
  const shownHtml = await fetch(base + '/committee').then(r => r.text());
  assert.match(shownHtml, /Prof\. Dr\. Ayesha Siddiqa/);

  const deleted = await callJson('DELETE', `/api/staff/committee/${encodeURIComponent(memberId)}`, undefined, adminCookie);
  assert.equal(deleted.status, 200);
  assert.equal(deleted.body.ok, true);

  const afterDeleteHtml = await fetch(base + '/committee').then(r => r.text());
  assert.doesNotMatch(afterDeleteHtml, /Prof\. Dr\. Ayesha Siddiqa/);
});

test('3. Contact Us query flows to Admin and Admin can handle, reply, update, and delete issues', async () => {
  const dashHtml = await fetch(base + '/dashboard').then(r => r.text());
  assert.match(dashHtml, /id="queryDetailModal"/);
  assert.match(dashHtml, /id="queryReplyForm"/);
  assert.match(dashHtml, /id="queryUpdateForm"/);
  assert.match(dashHtml, /id="openQueriesBadge"/);

  // Submit query from public Contact Us endpoint (matching existing author1 email so portal notification is also tested)
  mailer.clearCapturedEmails();
  const submitRes = await callJson('POST', '/api/contact/query', {
    name: 'Dr. Bilal Ahmed',
    email: 'author@ptut.edu.pk',
    submissionId: 'SITED27-0001',
    category: 'Lost Submission ID / Correction in Submitted Paper',
    message: 'Please correct the spelling of my co-author affiliation on abstract SITED27-0001.'
  });
  assert.equal(submitRes.status, 201);
  assert.equal(submitRes.body.ok, true);
  const queryId = submitRes.body.id;

  // Non-admin blocked from handling queries
  const authorLogin = await callJson('POST', '/api/auth/login', {
    username: 'author1',
    password: 'author-pass-27'
  });
  const unauthUpdate = await callJson('PUT', `/api/contact/queries/${queryId}`, { status: 'resolved' }, authorLogin.cookie);
  assert.equal(unauthUpdate.status, 403);
  const unauthReply = await callJson('POST', `/api/contact/queries/${queryId}/reply`, { replyMessage: 'Unauthorized reply' }, authorLogin.cookie);
  assert.equal(unauthReply.status, 403);

  // Admin signs in and verifies query & notification arrived
  const adminLogin = await callJson('POST', '/api/auth/login', {
    username: 'admin',
    password: 'cited-admin-2027'
  });
  const adminCookie = adminLogin.cookie;

  const adminNotifs = await callJson('GET', '/api/auth/notifications', undefined, adminCookie);
  assert.equal(adminNotifs.status, 200);
  assert.ok(adminNotifs.body.some(n => n.link === '/dashboard?tab=queries' && n.title.includes(queryId)));

  const listRes = await callJson('GET', '/api/contact/queries', undefined, adminCookie);
  assert.equal(listRes.status, 200);
  const found = listRes.body.find(q => q.id === queryId);
  assert.ok(found);
  assert.equal(found.status, 'open');
  assert.equal(found.priority, 'normal');

  // Admin updates priority & internal notes
  const updateRes = await callJson('PUT', `/api/contact/queries/${queryId}`, {
    status: 'in_progress',
    priority: 'high',
    adminNotes: 'Verified co-author affiliation change request in store.'
  }, adminCookie);
  assert.equal(updateRes.status, 200);
  assert.equal(updateRes.body.query.status, 'in_progress');
  assert.equal(updateRes.body.query.priority, 'high');
  assert.match(updateRes.body.query.adminNotes, /Verified co-author affiliation/);

  // Admin replies to sender and marks resolved
  mailer.clearCapturedEmails();
  const replyRes = await callJson('POST', `/api/contact/queries/${queryId}/reply`, {
    replyMessage: 'Dear Dr. Bilal, we have updated your co-author affiliation on SITED27-0001.',
    status: 'resolved'
  }, adminCookie);
  assert.equal(replyRes.status, 200);
  assert.equal(replyRes.body.ok, true);
  assert.equal(replyRes.body.emailSent, true);
  assert.equal(replyRes.body.query.status, 'resolved');
  assert.equal(replyRes.body.query.replies.length, 1);
  assert.ok(replyRes.body.query.resolvedAt);

  // Verify reply email was sent to sender
  const emails = mailer.getCapturedEmails();
  assert.ok(emails.some(m => m.to.includes('author@ptut.edu.pk') && m.subject.includes(queryId)));

  // Verify author received in-portal notification too
  const authorNotifs = await callJson('GET', '/api/auth/notifications', undefined, authorLogin.cookie);
  assert.equal(authorNotifs.status, 200);
  assert.ok(authorNotifs.body.some(n => n.title.includes(queryId)));

  // Admin deletes query
  const delRes = await callJson('DELETE', `/api/contact/queries/${queryId}`, undefined, adminCookie);
  assert.equal(delRes.status, 200);
  assert.equal(delRes.body.ok, true);

  const afterDel = await callJson('GET', `/api/contact/queries/${queryId}`, undefined, adminCookie);
  assert.equal(afterDel.status, 404);
});
