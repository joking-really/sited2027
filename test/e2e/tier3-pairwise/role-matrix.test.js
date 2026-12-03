const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const { setupIsolatedDataEnv } = require('../helpers/dataIsolation');
const env = setupIsolatedDataEnv();

const app = require('../../../server');
const { createTestServer } = require('../helpers/testServer');
const { ApiClient } = require('../helpers/apiClient');
const {
  generateAbstract,
  generateTitle,
  samplePdfBuffer,
  sampleSubmissionFields
} = require('../helpers/fixtures');
const { assertStatus, assertForbidden } = require('../helpers/assertions');

describe('Tier 3: Cross-Role Endpoint Access Matrix', () => {
  let serverEnv;
  let base;
  let clients = {};
  let testSubmissionId;

  before(async () => {
    serverEnv = createTestServer(app);
    const started = await serverEnv.start();
    base = started.base;

    clients.anonymous = ApiClient.asAnonymous(base, serverEnv.fetch);
    clients.author = await ApiClient.asAuthor(base, 'author1', serverEnv.fetch);
    clients.reviewer = await ApiClient.asReviewer(base, 'reviewer1', serverEnv.fetch);
    clients.track_chair = await ApiClient.asTrackChair(base, 'chair_ai', serverEnv.fetch);
    clients.admin = await ApiClient.asAdmin(base, serverEnv.fetch);

    // Create a shared submission for decision tests
    const sub = await clients.author.postMultipart(
      '/api/submissions',
      {
        ...sampleSubmissionFields,
        title: 'Matrix Test Paper ' + generateTitle(5),
        abstract: generateAbstract(220),
        contactEmail: 'matrix_author@ptut.edu.pk'
      },
      { abstractFile: [samplePdfBuffer, 'paper.pdf'] }
    );
    assertStatus(sub, 201);
    testSubmissionId = sub.body.id;
  });

  after(async () => {
    await serverEnv.close();
    env.cleanup();
  });

  describe('1. Endpoint: GET /api/staff/users (Admin Management)', () => {
    it('Admin can access users list (200 OK)', async () => {
      const res = await clients.admin.get('/api/staff/users');
      assertStatus(res, 200);
      assert.ok(Array.isArray(res.body));
    });

    it('Track Chair is forbidden (403 Forbidden)', async () => {
      const res = await clients.track_chair.get('/api/staff/users');
      assertStatus(res, 403);
    });

    it('Reviewer is forbidden (403 Forbidden)', async () => {
      const res = await clients.reviewer.get('/api/staff/users');
      assertStatus(res, 403);
    });

    it('Author is forbidden (403 Forbidden)', async () => {
      const res = await clients.author.get('/api/staff/users');
      assertStatus(res, 403);
    });

    it('Anonymous receives 401/403', async () => {
      const res = await clients.anonymous.get('/api/staff/users');
      assertForbidden(res);
    });
  });

  describe('2. Endpoint: GET /api/staff/activity-logs (Audit Trail)', () => {
    it('Admin can access activity logs (200 OK)', async () => {
      const res = await clients.admin.get('/api/staff/activity-logs');
      assertStatus(res, 200);
      assert.ok(Array.isArray(res.body));
    });

    it('Track Chair is forbidden (403 Forbidden)', async () => {
      const res = await clients.track_chair.get('/api/staff/activity-logs');
      assertStatus(res, 403);
    });

    it('Reviewer is forbidden (403 Forbidden)', async () => {
      const res = await clients.reviewer.get('/api/staff/activity-logs');
      assertStatus(res, 403);
    });

    it('Author is forbidden (403 Forbidden)', async () => {
      const res = await clients.author.get('/api/staff/activity-logs');
      assertStatus(res, 403);
    });

    it('Anonymous receives 401/403', async () => {
      const res = await clients.anonymous.get('/api/staff/activity-logs');
      assertForbidden(res);
    });
  });

  describe('3. Endpoint: GET /api/staff/reviewers (Reviewer Dropdown Pool)', () => {
    it('Admin can access reviewer pool (200 OK)', async () => {
      const res = await clients.admin.get('/api/staff/reviewers');
      assertStatus(res, 200);
      assert.ok(Array.isArray(res.body));
    });

    it('Track Chair can access reviewer pool (200 OK)', async () => {
      const res = await clients.track_chair.get('/api/staff/reviewers');
      assertStatus(res, 200);
      assert.ok(Array.isArray(res.body));
    });

    it('Reviewer is forbidden (403 Forbidden)', async () => {
      const res = await clients.reviewer.get('/api/staff/reviewers');
      assertStatus(res, 403);
    });

    it('Author is forbidden (403 Forbidden)', async () => {
      const res = await clients.author.get('/api/staff/reviewers');
      assertStatus(res, 403);
    });

    it('Anonymous receives 401/403', async () => {
      const res = await clients.anonymous.get('/api/staff/reviewers');
      assertForbidden(res);
    });
  });

  describe('4. Endpoint: POST /api/staff/submissions/:id/decision (Editorial Gate)', () => {
    it('Track Chair is forbidden from publishing decision (403 Forbidden)', async () => {
      const res = await clients.track_chair.post(`/api/staff/submissions/${testSubmissionId}/decision`, {
        decision: 'accept'
      });
      assertStatus(res, 403);
    });

    it('Reviewer is forbidden from publishing decision (403 Forbidden)', async () => {
      const res = await clients.reviewer.post(`/api/staff/submissions/${testSubmissionId}/decision`, {
        decision: 'accept'
      });
      assertStatus(res, 403);
    });

    it('Author is forbidden from publishing decision (403 Forbidden)', async () => {
      const res = await clients.author.post(`/api/staff/submissions/${testSubmissionId}/decision`, {
        decision: 'accept'
      });
      assertStatus(res, 403);
    });

    it('Anonymous receives 401/403', async () => {
      const res = await clients.anonymous.post(`/api/staff/submissions/${testSubmissionId}/decision`, {
        decision: 'accept'
      });
      assertForbidden(res);
    });
  });

  describe('5. Endpoint: POST /api/submissions (Submission Creation by All Roles)', () => {
    const roles = ['anonymous', 'author', 'reviewer', 'track_chair', 'admin'];

    for (const role of roles) {
      it(`Role "${role}" can submit abstract paper (201 Created)`, async () => {
        const client = clients[role];
        const res = await client.postMultipart(
          '/api/submissions',
          {
            ...sampleSubmissionFields,
            title: `Submission by ${role} ` + generateTitle(4),
            abstract: generateAbstract(210),
            contactEmail: `submit_${role}_${Date.now()}@ptut.edu.pk`
          },
          { abstractFile: [samplePdfBuffer, 'paper.pdf'] }
        );
        assertStatus(res, 201);
        assert.ok(res.body?.id);
      });
    }
  });
});
