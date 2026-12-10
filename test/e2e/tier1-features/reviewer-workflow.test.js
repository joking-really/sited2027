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
const { assertStatus, assertSuccess, assertForbidden } = require('../helpers/assertions');

describe('Tier 1: Reviewer Workflow & Double-Blind Review', () => {
  let serverEnv;
  let base;
  let anonClient;
  let adminClient;
  let chairClient;
  let reviewer1Client;
  let reviewer2Client;
  let authorClient;

  let testSubmissionId;

  before(async () => {
    serverEnv = createTestServer(app);
    const started = await serverEnv.start();
    base = started.base;
    anonClient = ApiClient.asAnonymous(base, serverEnv.fetch);
    adminClient = await ApiClient.asAdmin(base, serverEnv.fetch);
    chairClient = await ApiClient.asTrackChair(base, 'chair_ai', serverEnv.fetch);
    reviewer1Client = await ApiClient.asReviewer(base, 'reviewer1', serverEnv.fetch);
    reviewer2Client = await ApiClient.asReviewer(base, 'reviewer2', serverEnv.fetch);
    authorClient = await ApiClient.asAuthor(base, 'author1', serverEnv.fetch);

    // Create a submission in Track 1 (AI)
    const subRes = await authorClient.postMultipart(
      '/api/submissions',
      {
        ...sampleSubmissionFields,
        title: 'Reviewer Workflow Verification ' + generateTitle(5),
        abstract: generateAbstract(220),
        theme: '1. Artificial Intelligence, Computing & Digital Technologies',
        contactEmail: 'author_revtest@ptut.edu.pk'
      },
      { abstractFile: [samplePdfBuffer, 'paper.pdf'] }
    );
    assertStatus(subRes, 201);
    testSubmissionId = subRes.body.id;

    // Track Chair approves abstract to advance to full_paper_due
    await chairClient.post(`/api/staff/submissions/${testSubmissionId}/screen-abstract`, {
      action: 'approve',
      comments: 'Abstract approved for review test'
    });

    // Author submits full paper manuscript
    await authorClient.postMultipart(
      `/api/track/${testSubmissionId}/paper`,
      {},
      { paperPdf: [samplePdfBuffer, 'fullpaper.pdf'] }
    );
  });

  after(async () => {
    await serverEnv.close();
    env.cleanup();
  });

  it('1. GET /api/staff/reviewers returns active reviewers for assignment dropdown', async () => {
    const res = await chairClient.get('/api/staff/reviewers');
    assertStatus(res, 200);
    assert.ok(Array.isArray(res.body), 'Reviewers should be returned as an array');
    assert.ok(res.body.length > 0, 'Should return at least one reviewer');

    // Verify list contains reviewer1
    const r1 = res.body.find(r => r.username === 'reviewer1');
    assert.ok(r1, 'reviewer1 should be in reviewers list');
    assert.ok(r1.name);

    // Feature F6 / R3 Contract: Workload metrics verification
    if (r1.workload !== undefined) {
      assert.ok(typeof r1.workload.assignedCount === 'number');
      assert.ok(typeof r1.workload.completedReviews === 'number');
    }

    // Verify non-reviewers (like admin or author) are excluded from the reviewer list
    const hasAdmin = res.body.some(r => r.username === 'admin');
    assert.equal(hasAdmin, false, 'Admin must not appear in reviewer dropdown');
    const hasAuthor = res.body.some(r => r.username === 'author1');
    assert.equal(hasAuthor, false, 'Author must not appear in reviewer dropdown');
  });

  it('Reviewer dropdown provides live workload stats (assignedCount, completedReviews)', async () => {
    const res = await chairClient.get('/api/staff/reviewers');
    assertStatus(res, 200);
    const r1 = res.body.find(r => r.username === 'reviewer1');
    assert.ok(r1.workload, 'Expected reviewer object to contain workload metrics');
    assert.equal(typeof r1.workload.assignedCount, 'number');
    assert.equal(typeof r1.workload.completedReviews, 'number');
  });

  it('2. Reviewer pool endpoint is protected from author and anonymous access', async () => {
    const resAnon = await anonClient.get('/api/staff/reviewers');
    assertForbidden(resAnon);

    const resAuthor = await authorClient.get('/api/staff/reviewers');
    assertStatus(resAuthor, 403);
  });

  it('3. Track Chair assigns reviewer1 to paper in their track', async () => {
    const res = await chairClient.post(`/api/staff/submissions/${testSubmissionId}/reviewers`, {
      reviewers: ['reviewer1']
    });
    assertStatus(res, 200);
    assert.ok(res.body.reviewers.includes('reviewer1'));
  });

  it('4. Double-blind view: Reviewer sees paper without author identities', async () => {
    const res = await reviewer1Client.get(`/api/staff/submissions/${testSubmissionId}`);
    assertStatus(res, 200);
    const details = res.body;

    // Reviewer should see title and abstract
    assert.ok(details.title);
    assert.ok(details.abstract);

    // Reviewer MUST NOT see author names, emails, contact info, or authors field
    assert.equal(details.contact, undefined, 'Double-blind: contact details must not be exposed');
    assert.equal(details.presenter, undefined, 'Double-blind: presenter details must not be exposed');
    assert.equal(details.authors, undefined, 'Double-blind: authors list must not be exposed');
    assert.equal(details.authorUsername, undefined, 'Double-blind: authorUsername must not be exposed');
  });

  it('5. Unassigned reviewer is forbidden from submitting review', async () => {
    const res = await reviewer2Client.post(`/api/staff/submissions/${testSubmissionId}/reviews`, {
      recommendation: 'Accept',
      scores: {
        originality: 8,
        quality: 8,
        clarity: 8,
        relevance: 9,
        significance: 8
      },
      comments: 'This review is attempted by reviewer2 who is not assigned to this paper.'
    });
    assertStatus(res, 403);
    assert.ok(String(res.body?.error || '').toLowerCase().includes('not assigned'));
  });

  it('6. Assigned reviewer can submit a draft review with draft: true', async () => {
    const res = await reviewer1Client.post(`/api/staff/submissions/${testSubmissionId}/reviews`, {
      recommendation: 'Minor revision',
      scores: {
        originality: 7,
        quality: 7,
        clarity: 6,
        relevance: 8,
        significance: 7
      },
      comments: 'Initial draft comments regarding methodology and references.',
      draft: true
    });
    // In current implementation, draft flag is accepted or stored
    assertStatus(res, 200);
  });

  it('7. Assigned reviewer submits formal peer review with complete scores and comments', async () => {
    const res = await reviewer1Client.post(`/api/staff/submissions/${testSubmissionId}/reviews`, {
      recommendation: 'Accept',
      scores: {
        originality: 9,
        quality: 9,
        clarity: 8,
        relevance: 10,
        significance: 9
      },
      comments: 'The paper presents a comprehensive, well-structured empirical evaluation with solid contributions to the field.',
      strengths: 'Clear theoretical grounding and rigorous experimental setup.',
      weaknesses: 'Minor formatting issues in reference citations.',
      confidential: 'Strong paper, highly recommended for oral presentation.'
    });
    assertStatus(res, 200);
    // Returns reviewObj
    assert.equal(res.body.reviewer, 'reviewer1', 'Review should be recorded under reviewer1');
    assert.equal(res.body.recommendation, 'Accept');
    assert.ok(res.body.average >= 8);
  });

  it('8. Duplicate reviewer assignment handling', async () => {
    // 1. Sequential re-assignment: assigning an already assigned reviewer
    const resSeq = await chairClient.post(`/api/staff/submissions/${testSubmissionId}/reviewers`, {
      reviewers: ['reviewer1']
    });
    assertStatus(resSeq, 200);
    const reviewerCounts = resSeq.body.reviewers.filter(r => r === 'reviewer1').length;
    assert.equal(reviewerCounts, 1, 'Expected duplicate reviewer assignment to be deduplicated to 1');
    const seqAsg = (resSeq.body.reviewerAssignments || []).filter(a => a.reviewerUsername === 'reviewer1').length;
    assert.equal(seqAsg, 1, 'Sequential assignment must not duplicate assignment records');

    // 2. Duplicate array payload handling: verify backend assignment records cannot duplicate
    const resDup = await chairClient.post(`/api/staff/submissions/${testSubmissionId}/reviewers`, {
      reviewers: ['reviewer1', 'reviewer1']
    });
    assertStatus(resDup, 200);
    const asgCount = (resDup.body.reviewerAssignments || []).filter(a => a.reviewerUsername === 'reviewer1').length;
    assert.equal(asgCount, 1, 'Reviewer assignment records must be strictly deduplicated to 1 record per reviewer');
  });

  it('Duplicate reviewer array payload is deduplicated in reviewers array', async () => {
    const res = await chairClient.post(`/api/staff/submissions/${testSubmissionId}/reviewers`, {
      reviewers: ['reviewer1', 'reviewer1']
    });
    const reviewerCounts = (res.body?.reviewers || []).filter(r => r === 'reviewer1').length;
    assert.equal(reviewerCounts, 1, 'Expected duplicate reviewer assignment to be deduplicated to 1');
  });
});
