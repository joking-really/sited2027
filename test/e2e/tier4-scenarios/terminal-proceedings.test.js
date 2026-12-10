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
const { assertStatus, assertSuccess } = require('../helpers/assertions');

describe('Tier 4: Scenario 4 - Confirmed Proceedings Terminal State Immutability', () => {
  let serverEnv;
  let base;
  let authorClient;
  let chairClient;
  let reviewerClient;
  let adminClient;

  let authorUser;
  let submissionId;

  before(async () => {
    serverEnv = createTestServer(app);
    const started = await serverEnv.start();
    base = started.base;

    chairClient = await ApiClient.asTrackChair(base, 'chair_ai', serverEnv.fetch);
    reviewerClient = await ApiClient.asReviewer(base, 'reviewer1', serverEnv.fetch);
    adminClient = await ApiClient.asAdmin(base, serverEnv.fetch);

    authorUser = createUniqueAuthor(404);
    const anon = ApiClient.asAnonymous(base, serverEnv.fetch);
    await anon.post('/api/auth/register-author', {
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

    // 1. Submit paper
    const subRes = await authorClient.postMultipart(
      '/api/submissions',
      {
        ...sampleSubmissionFields,
        title: 'Terminal Proceedings Lock Paper ' + generateTitle(4),
        abstract: generateAbstract(220),
        theme: '1. Artificial Intelligence, Computing & Digital Technologies',
        contactEmail: authorUser.email,
        presenterEmail: authorUser.email
      },
      { abstractFile: [samplePdfBuffer, 'paper.pdf'] }
    );
    assertStatus(subRes, 201);
    submissionId = subRes.body.id;

    // 2. Approve abstract
    await chairClient.post(`/api/staff/submissions/${submissionId}/screen-abstract`, { action: 'approve' });

    // 3. Upload full manuscript
    await authorClient.postMultipart(`/api/track/${submissionId}/paper`, {}, { paperPdf: [samplePdfBuffer, 'full.pdf'] });

    // 4. Reviewer evaluation
    await chairClient.post(`/api/staff/submissions/${submissionId}/reviewers`, { reviewers: ['reviewer1'] });
    await reviewerClient.post(`/api/staff/submissions/${submissionId}/reviews`, {
      recommendation: 'Accept',
      scores: { originality: 9, quality: 9, clarity: 9, relevance: 9, significance: 9 },
      comments: 'Excellent.'
    });

    // Track Chair approves remarks
    await chairClient.post(`/api/staff/submissions/${submissionId}/reviews/reviewer1/remarks`, {
      approved: true
    });

    // 5. Admin acceptance decision
    await adminClient.post(`/api/staff/submissions/${submissionId}/decision`, { decision: 'accept' });

    // 6. Camera ready & fee proof upload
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

    // Track Chair approves camera ready
    await chairClient.post(`/api/staff/submissions/${submissionId}/camera-ready-track`, {
      action: 'approve',
      comments: 'Layout verified'
    });

    // 7. Verify fee and confirm proceedings
    await adminClient.post(`/api/staff/submissions/${submissionId}/fee`, { verified: true });
    const confRes = await adminClient.post(`/api/staff/submissions/${submissionId}/camera-ready`, {
      action: 'confirm',
      note: 'Final proceedings lock.'
    });
    assertStatus(confRes, 200);
    assert.equal(confRes.body.status, 'confirmed');
  });

  after(async () => {
    await serverEnv.close();
    env.cleanup();
  });

  it('1. Confirmed paper status is locked at "confirmed"', async () => {
    const res = await adminClient.get(`/api/staff/submissions/${submissionId}`);
    assertStatus(res, 200);
    assert.equal(res.body.status, 'confirmed');
    assert.equal(res.body.step, 5);
  });

  it('2. Immutability: Author cannot re-upload camera-ready files after proceedings confirmation', async () => {
    const files = {
      finalPdf: [samplePdfBuffer, 'overwrite_attempt.pdf'],
      finalDocx: [sampleDocxBuffer, 'overwrite_attempt.docx'],
      response: [samplePdfBuffer, 'resp.pdf'],
      copyright: [samplePdfBuffer, 'copy.pdf'],
      feeProof: [samplePdfBuffer, 'fee.pdf']
    };
    const res = await authorClient.postMultipart(`/api/track/${submissionId}/camera-ready`, {}, files);
    assertStatus(res, 409);
    assert.ok(String(res.body?.error || '').toLowerCase().includes('only be sent after your paper is accepted'));
  });

  it('3. Immutability: Author cannot re-upload full paper manuscript after confirmation', async () => {
    const files = {
      paperPdf: [samplePdfBuffer, 'new_manuscript.pdf']
    };
    const res = await authorClient.postMultipart(`/api/track/${submissionId}/paper`, {}, files);
    // In submissions.js, only 'full_paper_due', 'major_revision', or 'minor_revision' can receive papers
    assertStatus(res, 409);
  });

  it('4. Immutability: Abstract screening endpoints reject already confirmed submissions', async () => {
    // /api/staff/submissions/:id/abstract correctly enforces expectStatus ['abstract_review']
    const resAbstract = await chairClient.post(`/api/staff/submissions/${submissionId}/abstract`, {
      decision: 'accept',
      note: 'Redundant screen attempt'
    });
    assertStatus(resAbstract, 409);
  });

  it('4b. Immutability: screen-abstract rejects already confirmed submissions', async () => {
    const resScreen = await chairClient.post(`/api/staff/submissions/${submissionId}/screen-abstract`, {
      action: 'approve',
      comments: 'Redundant screen attempt'
    });
    assertStatus(resScreen, 409);
  });

  it('5. Audit trail records proceedings confirmation with timestamp and user note', async () => {
    const subRes = await adminClient.get(`/api/staff/submissions/${submissionId}`);
    assertStatus(subRes, 200);
    const history = subRes.body.history || [];
    const confirmedEntry = history.find(h => String(h.text || '').toLowerCase().includes('confirmed for the proceedings'));
    assert.ok(confirmedEntry, 'History must contain proceedings confirmation entry');
    assert.ok(confirmedEntry.at);
  });

  it('6. Immutability: Reviewer assignment /status and /screen reject confirmed submissions with HTTP 409', async () => {
    const subRes = await adminClient.get(`/api/staff/submissions/${submissionId}`);
    const asg = (subRes.body.reviewerAssignments || []).find(a => a.reviewerUsername === 'reviewer1');
    assert.ok(asg && asg.id, 'Assignment ID must exist');

    const statusRes = await reviewerClient.post(`/api/staff/assignments/${asg.id}/status`, { status: 'declined' });
    assertStatus(statusRes, 409);

    const screenRes = await reviewerClient.post(`/api/staff/assignments/${asg.id}/screen`, {
      recommendation: 'reject',
      comments: 'Attempted post-confirmation mutation'
    });
    assertStatus(screenRes, 409);
  });
});
