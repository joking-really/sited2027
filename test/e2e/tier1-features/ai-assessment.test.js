const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setupIsolatedDataEnv } = require('../helpers/dataIsolation');
const env = setupIsolatedDataEnv();
const app = require('../../../server');
const { createTestServer } = require('../helpers/testServer');
const { ApiClient } = require('../helpers/apiClient');
const { generateAbstract, generateTitle, samplePdfBuffer, sampleSubmissionFields } = require('../helpers/fixtures');
const { assertStatus, assertForbidden } = require('../helpers/assertions');

describe('Tier 1: Feature F8 - AI Assessment Neutralization & Disclaimers', () => {
  let serverEnv, base, adminClient, chairClient, reviewerClient, authorClient;
  let testSubmissionId, shortAbstractSubmissionId;

  before(async () => {
    serverEnv = createTestServer(app);
    const started = await serverEnv.start();
    base = started.base;
    adminClient = await ApiClient.asAdmin(base, serverEnv.fetch);
    chairClient = await ApiClient.asTrackChair(base, 'chair_ai', serverEnv.fetch);
    reviewerClient = await ApiClient.asReviewer(base, 'reviewer1', serverEnv.fetch);
    authorClient = await ApiClient.asAuthor(base, 'author1', serverEnv.fetch);

    // Standard submission with normal abstract (>200 words)
    const sub = await authorClient.postMultipart('/api/submissions', {
      ...sampleSubmissionFields,
      title: 'AI Neutralization Verification ' + generateTitle(4),
      abstract: generateAbstract(220),
      theme: '1. Artificial Intelligence, Computing & Digital Technologies',
      contactEmail: 'author_ai_test@ptut.edu.pk'
    }, { abstractFile: [samplePdfBuffer, 'paper.pdf'] });
    assertStatus(sub, 201);
    testSubmissionId = sub.body.id;

    // Advance paper so reviewer can see it
    await chairClient.post(`/api/staff/submissions/${testSubmissionId}/screen-abstract`, { action: 'approve' });
    await authorClient.postMultipart(`/api/track/${testSubmissionId}/paper`, {}, { paperPdf: [samplePdfBuffer, 'full.pdf'] });
    await chairClient.post(`/api/staff/submissions/${testSubmissionId}/reviewers`, { reviewers: ['reviewer1'] });

    // Short abstract submission (seed paper or new paper)
    const shortSub = await authorClient.postMultipart('/api/submissions', {
      ...sampleSubmissionFields,
      title: 'Short Abstract Test ' + generateTitle(4),
      abstract: 'This is a brief abstract under fifty words for testing the unassessed band of the AI assessment engine.',
      theme: '1. Artificial Intelligence, Computing & Digital Technologies',
      contactEmail: 'author_short_ai@ptut.edu.pk'
    }, { abstractFile: [samplePdfBuffer, 'short.pdf'] });
    if (shortSub.status === 201) {
      shortAbstractSubmissionId = shortSub.body.id;
    }
  });

  after(async () => {
    await serverEnv.close();
    env.cleanup();
  });

  it('1. Author and public tracker strictly omit internal AI assessment scores', async () => {
    const res = await authorClient.post('/api/track', {
      id: testSubmissionId,
      email: 'author_ai_test@ptut.edu.pk'
    });
    assertStatus(res, 200);
    // Public and author views must not expose internal stylometric scoring
    assert.equal(res.body?.aiAssessment, undefined, 'Public tracking must not expose internal AI scores');
  });

  it('2. Admin and Track Chair submission views omit AI assessment scoring', async () => {
    const res = await adminClient.get(`/api/staff/submissions/${testSubmissionId}`);
    assertStatus(res, 200);
    assert.equal(res.body.aiAssessment, undefined, 'Admin submission view must not attach AI assessment data');

    const tcRes = await chairClient.get(`/api/staff/submissions/${testSubmissionId}`);
    assertStatus(tcRes, 200);
    assert.equal(tcRes.body.aiAssessment, undefined, 'Track Chair view must not attach AI assessment data');
  });

  it('3. Reviewer double-blind view omits AI assessment fields and author identities', async () => {
    const res = await reviewerClient.get(`/api/staff/submissions/${testSubmissionId}`);
    assertStatus(res, 200);
    // Double blind: author info must be hidden
    assert.equal(res.body.contact, undefined, 'Reviewer view must not expose author contact info');
    assert.equal(res.body.aiAssessment, undefined, 'Reviewer view must not attach AI assessment data');
  });

  it('4. Submissions with short abstract (<50 words) do not store AI assessment while aiDetection unit returns unassessed state', async () => {
    if (shortAbstractSubmissionId) {
      const res = await adminClient.get(`/api/staff/submissions/${shortAbstractSubmissionId}`);
      assertStatus(res, 200);
      assert.equal(res.body.aiAssessment, undefined);
    }
    const aiDetection = require('../../../lib/aiDetection');
    const assessment = aiDetection.assessContent('Brief abstract under 50 words.');
    assert.equal(assessment.status, 'not_assessed');
    assert.equal(assessment.aiScore, null);
  });

  it('5. Anonymous requests to staff submission endpoints are rejected with HTTP 401', async () => {
    const anonClient = ApiClient.asAnonymous(base, serverEnv.fetch);
    const res = await anonClient.get(`/api/staff/submissions/${testSubmissionId}`);
    assertForbidden(res);
  });

  it('6. Dashboard HTML and JS remove AI Assessment column and panels', async () => {
    const fs = require('fs');
    const path = require('path');
    const dashHtml = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'public', 'dashboard.html'), 'utf8');
    const dashJs = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'public', 'dashboard.js'), 'utf8');
    assert.doesNotMatch(dashHtml, /AI Assessment/);
    assert.doesNotMatch(dashJs, /AI Assessment/);
  });
});
