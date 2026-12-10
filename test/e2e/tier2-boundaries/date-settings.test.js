const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { setupIsolatedDataEnv } = require('../helpers/dataIsolation');
const env = setupIsolatedDataEnv();

const app = require('../../../server');
const { createTestServer } = require('../helpers/testServer');
const { ApiClient } = require('../helpers/apiClient');
const { assertStatus, assertSuccess, assertForbidden } = require('../helpers/assertions');

describe('Tier 2: Conference Settings & Date Boundaries', () => {
  let serverEnv;
  let base;
  let anonClient;
  let adminClient;
  let chairClient;
  let reviewerClient;
  let authorClient;

  before(async () => {
    serverEnv = createTestServer(app);
    const started = await serverEnv.start();
    base = started.base;
    anonClient = ApiClient.asAnonymous(base, serverEnv.fetch);
    adminClient = await ApiClient.asAdmin(base, serverEnv.fetch);
    chairClient = await ApiClient.asTrackChair(base, 'chair_ai', serverEnv.fetch);
    reviewerClient = await ApiClient.asReviewer(base, 'reviewer1', serverEnv.fetch);
    authorClient = await ApiClient.asAuthor(base, 'author1', serverEnv.fetch);
  });

  after(async () => {
    await serverEnv.close();
    env.cleanup();
  });

  it('1. GET /api/meta returns 200 with valid conference metadata', async () => {
    const res = await anonClient.get('/api/meta');
    assertStatus(res, 200);
    assert.ok(Array.isArray(res.body.themes), 'themes should be array');
    assert.ok(Array.isArray(res.body.paperTypes), 'paperTypes should be array');
    assert.ok(Array.isArray(res.body.formats), 'formats should be array');
    assert.ok(res.body.fees, 'fees should be present');
  });

  it('2. Anonymous cannot mutate conference settings (HTTP 401)', async () => {
    const res = await anonClient.put('/api/staff/conference/settings', {
      dates: { conferenceStart: '2027-03-01' }
    });
    assertStatus(res, 401);
  });

  it('3. Reviewer is forbidden from mutating conference settings (HTTP 403)', async () => {
    const res = await reviewerClient.put('/api/staff/conference/settings', {
      dates: { conferenceStart: '2027-03-01' }
    });
    assertStatus(res, 403);
  });

  it('4. Track Chair is forbidden from mutating conference settings (HTTP 403)', async () => {
    const res = await chairClient.put('/api/staff/conference/settings', {
      dates: { conferenceStart: '2027-03-01' }
    });
    assertStatus(res, 403);
  });

  it('5. Author is forbidden from mutating conference settings (HTTP 403)', async () => {
    const res = await authorClient.put('/api/staff/conference/settings', {
      dates: { conferenceStart: '2027-03-01' }
    });
    assertStatus(res, 403);
  });

  it('6. Admin conference settings access contract check', async () => {
    const res = await adminClient.get('/api/staff/conference/settings');
    assertStatus(res, 200);
    assert.ok(res.body.dates || res.body.conferenceName);
  });

  it('7. Conference settings invalid date format validation contract check', async () => {
    const invalidPayload = {
      dates: {
        abstractDeadline: 'INVALID_DATE_FORMAT_123',
        conferenceStart: 'not-a-date'
      }
    };
    const res = await adminClient.put('/api/staff/conference/settings', invalidPayload);
    assertStatus(res, 400);
  });

  it('8. Updating dates via Admin dynamically updates /api/meta and downloadable DOCX templates', async () => {
    const updateRes = await adminClient.put('/api/staff/conference/settings', {
      dates: {
        abstractDeadline: '2027-01-15',
        conferenceStart: '2027-05-10',
        conferenceEnd: '2027-05-12'
      }
    });
    assertStatus(updateRes, 200);

    const metaRes = await anonClient.get('/api/meta');
    assertStatus(metaRes, 200);
    assert.equal(metaRes.body.dates.abstractDeadline, '2027-01-15');

    const rawDocxRes = await serverEnv.fetch(`${base}/downloads/SITED2027_Abstract_Template.docx`);
    assert.equal(rawDocxRes.status, 200);
    const buf = Buffer.from(await rawDocxRes.arrayBuffer());
    const AdmZip = require('adm-zip');
    const zip = new AdmZip(buf);
    const docXml = zip.readAsText('word/document.xml').replace(/<[^>]+>/g, ' ');
    assert.ok(docXml.includes('15 January 2027'), 'DOCX template should dynamically contain updated abstract deadline');
    assert.ok(docXml.includes('10–12 May 2027'), 'DOCX template should dynamically contain updated conference date range');
  });
});
