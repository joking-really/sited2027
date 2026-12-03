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

describe('Tier 4: Scenario 1 - Complete Conference Happy Path Lifecycle', () => {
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
  });

  after(async () => {
    await serverEnv.close();
    env.cleanup();
  });

  it('Stage 1: Author registers and submits abstract', async () => {
    authorUser = createUniqueAuthor(101);
    const anon = ApiClient.asAnonymous(base, serverEnv.fetch);

    const regRes = await anon.post('/api/auth/register-author', {
      name: authorUser.name,
      email: authorUser.email,
      password: authorUser.password,
      confirmPassword: authorUser.password,
      affiliation: authorUser.affiliation,
      country: authorUser.country
    });
    assertStatus(regRes, 201);

    // Authenticate author
    authorClient = ApiClient.asAnonymous(base, serverEnv.fetch);
    const loginRes = await authorClient.post('/api/auth/login', {
      username: authorUser.email,
      password: authorUser.password
    });
    assertStatus(loginRes, 200);

    // Submit abstract
    const subRes = await authorClient.postMultipart(
      '/api/submissions',
      {
        ...sampleSubmissionFields,
        title: 'Happy Path E2E ' + generateTitle(5),
        abstract: generateAbstract(225),
        theme: '1. Artificial Intelligence, Computing & Digital Technologies',
        contactEmail: authorUser.email,
        presenterEmail: authorUser.email
      },
      { abstractFile: [samplePdfBuffer, 'abstract.pdf'] }
    );
    assertStatus(subRes, 201);
    assert.ok(subRes.body?.id);
    submissionId = subRes.body.id;

    // Check status
    const trackRes = await authorClient.post('/api/track', { id: submissionId, email: authorUser.email });
    assertStatus(trackRes, 200);
    assert.equal(trackRes.body.status, 'abstract_review');
  });

  it('Stage 2: Track Chair screens and approves abstract, inviting full paper', async () => {
    const res = await chairClient.post(`/api/staff/submissions/${submissionId}/screen-abstract`, {
      action: 'approve',
      comments: 'Abstract screened and accepted for full paper submission.'
    });
    assertStatus(res, 200);
    assert.equal(res.body.status, 'full_paper_due');
  });

  it('Stage 3: Author uploads full paper manuscript (PDF and DOCX)', async () => {
    const files = {
      paperPdf: [samplePdfBuffer, 'fullpaper.pdf'],
      paperDocx: [sampleDocxBuffer, 'fullpaper.docx']
    };
    const res = await authorClient.postMultipart(`/api/track/${submissionId}/paper`, {}, files);
    assertStatus(res, 200);
    assert.equal(res.body.status, 'under_review');
  });

  it('Stage 4: Track Chair assigns Reviewer, Reviewer submits formal evaluation', async () => {
    // Assign reviewer1
    const asgRes = await chairClient.post(`/api/staff/submissions/${submissionId}/reviewers`, {
      reviewers: ['reviewer1']
    });
    assertStatus(asgRes, 200);
    assert.ok(asgRes.body.reviewers.includes('reviewer1'));

    // Reviewer submits peer review
    const revRes = await reviewerClient.post(`/api/staff/submissions/${submissionId}/reviews`, {
      recommendation: 'Accept',
      scores: {
        originality: 9,
        quality: 9,
        clarity: 9,
        relevance: 10,
        significance: 9
      },
      comments: 'Outstanding paper with significant contributions to smart energy systems.',
      strengths: 'Rigorous empirical evaluation and clear methodology.',
      weaknesses: 'None noted.',
      confidential: 'Strong candidate for best paper award.'
    });
    assertStatus(revRes, 200);
    assert.equal(revRes.body.recommendation, 'Accept');
  });

  it('Stage 5: Track Chair remarks moderation & Admin publishes acceptance decision', async () => {
    // TC remarks moderation contract check
    // TC remarks moderation (optional M3 contract check)
    const tcRemarks = await chairClient.post(
      `/api/staff/submissions/${submissionId}/reviews/reviewer1/remarks`,
      {
        comments: 'Moderated reviewer feedback approved.',
        approved: true
      }
    );
    if (tcRemarks.status === 200) {
      assert.ok(tcRemarks.body.originalRemarks);
    }

    // Admin accepts paper
    const decRes = await adminClient.post(`/api/staff/submissions/${submissionId}/decision`, {
      decision: 'accept',
      note: 'Paper formally accepted for presentation at SITED 2027.',
      releaseReviews: true
    });
    assertStatus(decRes, 200);
    assert.equal(decRes.body.status, 'accepted');
  });

  it('Stage 6: Author uploads camera-ready files, copyright, and payment proof', async () => {
    const files = {
      finalPdf: [samplePdfBuffer, 'camera_ready_final.pdf'],
      finalDocx: [sampleDocxBuffer, 'camera_ready_final.docx'],
      response: [samplePdfBuffer, 'author_response.pdf'],
      copyright: [samplePdfBuffer, 'signed_copyright.pdf'],
      feeProof: [samplePdfBuffer, 'bank_deposit_slip.pdf']
    };
    const res = await authorClient.postMultipart(`/api/track/${submissionId}/camera-ready`, {}, files);
    assertStatus(res, 200);
    assert.ok(res.body.status === 'camera_ready_check' || res.body.status === 'camera_ready_track_check');
  });

  it('Stage 7: TC track verification, Admin fee verification, and Confirmed Proceedings terminal lock', async () => {
    // TC track check (optional M3 contract check)
    const tcCheck = await chairClient.post(`/api/staff/submissions/${submissionId}/camera-ready-track`, {
      action: 'approve'
    });
    if (tcCheck.status === 200) {
      assert.equal(tcCheck.body.status, 'camera_ready_admin_check');
    }

    // Admin verifies fee
    const feeRes = await adminClient.post(`/api/staff/submissions/${submissionId}/fee`, { verified: true });
    assertStatus(feeRes, 200);
    assert.equal(feeRes.body.fee.status, 'verified');

    // Admin confirms camera-ready
    const confRes = await adminClient.post(`/api/staff/submissions/${submissionId}/camera-ready`, {
      action: 'confirm',
      note: 'All camera-ready files and payment verified. Proceedings confirmed.'
    });
    assertStatus(confRes, 200);
    assert.equal(confRes.body.status, 'confirmed');

    // Verify submission reached terminal confirmed proceedings
    const finalSub = await adminClient.get(`/api/staff/submissions/${submissionId}`);
    assertStatus(finalSub, 200);
    assert.equal(finalSub.body.status, 'confirmed');
  });
});
