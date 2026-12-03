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
  sampleDocxBuffer,
  sampleSubmissionFields,
  createUniqueAuthor
} = require('../helpers/fixtures');
const { assertStatus, assertSuccess, assertForbidden } = require('../helpers/assertions');

describe('Tier 4: Scenario 5 - Security & Malicious Actor Containment', () => {
  let serverEnv;
  let base;
  let anonClient;
  let adminClient;
  let chairClient;
  let reviewerClient;
  let authorClient;

  let authorUser;
  let submissionId;
  let feeProofStoredName;

  before(async () => {
    serverEnv = createTestServer(app);
    const started = await serverEnv.start();
    base = started.base;

    anonClient = ApiClient.asAnonymous(base, serverEnv.fetch);
    adminClient = await ApiClient.asAdmin(base, serverEnv.fetch);
    chairClient = await ApiClient.asTrackChair(base, 'chair_ai', serverEnv.fetch);
    reviewerClient = await ApiClient.asReviewer(base, 'reviewer1', serverEnv.fetch);

    authorUser = createUniqueAuthor(505);
    await anonClient.post('/api/auth/register-author', {
      name: authorUser.name,
      email: authorUser.email,
      password: authorUser.password,
      confirmPassword: authorUser.password,
      affiliation: authorUser.affiliation,
      country: authorUser.country
    });

    authorClient = ApiClient.asAnonymous(base, serverEnv.fetch);
    await authorClient.post('/api/auth/login', {
      username: authorUser.email,
      password: authorUser.password
    });

    // Create a submission to test fee-proof interception
    const sub = await authorClient.postMultipart(
      '/api/submissions',
      {
        ...sampleSubmissionFields,
        title: 'Security Interception Paper ' + generateTitle(4),
        abstract: generateAbstract(220),
        theme: '1. Artificial Intelligence, Computing & Digital Technologies',
        contactEmail: authorUser.email,
        presenterEmail: authorUser.email
      },
      { abstractFile: [samplePdfBuffer, 'paper.pdf'] }
    );
    assertStatus(sub, 201);
    submissionId = sub.body.id;

    // Fast-forward to accepted & upload fee proof
    await chairClient.post(`/api/staff/submissions/${submissionId}/screen-abstract`, { action: 'approve' });
    await authorClient.postMultipart(`/api/track/${submissionId}/paper`, {}, { paperPdf: [samplePdfBuffer, 'paper.pdf'] });
    await chairClient.post(`/api/staff/submissions/${submissionId}/reviewers`, { reviewers: ['reviewer1'] });
    await reviewerClient.post(`/api/staff/submissions/${submissionId}/reviews`, {
      recommendation: 'Accept',
      scores: { originality: 9, quality: 9, clarity: 9, relevance: 9, significance: 9 },
      comments: 'OK.'
    });
    await chairClient.post(`/api/staff/submissions/${submissionId}/reviews/reviewer1/remarks`, { approved: true });
    await adminClient.post(`/api/staff/submissions/${submissionId}/decision`, { decision: 'accept' });

    await authorClient.postMultipart(
      `/api/track/${submissionId}/camera-ready`,
      {},
      {
        finalPdf: [samplePdfBuffer, 'final.pdf'],
        finalDocx: [sampleDocxBuffer, 'final.docx'],
        response: [samplePdfBuffer, 'resp.pdf'],
        copyright: [samplePdfBuffer, 'copy.pdf'],
        feeProof: [samplePdfBuffer, 'fee.pdf']
      }
    );

    const subData = await adminClient.get(`/api/staff/submissions/${submissionId}`);
    const feeFile = (subData.body.files || []).find(f => f.kind === 'fee-proof');
    feeProofStoredName = feeFile ? feeFile.storedName : 'dummy_fee.pdf';
  });

  after(async () => {
    await serverEnv.close();
    env.cleanup();
  });

  it('1. Privilege escalation containment: Author profile update cannot escalate role to admin', async () => {
    // Malicious author tries to update their profile and set role: 'admin'
    const res = await authorClient.put('/api/auth/profile', {
      name: 'Hacked Author Name',
      role: 'admin'
    });
    // Server updates allowed fields and silently ignores/strips role escalation
    assertStatus(res, 200);

    // Verify session user role is still 'author'
    const meRes = await authorClient.get('/api/auth/me');
    assertStatus(meRes, 200);
    assert.equal(meRes.body.role, 'author', 'Author role must remain strictly author');
  });

  it('2. Unauthorized role creation: Public registration with role "admin" is blocked with HTTP 403', async () => {
    const res = await anonClient.post('/api/auth/register', {
      name: 'Malicious Admin',
      username: `maladmin_${Date.now()}`,
      email: `maladmin_${Date.now()}@hack.com`,
      password: 'password123',
      confirmPassword: 'password123',
      affiliation: 'Malicious Org',
      role: 'admin'
    });
    assertStatus(res, 403);
    assert.ok(String(res.body?.error || '').toLowerCase().includes('administrator accounts cannot be created'));
  });

  it('3. Unauthorized management API containment: Author calling POST /api/staff/users is rejected with HTTP 403', async () => {
    const res = await authorClient.post('/api/staff/users', {
      username: `injected_admin_${Date.now()}`,
      email: `injected_admin_${Date.now()}@ptut.edu.pk`,
      name: 'Injected User',
      password: 'password123',
      role: 'admin'
    });
    assertStatus(res, 403);
  });

  it('4. Forged HMAC session cookie is rejected with HTTP 401/403', async () => {
    const forgedPayload = {
      username: 'admin',
      role: 'admin',
      exp: Date.now() + 3600000
    };
    const b64 = Buffer.from(JSON.stringify(forgedPayload)).toString('base64url');
    // Wrong HMAC signature (not signed with correct SESSION_SECRET)
    const forgedCookie = `cited_staff=${b64}.FAKE_HMAC_SIGNATURE_HERE`;

    const forgedClient = new ApiClient(base, {
      fetchFn: serverEnv.fetch,
      cookie: forgedCookie
    });

    const res = await forgedClient.get('/api/staff/users');
    assertForbidden(res);
  });

  it('5. Payment proof interception containment: Anonymous and non-admin staff access restricted', async () => {
    assert.ok(feeProofStoredName);

    // Truly unauthenticated anonymous client (no cookies)
    const pureAnonClient = ApiClient.asAnonymous(base, serverEnv.fetch);
    const anonRes = await pureAnonClient.get(`/api/staff/submissions/${submissionId}/files/${feeProofStoredName}`);
    assertForbidden(anonRes);

    // Track Chair interception attempt
    const chairRes = await chairClient.get(`/api/staff/submissions/${submissionId}/files/${feeProofStoredName}`);
    assertStatus(chairRes, 403);

    // Reviewer interception attempt
    const revRes = await reviewerClient.get(`/api/staff/submissions/${submissionId}/files/${feeProofStoredName}`);
    assertStatus(revRes, 403);
  });

  it('6. Brute force / rate limiting containment check', async () => {
    // Attempt rapid failed logins
    let hitRateLimit = false;
    for (let i = 0; i < 7; i++) {
      const res = await anonClient.post('/api/auth/login', {
        username: 'admin',
        password: `invalid_guess_${i}`
      });
      if (res.status === 429) {
        hitRateLimit = true;
        break;
      }
    }
    assert.equal(
      hitRateLimit,
      true,
      'Expected rate limiter to return HTTP 429 after 5 failed login attempts'
    );
  });
});
