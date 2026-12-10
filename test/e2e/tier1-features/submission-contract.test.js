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
const { assertStatus, assertSuccess, assertProblemsContain } = require('../helpers/assertions');

describe('Tier 1: Submission Contract & Validation', () => {
  let serverEnv;
  let base;
  let anonClient;
  let authorClient;

  before(async () => {
    serverEnv = createTestServer(app);
    const started = await serverEnv.start();
    base = started.base;
    anonClient = ApiClient.asAnonymous(base, serverEnv.fetch);
    authorClient = await ApiClient.asAuthor(base, 'author1', serverEnv.fetch);
  });

  after(async () => {
    await serverEnv.close();
    env.cleanup();
  });

  it('1. Successfully submits a valid abstract with all required fields', async () => {
    const fields = {
      ...sampleSubmissionFields,
      title: generateTitle(12),
      abstract: generateAbstract(240),
      contactEmail: 'author1_valid@ptut.edu.pk',
      presenterEmail: 'author1_valid@ptut.edu.pk'
    };
    const files = {
      abstractFile: [samplePdfBuffer, 'manuscript.pdf', 'application/pdf']
    };

    const res = await authorClient.postMultipart('/api/submissions', fields, files);
    assertStatus(res, 201);
    assert.ok(res.body?.id, 'Response should contain submission ID');
    assert.match(res.body.id, /^SITED27-\d{4}$/);
  });

  it('2. Successfully submits with a .docx initial file', async () => {
    const fields = {
      ...sampleSubmissionFields,
      title: generateTitle(10),
      abstract: generateAbstract(220),
      contactEmail: 'docx_author@ptut.edu.pk',
      presenterEmail: 'docx_author@ptut.edu.pk'
    };
    const files = {
      abstractFile: [sampleDocxBuffer, 'manuscript.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']
    };

    const res = await anonClient.postMultipart('/api/submissions', fields, files);
    assertStatus(res, 201);
    assert.ok(res.body?.id);
  });

  it('3. Rejects submission with missing title', async () => {
    const fields = {
      ...sampleSubmissionFields,
      title: '',
      contactEmail: 'test_notitle@ptut.edu.pk'
    };
    const files = { abstractFile: [samplePdfBuffer, 'test.pdf'] };
    const res = await anonClient.postMultipart('/api/submissions', fields, files);
    assertProblemsContain(res, 'Add a title');
  });

  it('4. Rejects submission with title exceeding 20 words', async () => {
    const fields = {
      ...sampleSubmissionFields,
      title: generateTitle(25),
      contactEmail: 'test_longtitle@ptut.edu.pk'
    };
    const files = { abstractFile: [samplePdfBuffer, 'test.pdf'] };
    const res = await anonClient.postMultipart('/api/submissions', fields, files);
    assertProblemsContain(res, '20 words or fewer');
  });

  it('5. Rejects submission with abstract shorter than 200 words', async () => {
    const fields = {
      ...sampleSubmissionFields,
      abstract: generateAbstract(150),
      contactEmail: 'test_shortabs@ptut.edu.pk'
    };
    const files = { abstractFile: [samplePdfBuffer, 'test.pdf'] };
    const res = await anonClient.postMultipart('/api/submissions', fields, files);
    assertProblemsContain(res, '200–300 words');
  });

  it('6. Rejects submission with abstract longer than 300 words', async () => {
    const fields = {
      ...sampleSubmissionFields,
      abstract: generateAbstract(350),
      contactEmail: 'test_longabs@ptut.edu.pk'
    };
    const files = { abstractFile: [samplePdfBuffer, 'test.pdf'] };
    const res = await anonClient.postMultipart('/api/submissions', fields, files);
    assertProblemsContain(res, '200–300 words');
  });

  it('7. Rejects submission with fewer than 4 keywords', async () => {
    const fields = {
      ...sampleSubmissionFields,
      keywords: 'AI; Machine Learning; Deep Learning', // Only 3 keywords
      contactEmail: 'test_fewkeywords@ptut.edu.pk'
    };
    const files = { abstractFile: [samplePdfBuffer, 'test.pdf'] };
    const res = await anonClient.postMultipart('/api/submissions', fields, files);
    assertProblemsContain(res, '4–6 keywords');
  });

  it('8. Rejects submission with more than 6 keywords', async () => {
    const fields = {
      ...sampleSubmissionFields,
      keywords: 'K1; K2; K3; K4; K5; K6; K7', // 7 keywords
      contactEmail: 'test_manykeywords@ptut.edu.pk'
    };
    const files = { abstractFile: [samplePdfBuffer, 'test.pdf'] };
    const res = await anonClient.postMultipart('/api/submissions', fields, files);
    assertProblemsContain(res, '4–6 keywords');
  });

  it('9. Rejects submission with missing author list', async () => {
    const fields = {
      ...sampleSubmissionFields,
      authors: '',
      contactEmail: 'test_noauthor@ptut.edu.pk'
    };
    const files = { abstractFile: [samplePdfBuffer, 'test.pdf'] };
    const res = await anonClient.postMultipart('/api/submissions', fields, files);
    assertProblemsContain(res, 'List every author');
  });

  it('10. Rejects submission with invalid corresponding author email', async () => {
    const fields = {
      ...sampleSubmissionFields,
      contactEmail: 'invalid-email-address'
    };
    const files = { abstractFile: [samplePdfBuffer, 'test.pdf'] };
    const res = await anonClient.postMultipart('/api/submissions', fields, files);
    assertProblemsContain(res, 'working email address');
  });

  it('11. Rejects submission without file attachment', async () => {
    const fields = {
      ...sampleSubmissionFields,
      contactEmail: 'test_nofile@ptut.edu.pk'
    };
    const res = await anonClient.postMultipart('/api/submissions', fields, {});
    assertProblemsContain(res, 'Attach your initial paper');
  });

  it('12. Rejects submission without ethics and policies confirmation', async () => {
    const fields = {
      ...sampleSubmissionFields,
      originality: 'no',
      policies: 'no',
      contactEmail: 'test_nopolicy@ptut.edu.pk'
    };
    const files = { abstractFile: [samplePdfBuffer, 'test.pdf'] };
    const res = await anonClient.postMultipart('/api/submissions', fields, files);
    assertProblemsContain(res, 'ethics and similarity');
  });

  it('13. Enforces two-paper limit per presenter', async () => {
    const presenterEmail = `presenter_${crypto.randomBytes(4).toString('hex')}@ptut.edu.pk`;

    const sub1Fields = {
      ...sampleSubmissionFields,
      title: generateTitle(8),
      abstract: generateAbstract(210),
      contactEmail: presenterEmail,
      presenterEmail: presenterEmail
    };
    const files1 = { abstractFile: [samplePdfBuffer, 'p1.pdf'] };
    const res1 = await anonClient.postMultipart('/api/submissions', sub1Fields, files1);
    assertStatus(res1, 201);

    const sub2Fields = {
      ...sampleSubmissionFields,
      title: generateTitle(9),
      abstract: generateAbstract(215),
      contactEmail: presenterEmail,
      presenterEmail: presenterEmail
    };
    const files2 = { abstractFile: [samplePdfBuffer, 'p2.pdf'] };
    const res2 = await anonClient.postMultipart('/api/submissions', sub2Fields, files2);
    assertStatus(res2, 201);

    // 3rd paper with the same presenter must be rejected
    const sub3Fields = {
      ...sampleSubmissionFields,
      title: generateTitle(11),
      abstract: generateAbstract(225),
      contactEmail: presenterEmail,
      presenterEmail: presenterEmail
    };
    const files3 = { abstractFile: [samplePdfBuffer, 'p3.pdf'] };
    const res3 = await anonClient.postMultipart('/api/submissions', sub3Fields, files3);
    assertStatus(res3, 400);
    assertProblemsContain(res3, 'at most 2');
  });
});
