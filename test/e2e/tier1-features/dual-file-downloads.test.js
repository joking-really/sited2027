const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setupIsolatedDataEnv } = require('../helpers/dataIsolation');
const env = setupIsolatedDataEnv();
const app = require('../../../server');
const { createTestServer } = require('../helpers/testServer');
const { ApiClient } = require('../helpers/apiClient');
const { generateAbstract, generateTitle, samplePdfBuffer, sampleDocxBuffer, sampleSubmissionFields } = require('../helpers/fixtures');
const { assertStatus } = require('../helpers/assertions');

describe('Tier 1: Feature F13 - Dual Word (.docx) & PDF (.pdf) File Downloads', () => {
  let serverEnv, base, adminClient, chairClient, chairCivilClient, reviewerClient, authorClient;
  let testSubmissionId, docxStoredName, pdfStoredName;

  before(async () => {
    serverEnv = createTestServer(app);
    const started = await serverEnv.start();
    base = started.base;
    adminClient = await ApiClient.asAdmin(base, serverEnv.fetch);
    chairClient = await ApiClient.asTrackChair(base, 'chair_ai', serverEnv.fetch);
    chairCivilClient = await ApiClient.asTrackChair(base, 'chair_civil', serverEnv.fetch);
    reviewerClient = await ApiClient.asReviewer(base, 'reviewer1', serverEnv.fetch);
    authorClient = await ApiClient.asAuthor(base, 'author1', serverEnv.fetch);

    // Initial submission
    const sub = await authorClient.postMultipart('/api/submissions', {
      ...sampleSubmissionFields,
      title: 'Dual Download Verification ' + generateTitle(4),
      abstract: generateAbstract(220),
      theme: '1. Artificial Intelligence, Computing & Digital Technologies',
      contactEmail: 'author_dual_download@ptut.edu.pk'
    }, { abstractFile: [samplePdfBuffer, 'initial.pdf'] });
    assertStatus(sub, 201);
    testSubmissionId = sub.body.id;

    // Approve abstract
    await chairClient.post(`/api/staff/submissions/${testSubmissionId}/screen-abstract`, { action: 'approve' });

    // Upload BOTH Word (.docx) and PDF (.pdf) full paper manuscripts
    const paperRes = await authorClient.postMultipart(`/api/track/${testSubmissionId}/paper`, {}, {
      paperPdf: [samplePdfBuffer, 'manuscript.pdf', 'application/pdf'],
      paperDocx: [sampleDocxBuffer, 'manuscript.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']
    });
    assertStatus(paperRes, 200);

    // Assign reviewer1
    await chairClient.post(`/api/staff/submissions/${testSubmissionId}/reviewers`, { reviewers: ['reviewer1'] });

    // Identify stored file names from admin view
    const adminSub = await adminClient.get(`/api/staff/submissions/${testSubmissionId}`);
    const files = adminSub.body.files || [];
    const docxFile = files.find(f => f.kind === 'paper-docx');
    const pdfFile = files.find(f => f.kind === 'paper-pdf');
    docxStoredName = docxFile?.storedName;
    pdfStoredName = pdfFile?.storedName;
  });

  after(async () => {
    await serverEnv.close();
    env.cleanup();
  });

  it('1. Both Word (.docx) and PDF (.pdf) manuscript file records are persisted', async () => {
    assert.ok(docxStoredName, 'paper-docx file record must exist in submission files');
    assert.ok(pdfStoredName, 'paper-pdf file record must exist in submission files');
  });

  it('2. Track Chair successfully downloads Word (.docx) manuscript with correct MIME type', async () => {
    const res = await chairClient.get(`/api/staff/submissions/${testSubmissionId}/files/${docxStoredName}`);
    assertStatus(res, 200);
    const ct = res.headers.get('content-type') || '';
    assert.ok(
      ct.includes('wordprocessingml') || ct.includes('octet-stream'),
      `Expected Word document MIME type, received: ${ct}`
    );
    const cd = res.headers.get('content-disposition') || '';
    assert.ok(cd.includes('.docx'), `Content-Disposition must specify .docx extension: ${cd}`);
  });

  it('3. Track Chair successfully downloads PDF (.pdf) manuscript with correct MIME type', async () => {
    const res = await chairClient.get(`/api/staff/submissions/${testSubmissionId}/files/${pdfStoredName}`);
    assertStatus(res, 200);
    const ct = res.headers.get('content-type') || '';
    assert.ok(ct.includes('application/pdf'), `Expected application/pdf, received: ${ct}`);
  });

  it('4. Assigned Reviewer can download manuscript file', async () => {
    const res = await reviewerClient.get(`/api/staff/submissions/${testSubmissionId}/files/${pdfStoredName}`);
    assertStatus(res, 200);
  });

  it('5. Track Chair outside assigned track is forbidden from downloading submission files', async () => {
    const res = await chairCivilClient.get(`/api/staff/submissions/${testSubmissionId}/files/${docxStoredName}`);
    assertStatus(res, 403);
  });

  it('6. Camera-ready pipeline provides dual final-docx and final-pdf downloads to Admin', async () => {
    // Advance to accepted and camera-ready
    await reviewerClient.post(`/api/staff/submissions/${testSubmissionId}/reviews`, {
      recommendation: 'Accept',
      scores: { originality: 9, quality: 9, clarity: 9, relevance: 9, significance: 9 },
      comments: 'Ready for camera ready.'
    });
    await chairClient.post(`/api/staff/submissions/${testSubmissionId}/reviews/reviewer1/remarks`, { approved: true });
    await adminClient.post(`/api/staff/submissions/${testSubmissionId}/decision`, { decision: 'accept' });

    await authorClient.postMultipart(`/api/track/${testSubmissionId}/camera-ready`, {}, {
      finalPdf: [samplePdfBuffer, 'camera_ready.pdf'],
      finalDocx: [sampleDocxBuffer, 'camera_ready.docx'],
      response: [samplePdfBuffer, 'resp.pdf'],
      copyright: [samplePdfBuffer, 'copy.pdf'],
      feeProof: [samplePdfBuffer, 'fee.pdf']
    });

    const sub = await adminClient.get(`/api/staff/submissions/${testSubmissionId}`);
    const files = sub.body.files || [];
    const finalDocx = files.find(f => f.kind === 'final-docx');
    const finalPdf = files.find(f => f.kind === 'final-pdf');
    assert.ok(finalDocx, 'final-docx file record must exist');
    assert.ok(finalPdf, 'final-pdf file record must exist');

    const docxRes = await adminClient.get(`/api/staff/submissions/${testSubmissionId}/files/${finalDocx.storedName}`);
    assertStatus(docxRes, 200);

    const pdfRes = await adminClient.get(`/api/staff/submissions/${testSubmissionId}/files/${finalPdf.storedName}`);
    assertStatus(pdfRes, 200);
  });
});
