const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const { setupIsolatedDataEnv } = require('../helpers/dataIsolation');
const env = setupIsolatedDataEnv();

const app = require('../../../server');
const { createTestServer } = require('../helpers/testServer');
const { ApiClient } = require('../helpers/apiClient');
const {
  generateWords,
  generateTitle,
  samplePdfBuffer,
  sampleSubmissionFields
} = require('../helpers/fixtures');
const { assertStatus, assertSuccess, assertProblemsContain } = require('../helpers/assertions');

describe('Tier 2: Submission Exact Boundaries & File Limits', () => {
  let serverEnv;
  let base;
  let anonClient;

  before(async () => {
    serverEnv = createTestServer(app);
    const started = await serverEnv.start();
    base = started.base;
    anonClient = ApiClient.asAnonymous(base, serverEnv.fetch);
  });

  after(async () => {
    await serverEnv.close();
    env.cleanup();
  });

  it('1. Exact Lower Boundary - 199 words abstract is REJECTED', async () => {
    const text199 = generateWords(199);
    assert.equal(text199.split(/\s+/).length, 199);

    const fields = {
      ...sampleSubmissionFields,
      title: 'Valid Ten Word Title Boundary Test Number One A B C',
      abstract: text199,
      contactEmail: 'bva199@ptut.edu.pk'
    };
    const files = { abstractFile: [samplePdfBuffer, 'paper.pdf'] };
    const res = await anonClient.postMultipart('/api/submissions', fields, files);
    assertProblemsContain(res, '200–300 words');
  });

  it('2. Exact Lower Boundary - 200 words abstract is ACCEPTED', async () => {
    const text200 = generateWords(200);
    assert.equal(text200.split(/\s+/).length, 200);

    const fields = {
      ...sampleSubmissionFields,
      title: 'Valid Ten Word Title Boundary Test Number Two A B C',
      abstract: text200,
      contactEmail: 'bva200@ptut.edu.pk'
    };
    const files = { abstractFile: [samplePdfBuffer, 'paper.pdf'] };
    const res = await anonClient.postMultipart('/api/submissions', fields, files);
    assertStatus(res, 201);
  });

  it('3. Exact Upper Boundary - 300 words abstract is ACCEPTED', async () => {
    const text300 = generateWords(300);
    assert.equal(text300.split(/\s+/).length, 300);

    const fields = {
      ...sampleSubmissionFields,
      title: 'Valid Ten Word Title Boundary Test Number Three A B C',
      abstract: text300,
      contactEmail: 'bva300@ptut.edu.pk'
    };
    const files = { abstractFile: [samplePdfBuffer, 'paper.pdf'] };
    const res = await anonClient.postMultipart('/api/submissions', fields, files);
    assertStatus(res, 201);
  });

  it('4. Exact Upper Boundary - 301 words abstract is REJECTED', async () => {
    const text301 = generateWords(301);
    assert.equal(text301.split(/\s+/).length, 301);

    const fields = {
      ...sampleSubmissionFields,
      title: 'Valid Ten Word Title Boundary Test Number Four A B C',
      abstract: text301,
      contactEmail: 'bva301@ptut.edu.pk'
    };
    const files = { abstractFile: [samplePdfBuffer, 'paper.pdf'] };
    const res = await anonClient.postMultipart('/api/submissions', fields, files);
    assertProblemsContain(res, '200–300 words');
  });

  it('5. Exact Title Upper Boundary - 20 words title is ACCEPTED', async () => {
    const title20 = generateWords(20);
    assert.equal(title20.split(/\s+/).length, 20);

    const fields = {
      ...sampleSubmissionFields,
      title: title20,
      abstract: generateWords(250),
      contactEmail: 'bvatitle20@ptut.edu.pk'
    };
    const files = { abstractFile: [samplePdfBuffer, 'paper.pdf'] };
    const res = await anonClient.postMultipart('/api/submissions', fields, files);
    assertStatus(res, 201);
  });

  it('6. Exact Title Upper Boundary - 21 words title is REJECTED', async () => {
    const title21 = generateWords(21);
    assert.equal(title21.split(/\s+/).length, 21);

    const fields = {
      ...sampleSubmissionFields,
      title: title21,
      abstract: generateWords(250),
      contactEmail: 'bvatitle21@ptut.edu.pk'
    };
    const files = { abstractFile: [samplePdfBuffer, 'paper.pdf'] };
    const res = await anonClient.postMultipart('/api/submissions', fields, files);
    assertProblemsContain(res, '20 words or fewer');
  });

  it('7. Rejects unsupported file extension: .exe executable', async () => {
    const fields = {
      ...sampleSubmissionFields,
      title: 'Unsupported File Test Title',
      abstract: generateWords(220),
      contactEmail: 'bvaexe@ptut.edu.pk'
    };
    const files = { abstractFile: [Buffer.from('MZ...dummy exe'), 'virus.exe', 'application/x-msdownload'] };
    const res = await anonClient.postMultipart('/api/submissions', fields, files);
    assertStatus(res, 400);
    assert.ok(String(res.body?.error || '').toLowerCase().includes('.pdf or .docx'));
  });

  it('8. Rejects unsupported file extension: .txt plain text', async () => {
    const fields = {
      ...sampleSubmissionFields,
      title: 'Unsupported Text File Test',
      abstract: generateWords(220),
      contactEmail: 'bvatxt@ptut.edu.pk'
    };
    const files = { abstractFile: [Buffer.from('plain text manuscript'), 'manuscript.txt', 'text/plain'] };
    const res = await anonClient.postMultipart('/api/submissions', fields, files);
    assertStatus(res, 400);
    assert.ok(String(res.body?.error || '').toLowerCase().includes('.pdf or .docx'));
  });
});
