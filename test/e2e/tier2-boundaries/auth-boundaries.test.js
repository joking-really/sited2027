const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const { setupIsolatedDataEnv } = require('../helpers/dataIsolation');
const env = setupIsolatedDataEnv();

const app = require('../../../server');
const { createTestServer } = require('../helpers/testServer');
const { ApiClient } = require('../helpers/apiClient');
const { assertStatus, assertSuccess, assertForbidden } = require('../helpers/assertions');

describe('Tier 2: Auth Boundary & Session Edge Cases', () => {
  let serverEnv;
  let base;
  let anonClient;
  let adminClient;

  before(async () => {
    serverEnv = createTestServer(app);
    const started = await serverEnv.start();
    base = started.base;
    anonClient = ApiClient.asAnonymous(base, serverEnv.fetch);
    adminClient = await ApiClient.asAdmin(base, serverEnv.fetch);
  });

  after(async () => {
    await serverEnv.close();
    env.cleanup();
  });

  it('1. Rejects login with correct username but incorrect password (HTTP 401)', async () => {
    const res = await anonClient.post('/api/auth/login', {
      username: 'admin',
      password: 'WrongPassword2027!'
    });
    assertStatus(res, 401);
    assert.ok(String(res.body?.error || '').toLowerCase().includes('invalid credentials'));
  });

  it('2. Rejects login with empty credentials (HTTP 400)', async () => {
    const res1 = await anonClient.post('/api/auth/login', { username: '', password: '' });
    assertStatus(res1, 400);

    const res2 = await anonClient.post('/api/auth/login', { username: 'admin', password: '' });
    assertStatus(res2, 400);

    const res3 = await anonClient.post('/api/auth/login', { username: '', password: 'cited-admin-2027' });
    assertStatus(res3, 400);
  });

  it('3. Rejects login with whitespace-only username or password (HTTP 400)', async () => {
    const res = await anonClient.post('/api/auth/login', {
      username: '   ',
      password: '   '
    });
    assertStatus(res, 400);
  });

  it('4. Rejects login for non-existent user account (HTTP 401)', async () => {
    const res = await anonClient.post('/api/auth/login', {
      username: `ghost_user_${Date.now()}`,
      password: 'anyPassword123'
    });
    assertStatus(res, 401);
  });

  it('5. Case-variant login: allows sign in with uppercase username (ADMIN)', async () => {
    const client = ApiClient.asAnonymous(base, serverEnv.fetch);
    const res = await client.post('/api/auth/login', {
      username: 'ADMIN',
      password: 'cited-admin-2027'
    });
    assertStatus(res, 200);
    assert.equal(res.body?.username, 'admin');
    assert.equal(res.body?.role, 'admin');
  });

  it('6. Case-variant login: allows sign in with mixed-case email (Admin@Ptut.Edu.Pk)', async () => {
    const client = ApiClient.asAnonymous(base, serverEnv.fetch);
    const res = await client.post('/api/auth/login', {
      username: 'Admin@Ptut.Edu.Pk',
      password: 'cited-admin-2027'
    });
    assertStatus(res, 200);
    assert.equal(res.body?.role, 'admin');
  });

  it('7. Case-variant login: allows author sign in with uppercase username (AUTHOR1)', async () => {
    const client = ApiClient.asAnonymous(base, serverEnv.fetch);
    const res = await client.post('/api/auth/login', {
      username: 'AUTHOR1',
      password: 'author-pass-27'
    });
    assertStatus(res, 200);
    assert.equal(res.body?.username, 'author1');
  });

  it('8. Rejects request with malformed session cookie', async () => {
    const client = new ApiClient(base, {
      fetchFn: serverEnv.fetch,
      cookie: 'cited_staff=random-malformed-junk-string'
    });
    const res = await client.get('/api/staff/submissions');
    assertForbidden(res);
  });

  it('9. Rejects request with expired session cookie payload', async () => {
    // Generate an expired payload: exp in the past
    const secret = process.env.SESSION_SECRET || 'e2e-testing-secret-2027';
    const expiredPayload = {
      username: 'admin',
      role: 'admin',
      exp: Date.now() - 3600000 // 1 hour ago
    };
    const b64 = Buffer.from(JSON.stringify(expiredPayload)).toString('base64url');
    const hmac = crypto.createHmac('sha256', secret).update(b64).digest('base64url');
    const expiredCookie = `cited_staff=${b64}.${hmac}`;

    const client = new ApiClient(base, {
      fetchFn: serverEnv.fetch,
      cookie: expiredCookie
    });
    const res = await client.get('/api/staff/submissions');
    assertForbidden(res);
  });

  it('10. Session invalidation upon logout', async () => {
    const client = ApiClient.asAnonymous(base, serverEnv.fetch);
    const loginRes = await client.post('/api/auth/login', {
      username: 'author1',
      password: 'author-pass-27'
    });
    assertStatus(loginRes, 200);
    assert.ok(client.cookie);

    // Call logout
    const logoutRes = await client.post('/api/auth/logout');
    assertStatus(logoutRes, 200);

    // Attempt protected call with cleared session
    const meRes = await client.get('/api/auth/me');
    assertStatus(meRes, 401);
  });
});
