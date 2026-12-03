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

describe('Tier 1: Camera-Ready Pipeline & Payment Proof Security', () => {
  let serverEnv;
  let base;
  let anonClient;
  let adminClient;
  let chairClient;
  let reviewerClient;
  let authorClient;

  let testSubmissionId;
  let feeProofStoredName = null;

  before(async () => {
    serverEnv = createTestServer(app);
    const started = await serverEnv.start();
    base = started.base;
    anonClient = ApiClient.asAnonymous(base, serverEnv.fetch);
    adminClient = await ApiClient.asAdmin(base, serverEnv.fetch);
    chairClient = await ApiClient.asTrackChair(base, 'chair_ai', serverEnv.fetch);
    reviewerClient = await ApiClient.asReviewer(base, 'reviewer1', serverEnv.fetch);
    authorClient = await ApiClient.asAuthor(base, 'author1', serverEnv.fetch);

    // Create a new paper for camera ready testing
    const sub = await authorClient.postMultipart(
      '/api/submissions',
      {
        ...sampleSubmissionFields,
        title: 'Camera Ready Verification ' + generateTitle(5),
        abstract: generateAbstract(220),
        theme: '1. Artificial Intelligence, Computing & Digital Technologies',
        contactEmail: 'author_camtest@ptut.edu.pk'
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

  it('1. Rejects camera-ready upload if submission is not in "accepted" status', async () => {
    const files = {
      finalPdf: [samplePdfBuffer, 'camera_ready.pdf'],
      finalDocx: [sampleDocxBuffer, 'camera_ready.docx'],
      response: [samplePdfBuffer, 'response.pdf'],
      copyright: [samplePdfBuffer, 'copyright.pdf'],
      feeProof: [samplePdfBuffer, 'fee_receipt.pdf']
    };

    const res = await authorClient.postMultipart(`/api/track/${testSubmissionId}/camera-ready`, {}, files);
    assertStatus(res, 409);
    assert.ok(String(res.body?.error || '').toLowerCase().includes('only be sent after your paper is accepted'));
  });

  it('2. Author uploads camera-ready package after paper is accepted', async () => {
    // Progress paper to accepted status:
    // Screen abstract
    await chairClient.post(`/api/staff/submissions/${testSubmissionId}/screen-abstract`, { action: 'approve' });
    // Upload full paper
    await authorClient.postMultipart(`/api/track/${testSubmissionId}/paper`, {}, { paperPdf: [samplePdfBuffer, 'full.pdf'] });
    // Assign reviewer & review
    await chairClient.post(`/api/staff/submissions/${testSubmissionId}/reviewers`, { reviewers: ['reviewer1'] });
    await reviewerClient.post(`/api/staff/submissions/${testSubmissionId}/reviews`, {
      recommendation: 'Accept',
      scores: { originality: 8, quality: 8, clarity: 8, relevance: 8, significance: 8 },
      comments: 'Thorough work, ready for camera-ready stage.'
    });
    // Track Chair moderates & approves remarks before editorial decision
    await chairClient.post(`/api/staff/submissions/${testSubmissionId}/reviews/reviewer1/remarks`, {
      approved: true
    });
    // Admin accepts
    await adminClient.post(`/api/staff/submissions/${testSubmissionId}/decision`, { decision: 'accept' });

    // Now upload camera-ready files
    const files = {
      finalPdf: [samplePdfBuffer, 'camera_ready.pdf'],
      finalDocx: [sampleDocxBuffer, 'camera_ready.docx'],
      response: [samplePdfBuffer, 'response.pdf'],
      copyright: [samplePdfBuffer, 'copyright.pdf'],
      feeProof: [samplePdfBuffer, 'fee_receipt.pdf']
    };

    const res = await authorClient.postMultipart(`/api/track/${testSubmissionId}/camera-ready`, {}, files);
    assertStatus(res, 200);

    // Status advances to camera_ready_check or camera_ready_track_check
    assert.ok(
      res.body.status === 'camera_ready_check' || res.body.status === 'camera_ready_track_check',
      `Unexpected status: ${res.body.status}`
    );

    // Retrieve file list from admin view to identify feeProof storedName
    const adminSub = await adminClient.get(`/api/staff/submissions/${testSubmissionId}`);
    assertStatus(adminSub, 200);
    const feeFile = (adminSub.body.files || []).find(f => f.kind === 'fee-proof');
    assert.ok(feeFile, 'fee-proof file record must exist in submission files');
    feeProofStoredName = feeFile.storedName;
  });

  it('3. Two-tier camera-ready track verification contract check', async () => {
    // M3 Contract: POST /api/staff/submissions/:id/camera-ready-track
    // Action 'approve' sets status to 'camera_ready_admin_check'
    const res = await chairClient.post(`/api/staff/submissions/${testSubmissionId}/camera-ready-track`, {
      action: 'approve',
      comments: 'Track chair verified layout and metadata'
    });
    assertStatus(res, 200);
    assert.equal(res.body.status, 'camera_ready_admin_check');
  });

  it('4. Payment proof backend access: Admin has full access, anonymous receives 401/403', async () => {
    assert.ok(feeProofStoredName, 'feeProofStoredName must be resolved');

    // Admin downloads fee proof
    const adminRes = await adminClient.get(`/api/staff/submissions/${testSubmissionId}/files/${feeProofStoredName}`);
    assertStatus(adminRes, 200);

    // Anonymous is rejected
    const anonRes = await anonClient.get(`/api/staff/submissions/${testSubmissionId}/files/${feeProofStoredName}`);
    assertForbidden(anonRes);
  });

  it('5. Payment proof backend access: Non-admin staff (Track Chair & Reviewer) restricted', async () => {
    // Under R2 / R3 requirements: fee-proof file is accessible strictly to Administrator.
    const chairRes = await chairClient.get(`/api/staff/submissions/${testSubmissionId}/files/${feeProofStoredName}`);
    assertStatus(chairRes, 403);

    const reviewerRes = await reviewerClient.get(`/api/staff/submissions/${testSubmissionId}/files/${feeProofStoredName}`);
    assertStatus(reviewerRes, 403);
  });

  it('6. Admin cannot confirm camera-ready without verified registration fee (HTTP 409)', async () => {
    const res = await adminClient.post(`/api/staff/submissions/${testSubmissionId}/camera-ready`, {
      action: 'confirm',
      note: 'Premature confirmation attempt'
    });
    assertStatus(res, 409);
    assert.ok(String(res.body?.error || '').toLowerCase().includes('fee must be verified'));
  });

  it('7. Admin verifies fee, then successfully confirms proceedings (terminal state)', async () => {
    // Verify fee
    const feeRes = await adminClient.post(`/api/staff/submissions/${testSubmissionId}/fee`, { verified: true });
    assertStatus(feeRes, 200);
    assert.equal(feeRes.body.fee.status, 'verified');

    // Confirm camera ready
    const confirmRes = await adminClient.post(`/api/staff/submissions/${testSubmissionId}/camera-ready`, {
      action: 'confirm',
      note: 'Camera-ready files fully approved and confirmed for proceedings.'
    });
    assertStatus(confirmRes, 200);
    assert.equal(confirmRes.body.status, 'confirmed');
  });

  it('8. Tracks without appointed Track Chair still enforce camera_ready_track_check before Admin confirmation', async () => {
    // Track 03 has no appointed chairUsername in tracks.json
    const sub = await authorClient.postMultipart(
      '/api/submissions',
      {
        ...sampleSubmissionFields,
        title: 'Unchaired Track Camera Ready ' + generateTitle(4),
        abstract: generateAbstract(220),
        theme: '3. Mechanical, Manufacturing & Industrial Technologies',
        contactEmail: 'author_unchaired_cam@ptut.edu.pk'
      },
      { abstractFile: [samplePdfBuffer, 'paper.pdf'] }
    );
    assertStatus(sub, 201);
    const subId = sub.body.id;

    await adminClient.post(`/api/staff/submissions/${subId}/screen-abstract`, { action: 'approve' });
    await authorClient.postMultipart(`/api/track/${subId}/paper`, {}, { paperPdf: [samplePdfBuffer, 'full.pdf'] });
    await adminClient.post(`/api/staff/submissions/${subId}/reviewers`, { reviewers: ['reviewer1'] });
    await reviewerClient.post(`/api/staff/submissions/${subId}/reviews`, {
      recommendation: 'Accept',
      scores: { originality: 8, quality: 8, clarity: 8, relevance: 8, significance: 8 },
      comments: 'Solid mechanical engineering paper.'
    });
    await adminClient.post(`/api/staff/submissions/${subId}/reviews/reviewer1/remarks`, { approved: true });
    await adminClient.post(`/api/staff/submissions/${subId}/decision`, { decision: 'accept' });

    await authorClient.postMultipart(`/api/track/${subId}/camera-ready`, {}, {
      finalPdf: [samplePdfBuffer, 'final.pdf'],
      finalDocx: [sampleDocxBuffer, 'final.docx'],
      response: [samplePdfBuffer, 'resp.pdf'],
      copyright: [samplePdfBuffer, 'copy.pdf'],
      feeProof: [samplePdfBuffer, 'fee.pdf']
    });
    await adminClient.post(`/api/staff/submissions/${subId}/fee`, { verified: true });

    // Admin confirm without track verification must return 409 even when track has no appointed chair
    const blockedConfirm = await adminClient.post(`/api/staff/submissions/${subId}/camera-ready`, {
      action: 'confirm'
    });
    assertStatus(blockedConfirm, 409);

    // Admin can perform track verification via /camera-ready-track
    const trackVerify = await adminClient.post(`/api/staff/submissions/${subId}/camera-ready-track`, {
      action: 'approve',
      comments: 'Admin verified track formatting'
    });
    assertStatus(trackVerify, 200);
    assert.equal(trackVerify.body.status, 'camera_ready_admin_check');

    const finalConfirm = await adminClient.post(`/api/staff/submissions/${subId}/camera-ready`, {
      action: 'confirm'
    });
    assertStatus(finalConfirm, 200);
    assert.equal(finalConfirm.body.status, 'confirmed');
  });
});
