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
  sampleSubmissionFields
} = require('../helpers/fixtures');
const { assertStatus, assertSuccess, assertForbidden } = require('../helpers/assertions');

describe('Tier 2: File Access Safety & Path Traversal Prevention', () => {
  let serverEnv;
  let base;
  let anonClient;
  let adminClient;
  let chairClient;
  let reviewer1Client;
  let reviewer2Client;
  let authorClient;

  let testSubmissionId;
  let manuscriptStoredName;
  let feeProofStoredName;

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

    // Create submission in AI track
    const sub = await authorClient.postMultipart(
      '/api/submissions',
      {
        ...sampleSubmissionFields,
        title: 'File Security Test Paper ' + generateTitle(4),
        abstract: generateAbstract(220),
        theme: '1. Artificial Intelligence, Computing & Digital Technologies',
        contactEmail: 'file_safety_author@ptut.edu.pk'
      },
      { abstractFile: [samplePdfBuffer, 'initial_manuscript.pdf'] }
    );
    assertStatus(sub, 201);
    testSubmissionId = sub.body.id;

    // Advance to accepted and upload camera ready with fee proof
    await chairClient.post(`/api/staff/submissions/${testSubmissionId}/screen-abstract`, { action: 'approve' });
    await authorClient.postMultipart(`/api/track/${testSubmissionId}/paper`, {}, { paperPdf: [samplePdfBuffer, 'full.pdf'] });
    await chairClient.post(`/api/staff/submissions/${testSubmissionId}/reviewers`, { reviewers: ['reviewer1'] });
    await reviewer1Client.post(`/api/staff/submissions/${testSubmissionId}/reviews`, {
      recommendation: 'Accept',
      scores: { originality: 9, quality: 9, clarity: 9, relevance: 9, significance: 9 },
      comments: 'Excellent paper.'
    });
    await chairClient.post(`/api/staff/submissions/${testSubmissionId}/reviews/reviewer1/remarks`, { approved: true });
    await adminClient.post(`/api/staff/submissions/${testSubmissionId}/decision`, { decision: 'accept' });

    // Camera ready upload
    await authorClient.postMultipart(
      `/api/track/${testSubmissionId}/camera-ready`,
      {},
      {
        finalPdf: [samplePdfBuffer, 'cam_ready.pdf'],
        finalDocx: [sampleDocxBuffer, 'cam_ready.docx'],
        response: [samplePdfBuffer, 'resp.pdf'],
        copyright: [samplePdfBuffer, 'copy.pdf'],
        feeProof: [samplePdfBuffer, 'fee_voucher.pdf']
      }
    );

    const adminSub = await adminClient.get(`/api/staff/submissions/${testSubmissionId}`);
    const files = adminSub.body.files || [];
    const manuscript = files.find(f => f.kind === 'initial-pdf' || f.kind === 'paper-pdf');
    const feeProof = files.find(f => f.kind === 'fee-proof');
    manuscriptStoredName = manuscript ? manuscript.storedName : 'dummy_paper.pdf';
    feeProofStoredName = feeProof ? feeProof.storedName : 'dummy_fee.pdf';
  });

  after(async () => {
    await serverEnv.close();
    env.cleanup();
  });

  it('1. Rejects unauthenticated (anonymous) file download attempts with HTTP 401/403', async () => {
    const res = await anonClient.get(`/api/staff/submissions/${testSubmissionId}/files/${manuscriptStoredName}`);
    assertForbidden(res);
  });

  it('2. Directory traversal attempt in storedName is safely blocked without leaking system files', async () => {
    // Attempt path traversal trying to access users.json or server.js
    const traversalPayload = '..%2F..%2Fdata%2Fusers.json';
    const res = await adminClient.get(`/api/staff/submissions/${testSubmissionId}/files/${traversalPayload}`);
    // Must return 404 File not found, never 200 with sensitive users data
    assertStatus(res, 404);
    assert.ok(!JSON.stringify(res.body || '').includes('password'));
  });

  it('3. Unassigned reviewer (reviewer2) is forbidden from accessing submission files', async () => {
    // reviewer2 is not assigned to testSubmissionId
    const res = await reviewer2Client.get(`/api/staff/submissions/${testSubmissionId}/files/${manuscriptStoredName}`);
    assertStatus(res, 403);
    assert.ok(String(res.body?.error || '').toLowerCase().includes('not assigned'));
  });

  it('4. Assigned reviewer (reviewer1) can access manuscript file as blind review copy', async () => {
    const res = await reviewer1Client.get(`/api/staff/submissions/${testSubmissionId}/files/${manuscriptStoredName}`);
    assertStatus(res, 200);
  });

  it('5. Non-admin staff (Track Chair) fee-proof access restriction', async () => {
    // Under R2 / R3 requirements: fee-proof file is accessible strictly to Administrator.
    const res = await chairClient.get(`/api/staff/submissions/${testSubmissionId}/files/${feeProofStoredName}`);
    assertStatus(res, 403);
  });

  it('6. Author access to staff file download endpoint contract check', async () => {
    // Security Contract: Non-staff author accessing staff submission files endpoint is restricted
    const res = await authorClient.get(`/api/staff/submissions/${testSubmissionId}/files/${manuscriptStoredName}`);
    assertStatus(res, 403);
  });

  it('7. Request for non-existent file returns HTTP 404 Not Found', async () => {
    const res = await adminClient.get(`/api/staff/submissions/${testSubmissionId}/files/non_existent_file_${Date.now()}.pdf`);
    assertStatus(res, 404);
  });
});
