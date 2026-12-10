const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const { setupIsolatedDataEnv } = require('../helpers/dataIsolation');
const env = setupIsolatedDataEnv();

const app = require('../../../server');
const { createTestServer } = require('../helpers/testServer');
const { ApiClient } = require('../helpers/apiClient');
const { assertStatus, assertSuccess, assertForbidden } = require('../helpers/assertions');

describe('Tier 1: Auth & Role Security', () => {
  let serverEnv;
  let base;
  let anonClient;
  let adminClient;
  let chairClient;
  let reviewerClient;
  let authorClient;

  before(async () => {
    serverEnv = createTestServer(app);
    const started = await serverEnv.start();
    base = started.base;
    anonClient = ApiClient.asAnonymous(base, serverEnv.fetch);
    adminClient = await ApiClient.asAdmin(base, serverEnv.fetch);
    chairClient = await ApiClient.asTrackChair(base, 'chair_ai', serverEnv.fetch);
    reviewerClient = await ApiClient.asReviewer(base, 'reviewer1', serverEnv.fetch);
    authorClient = await ApiClient.asAuthor(base, 'author1', serverEnv.fetch);
  });

  after(async () => {
    await serverEnv.close();
    env.cleanup();
  });

  describe('1. Case-Insensitive Username & Email Uniqueness', () => {
    it('rejects registration with existing username in exact lowercase', async () => {
      const payload = {
        name: 'Duplicate Bilal',
        username: 'author1',
        email: 'bilal.new@ptut.edu.pk',
        password: 'password123',
        confirmPassword: 'password123',
        affiliation: 'PTUT',
        role: 'author'
      };
      const res = await anonClient.post('/api/auth/register', payload);
      // Contract: R2 mandates 400 when username already exists.
      assertStatus(res, 400);
      assert.ok(
        String(res.body?.error || '').toLowerCase().includes('already exists') ||
        (res.body?.problems || []).some(p => String(p).toLowerCase().includes('already exists'))
      );
    });

    it('rejects registration with existing username in UPPERCASE (AUTHOR1)', async () => {
      const payload = {
        name: 'Uppercase Author',
        username: 'AUTHOR1',
        email: 'uppercase.author@ptut.edu.pk',
        password: 'password123',
        confirmPassword: 'password123',
        affiliation: 'PTUT',
        role: 'author'
      };
      const res = await anonClient.post('/api/auth/register', payload);
      assertStatus(res, 400);
    });

    it('rejects registration with existing username in MixedCase (Author1)', async () => {
      const payload = {
        name: 'MixedCase Author',
        username: 'Author1',
        email: 'mixed.author@ptut.edu.pk',
        password: 'password123',
        confirmPassword: 'password123',
        affiliation: 'PTUT',
        role: 'author'
      };
      const res = await anonClient.post('/api/auth/register', payload);
      assertStatus(res, 400);
    });

    it('rejects registration with existing admin username in uppercase (ADMIN)', async () => {
      const payload = {
        name: 'Fake Admin',
        username: 'ADMIN',
        email: 'fake.admin@ptut.edu.pk',
        password: 'password123',
        confirmPassword: 'password123',
        affiliation: 'PTUT',
        role: 'author'
      };
      const res = await anonClient.post('/api/auth/register', payload);
      assertStatus(res, 400);
    });

    it('rejects registration with existing email in mixed-case (Author@Ptut.Edu.Pk)', async () => {
      const payload = {
        name: 'Duplicate Email User',
        username: `unique_user_${Date.now()}`,
        email: 'Author@Ptut.Edu.Pk',
        password: 'password123',
        confirmPassword: 'password123',
        affiliation: 'PTUT',
        role: 'author'
      };
      const res = await anonClient.post('/api/auth/register', payload);
      assertStatus(res, 400);
      assert.ok(String(res.body?.error || '').toLowerCase().includes('already exists') ||
                String(res.body?.message || '').toLowerCase().includes('already exists'));
    });

    it('allows registering a genuinely unique username and email, then rejects duplicate in alternate casing', async () => {
      const rand = crypto.randomBytes(4).toString('hex');
      const lowerUser = `brandnew_${rand}`;
      const lowerEmail = `brandnew_${rand}@ptut.edu.pk`;

      const firstRes = await anonClient.post('/api/auth/register', {
        name: 'Brand New Author',
        username: lowerUser,
        email: lowerEmail,
        password: 'password123',
        confirmPassword: 'password123',
        affiliation: 'PTUT Lahore',
        role: 'author'
      });
      assertStatus(firstRes, 201);

      // Attempt duplicate with uppercase email (email uniqueness throws 400)
      const dupEmailRes = await anonClient.post('/api/auth/register', {
        name: 'Brand New Duplicate Email',
        username: `otheruser_${rand}`,
        email: lowerEmail.toUpperCase(),
        password: 'password123',
        confirmPassword: 'password123',
        affiliation: 'PTUT Lahore',
        role: 'author'
      });
      assertStatus(dupEmailRes, 400);
    });

    it('rejects duplicate username in alternate casing during registration', async () => {
      const rand = crypto.randomBytes(4).toString('hex');
      const lowerUser = `brandnew_${rand}`;
      const lowerEmail = `brandnew_${rand}@ptut.edu.pk`;

      await anonClient.post('/api/auth/register', {
        name: 'Brand New Author',
        username: lowerUser,
        email: lowerEmail,
        password: 'password123',
        confirmPassword: 'password123',
        affiliation: 'PTUT Lahore',
        role: 'author'
      });

      const dupUserRes = await anonClient.post('/api/auth/register', {
        name: 'Brand New Duplicate',
        username: lowerUser.toUpperCase(),
        email: `other_${rand}@ptut.edu.pk`,
        password: 'password123',
        confirmPassword: 'password123',
        affiliation: 'PTUT Lahore',
        role: 'author'
      });
      assertStatus(dupUserRes, 400);
    });

    it('handles two simultaneous registration requests using the same username safely', async () => {
      const rand = crypto.randomBytes(4).toString('hex');
      const sharedUsername = `race_user_${rand}`;

      const [res1, res2] = await Promise.all([
        anonClient.post('/api/auth/register', {
          name: 'Concurrent User One',
          username: sharedUsername,
          email: `race1_${rand}@ptut.edu.pk`,
          password: 'password123',
          confirmPassword: 'password123',
          affiliation: 'PTUT Lahore',
          role: 'author'
        }),
        anonClient.post('/api/auth/register', {
          name: 'Concurrent User Two',
          username: sharedUsername.toUpperCase(),
          email: `race2_${rand}@ptut.edu.pk`,
          password: 'password123',
          confirmPassword: 'password123',
          affiliation: 'PTUT Lahore',
          role: 'author'
        })
      ]);

      const statuses = [res1.status, res2.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [201, 400], `Expected exactly one 201 and one 400, got ${statuses.join(', ')}`);
    });
  });

  describe('2. Public Registration Lockdown', () => {
    it('strictly forbids public self-registration with role "admin"', async () => {
      const payload = {
        name: 'Hacker Admin',
        username: `hackadmin_${Date.now()}`,
        email: `hackadmin_${Date.now()}@test.org`,
        password: 'password123',
        confirmPassword: 'password123',
        affiliation: 'Darknet',
        role: 'admin'
      };
      const res = await anonClient.post('/api/auth/register', payload);
      assertStatus(res, 403);
    });

    it('strictly forbids public self-registration with role "ADMIN" in uppercase', async () => {
      const payload = {
        name: 'Hacker Admin Upper',
        username: `hackadminup_${Date.now()}`,
        email: `hackadminup_${Date.now()}@test.org`,
        password: 'password123',
        confirmPassword: 'password123',
        affiliation: 'Darknet',
        role: 'ADMIN'
      };
      const res = await anonClient.post('/api/auth/register', payload);
      assertStatus(res, 403);
    });

    it('locks down public self-registration with role "track_chair"', async () => {
      const payload = {
        name: 'Unauthorized Chair',
        username: `unauthchair_${Date.now()}`,
        email: `unauthchair_${Date.now()}@test.org`,
        password: 'password123',
        confirmPassword: 'password123',
        affiliation: 'External Org',
        role: 'track_chair'
      };
      const res = await anonClient.post('/api/auth/register', payload);
      assertStatus(res, 403);
    });

    it('locks down public self-registration with role "reviewer"', async () => {
      const payload = {
        name: 'Unauthorized Reviewer',
        username: `unauthrev_${Date.now()}`,
        email: `unauthrev_${Date.now()}@test.org`,
        password: 'password123',
        confirmPassword: 'password123',
        affiliation: 'External Org',
        role: 'reviewer'
      };
      const res = await anonClient.post('/api/auth/register', payload);
      assertStatus(res, 403);
    });

    it('allows public self-registration for legitimate author via /api/auth/register-author', async () => {
      const rand = crypto.randomBytes(3).toString('hex');
      const payload = {
        name: 'Dr. Legitimate Author',
        email: `legit_author_${rand}@ptut.edu.pk`,
        password: 'password123',
        confirmPassword: 'password123',
        affiliation: 'PTUT Civil Dept',
        country: 'Pakistan'
      };
      const res = await anonClient.post('/api/auth/register-author', payload);
      assertStatus(res, 201);
      assert.equal(res.body?.user?.role, 'author');
    });

    it('allows public self-registration for role "author" via /api/auth/register', async () => {
      const rand = crypto.randomBytes(3).toString('hex');
      const payload = {
        name: 'Legit Portal Author',
        username: `portal_auth_${rand}`,
        email: `portal_auth_${rand}@ptut.edu.pk`,
        password: 'password123',
        confirmPassword: 'password123',
        affiliation: 'PTUT Software Eng',
        country: 'Pakistan',
        role: 'author'
      };
      const res = await anonClient.post('/api/auth/register', payload);
      assertStatus(res, 201);
      assert.equal(res.body?.user?.role, 'author');
    });
  });

  describe('3. Admin Role & Backend Authorization Verification', () => {
    it('allows Admin to access /api/staff/users', async () => {
      const res = await adminClient.get('/api/staff/users');
      assertStatus(res, 200);
      assert.ok(Array.isArray(res.body));
      assert.ok(res.body.length > 0);
    });

    it('forbids Track Chair from accessing /api/staff/users', async () => {
      const res = await chairClient.get('/api/staff/users');
      assertStatus(res, 403);
    });

    it('forbids Reviewer from accessing /api/staff/users', async () => {
      const res = await reviewerClient.get('/api/staff/users');
      assertStatus(res, 403);
    });

    it('forbids Author from accessing /api/staff/users', async () => {
      const res = await authorClient.get('/api/staff/users');
      assertStatus(res, 403);
    });

    it('requires authentication for /api/staff/users (anonymous gets 401)', async () => {
      const res = await anonClient.get('/api/staff/users');
      assertStatus(res, 401);
    });

    it('allows Admin to view audit activity logs via /api/staff/activity-logs', async () => {
      const res = await adminClient.get('/api/staff/activity-logs');
      assertStatus(res, 200);
      assert.ok(Array.isArray(res.body));
    });

    it('forbids non-admin (Reviewer) from viewing activity logs', async () => {
      const res = await reviewerClient.get('/api/staff/activity-logs');
      assertStatus(res, 403);
    });
  });
});
