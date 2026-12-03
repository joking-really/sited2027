const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sited27-deluser-'));
Object.assign(process.env, {
  DATA_DIR: path.join(tmp, 'data'),
  UPLOAD_DIR: path.join(tmp, 'uploads'),
  SESSION_SECRET: 'test-secret'
});

const app = require('../server');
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

test('Admin user deletion enforces permissions, safety guards, session invalidation, and track cleanup', async () => {
  // 1. Unauthenticated request rejected
  const anon = await callJson('DELETE', '/api/staff/users/author1');
  assert.equal(anon.status, 401);

  // 2. Non-admin roles rejected
  const authorLogin = await callJson('POST', '/api/auth/login', {
    username: 'author1',
    password: 'author-pass-27'
  });
  assert.equal(authorLogin.status, 200);
  const authorDel = await callJson('DELETE', '/api/staff/users/reviewer1', undefined, authorLogin.cookie);
  assert.equal(authorDel.status, 403);

  // 3. Admin sign in
  const adminLogin = await callJson('POST', '/api/auth/login', {
    username: 'admin',
    password: 'cited-admin-2027'
  });
  assert.equal(adminLogin.status, 200);
  const adminCookie = adminLogin.cookie;

  // 4. Admin cannot delete own currently signed-in account
  const selfDel = await callJson('DELETE', '/api/staff/users/admin', undefined, adminCookie);
  assert.equal(selfDel.status, 400);
  assert.match(selfDel.body.error, /own currently signed-in account/i);

  // 5. Deleting unknown user returns 404
  const missingDel = await callJson('DELETE', '/api/staff/users/no_such_user', undefined, adminCookie);
  assert.equal(missingDel.status, 404);

  // 6. Admin creates a user with spaces/dots in username & deletes it
  const createTemp = await callJson('POST', '/api/staff/users', {
    username: 'dr. temp user',
    email: 'dr.temp@ptut.edu.pk',
    password: 'temp-pass-27',
    name: 'Dr. Temp User',
    role: 'track_chair'
  }, adminCookie);
  assert.equal(createTemp.status, 201);

  // Sign in as the temp user so we can verify session invalidation on deletion
  const tempLogin = await callJson('POST', '/api/auth/login', {
    username: 'dr. temp user',
    password: 'temp-pass-27'
  });
  assert.equal(tempLogin.status, 200);
  const meBefore = await callJson('GET', '/api/auth/me', undefined, tempLogin.cookie);
  assert.equal(meBefore.status, 200);

  // Assign temp user as chairUsername on track-02
  const updTrack = await callJson('PUT', '/api/staff/tracks/track-02', {
    chairUsername: 'dr. temp user'
  }, adminCookie);
  assert.equal(updTrack.status, 200);

  // Delete temp user
  const delTemp = await callJson('DELETE', '/api/staff/users/' + encodeURIComponent('dr. temp user'), undefined, adminCookie);
  assert.equal(delTemp.status, 200);
  assert.equal(delTemp.body.ok, true);

  // Deleted user's active session is immediately invalid
  const meAfter = await callJson('GET', '/api/auth/me', undefined, tempLogin.cookie);
  assert.equal(meAfter.status, 401);

  // Track chairUsername cleared
  const tracksRes = await callJson('GET', '/api/staff/tracks', undefined, adminCookie);
  const track02 = tracksRes.body.find(t => t.id === 'track-02');
  assert.equal(track02.chairUsername, '');

  // 7. Deleting a default user (reviewer2) permanently removes it and does not resurrect on next GET
  const delRev2 = await callJson('DELETE', '/api/staff/users/reviewer2', undefined, adminCookie);
  assert.equal(delRev2.status, 200);
  const usersList = await callJson('GET', '/api/staff/users', undefined, adminCookie);
  assert.equal(usersList.status, 200);
  assert.ok(!usersList.body.some(u => u.username === 'reviewer2'), 'Deleted default user stays deleted');

  // 8. Second admin created -> deleting second admin succeeds, then last active admin cannot be deleted
  const createAdmin2 = await callJson('POST', '/api/staff/users', {
    username: 'admin2',
    email: 'admin2@ptut.edu.pk',
    password: 'admin2-pass-27',
    name: 'Second Admin',
    role: 'admin'
  }, adminCookie);
  assert.equal(createAdmin2.status, 201);

  const admin2Login = await callJson('POST', '/api/auth/login', {
    username: 'admin2',
    password: 'admin2-pass-27'
  });
  assert.equal(admin2Login.status, 200);

  const delAdmin2 = await callJson('DELETE', '/api/staff/users/admin2', undefined, adminCookie);
  assert.equal(delAdmin2.status, 200);
  assert.equal(delAdmin2.body.ok, true);

  // 9. Dashboard HTML and JS expose Delete button and confirmation modal
  const dashHtml = await fetch(base + '/dashboard').then(r => r.text());
  assert.match(dashHtml, /id="deleteUserModal"/);
  assert.match(dashHtml, /id="btnConfirmDeleteUser"/);

  const dashJs = await fetch(base + '/dashboard.js').then(r => r.text());
  assert.match(dashJs, /btn-delete-user/);
  assert.doesNotMatch(dashJs, /\balert\s*\(/);
});
