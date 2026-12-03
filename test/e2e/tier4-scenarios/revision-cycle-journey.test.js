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

describe('Tier 4: Scenario 2 - Revision & Resubmission Cycle Journey', () => {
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

    authorUser = createUniqueAuthor(202);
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
  });

  after(async () => {
    await serverEnv.close();
    env.cleanup();
  });

  it('Stage 1: Initial submission, abstract approval, and full manuscript upload', async () => {
    const subRes = await authorClient.postMultipart(
      '/api/submissions',
      {
        ...sampleSubmissionFields,
        title: 'Revision Cycle Study ' + generateTitle(5),
        abstract: generateAbstract(230),
        theme: '1. Artificial Intelligence, Computing & Digital Technologies',
        contactEmail: authorUser.email,
        presenterEmail: authorUser.email
      },
      { abstractFile: [samplePdfBuffer, 'abstract.pdf'] }
    );
    assertStatus(subRes, 201);
    submissionId = subRes.body.id;

    // TC screens abstract
    await chairClient.post(`/api/staff/submissions/${submissionId}/screen-abstract`, { action: 'approve' });

    // Author uploads full paper
    const paperRes = await authorClient.postMultipart(
      `/api/track/${submissionId}/paper`,
      {},
      { paperPdf: [samplePdfBuffer, 'initial_full_paper.pdf'] }
    );
    assertStatus(paperRes, 200);
    assert.equal(paperRes.body.status, 'under_review');
  });

  it('Stage 2: Reviewer assesses paper and recommends Major Revision with detailed critique', async () => {
    await chairClient.post(`/api/staff/submissions/${submissionId}/reviewers`, { reviewers: ['reviewer1'] });

    const revRes = await reviewerClient.post(`/api/staff/submissions/${submissionId}/reviews`, {
      recommendation: 'Major revision',
      scores: {
        originality: 6,
        quality: 5,
        clarity: 6,
        relevance: 8,
        significance: 6
      },
      comments: 'The experimental evaluation lacks comparative baselines and error bar analysis.',
      strengths: 'Interesting core architecture.',
      weaknesses: 'Insufficient baseline comparisons, unclear notation in Section 3.',
      confidential: 'Substantial revision required before acceptance can be considered.'
    });
    assertStatus(revRes, 200);
    assert.equal(revRes.body.recommendation, 'Major revision');
  });

  it('Stage 3: Admin issues editorial decision "major_revision" with revision deadline note', async () => {
    const modRes = await chairClient.post(`/api/staff/submissions/${submissionId}/reviews/reviewer1/remarks`, {
      approved: true
    });
    assertStatus(modRes, 200);

    const decRes = await adminClient.post(`/api/staff/submissions/${submissionId}/decision`, {
      decision: 'major',
      note: 'Major revisions required. Please address reviewer feedback and provide point-by-point response.',
      releaseReviews: true
    });
    assertStatus(decRes, 200);
    assert.equal(decRes.body.status, 'major_revision');

    // Author checks tracker feedback
    const authorFeedback = await authorClient.get(`/api/staff/submissions/${submissionId}/author-feedback`);
    assertStatus(authorFeedback, 200);
    assert.equal(authorFeedback.body.status, 'major_revision');
  });

  it('Stage 4: Author uploads revised manuscript and detailed response to reviewers', async () => {
    const files = {
      paperPdf: [samplePdfBuffer, 'revised_manuscript_round1.pdf'],
      response: [samplePdfBuffer, 'response_to_reviewers.pdf']
    };
    const res = await authorClient.postMultipart(`/api/track/${submissionId}/paper`, {}, files);
    assertStatus(res, 200);
    assert.equal(res.body.status, 'under_review');
    assert.equal(res.body.round, 2);
  });

  it('Stage 5: Reviewer conducts re-review, approves revised submission, and Admin accepts', async () => {
    // Reviewer re-reviews round 1
    const rev2Res = await reviewerClient.post(`/api/staff/submissions/${submissionId}/reviews`, {
      recommendation: 'Accept',
      scores: {
        originality: 8,
        quality: 8,
        clarity: 9,
        relevance: 9,
        significance: 8
      },
      comments: 'The authors have thoroughly addressed all previous concerns with rigorous comparative analysis.',
      strengths: 'Clear notation, comprehensive baselines included.'
    });
    assertStatus(rev2Res, 200);
    assert.equal(rev2Res.body.recommendation, 'Accept');

    // Track Chair approves Round 2 remarks before final decision
    const mod2Res = await chairClient.post(`/api/staff/submissions/${submissionId}/reviews/reviewer1/remarks`, {
      approved: true
    });
    assertStatus(mod2Res, 200);
    assert.equal(mod2Res.body.round, 2);

    // Admin accepts
    const finalDecRes = await adminClient.post(`/api/staff/submissions/${submissionId}/decision`, {
      decision: 'accept',
      note: 'Paper approved for presentation following successful revision cycle.'
    });
    assertStatus(finalDecRes, 200);
    assert.equal(finalDecRes.body.status, 'accepted');
  });
});
