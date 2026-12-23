// Regression & integration suite for Multi-Track Chair, Export All Tracks (PDF & XLSX), Track 12/13 separation, and Scalability.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const AdmZip = require('adm-zip');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sited27-scale-mt-'));
Object.assign(process.env, {
  DATA_DIR: path.join(tmp, 'data'),
  UPLOAD_DIR: path.join(tmp, 'uploads'),
  SESSION_SECRET: 'test-secret-scalability'
});

const app = require('../server');
const mailer = require('../lib/mailer');
const { safeWriteJsonSync, readJsonCachedSync, invalidateJsonCache } = require('../lib/fsSafe');
const { extractTextFromFile } = require('../lib/ai/textExtractor');
const { setupTestServer } = require('./testEnv');
const { samplePdfBuffer, sampleSubmissionFields } = require('./e2e/helpers/fixtures');

const testEnv = setupTestServer(app);
let base;

before(async () => {
  const env = await testEnv.start();
  base = env.base;
  mailer.enableTestCapture();
  mailer.clearCapturedEmails();
});

after(() => {
  mailer.resetMailer();
  testEnv.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function callJson(method, urlPath, body, cookie) {
  const headers = { 'content-type': 'application/json' };
  if (cookie) headers.cookie = cookie;
  const res = await fetch(base + urlPath, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const setCookie = res.headers.get('set-cookie');
  return {
    status: res.status,
    headers: res.headers,
    body: await res.json().catch(() => null),
    cookie: setCookie ? setCookie.split(';')[0] : null
  };
}

async function callBinary(urlPath, cookie) {
  const res = await fetch(base + urlPath, {
    headers: cookie ? { cookie } : {}
  });
  const ab = await res.arrayBuffer();
  return {
    status: res.status,
    headers: res.headers,
    buffer: Buffer.from(ab)
  };
}

async function createSampleSubmission(authorCookie, { title, theme, contactEmail }) {
  const form = new FormData();
  const fields = {
    ...sampleSubmissionFields,
    theme,
    title,
    contactName: 'Dr. Test Author',
    contactEmail,
    presenterName: 'Dr. Test Author',
    presenterEmail: contactEmail
  };
  for (const [k, v] of Object.entries(fields)) {
    form.append(k, String(v));
  }
  form.append('abstractFile', new Blob([samplePdfBuffer], { type: 'application/pdf' }), 'paper.pdf');
  const res = await fetch(base + '/api/submissions', {
    method: 'POST',
    headers: authorCookie ? { cookie: authorCookie } : {},
    body: form
  });
  const body = await res.json();
  assert.equal(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(body)}`);
  return body;
}

test('1. Multi-Track Chair same email (no duplicate account) & bidirectional sync', async () => {
  const adminLogin = await callJson('POST', '/api/auth/login', {
    username: 'admin',
    password: 'cited-admin-2027'
  });
  assert.equal(adminLogin.status, 200);
  const adminCookie = adminLogin.cookie;

  const tracksRes = await callJson('GET', '/api/staff/tracks', undefined, adminCookie);
  assert.equal(tracksRes.status, 200);
  assert.ok(tracksRes.body.length >= 4);
  const [t1, t2, t3, t4] = tracksRes.body;

  // Create single Track Chair account with one email assigned 3 tracks
  const created = await callJson('POST', '/api/staff/users', {
    username: 'zaigham',
    name: 'Dr. Zaigham',
    email: 'zaigham@ptut.edu.pk',
    password: 'chair-pass-2027',
    role: 'track_chair',
    trackIds: [t1.id, t2.id, t3.id]
  }, adminCookie);
  assert.equal(created.status, 201);
  assert.equal(created.body.trackIds.length, 3);
  assert.equal(created.body.tracks.length, 3);

  // Creating another account with same email is rejected (no duplicate email accounts)
  const dup = await callJson('POST', '/api/staff/users', {
    username: 'zaigham_dup',
    name: 'Dr. Zaigham Duplicate',
    email: 'zaigham@ptut.edu.pk',
    password: 'chair-pass-2027',
    role: 'track_chair',
    trackIds: [t4.id]
  }, adminCookie);
  assert.ok([400, 409].includes(dup.status));

  // Tracks list reflects Dr. Zaigham on t1, t2, t3 (not t4)
  const afterTracks = await callJson('GET', '/api/staff/tracks', undefined, adminCookie);
  const getById = id => afterTracks.body.find(t => t.id === id);
  assert.ok((getById(t1.id).chairUsernames || []).includes('zaigham'));
  assert.ok((getById(t2.id).chairUsernames || []).includes('zaigham'));
  assert.ok((getById(t3.id).chairUsernames || []).includes('zaigham'));
  assert.ok(!(getById(t4.id).chairUsernames || []).includes('zaigham'));

  // Remove 1 track via PUT /users/:username/tracks without deleting user account
  const removed = await callJson('PUT', '/api/staff/users/zaigham/tracks', {
    mode: 'remove',
    trackIds: [t2.id]
  }, adminCookie);
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.body.trackIds, [t1.id, t3.id]);

  const afterRemoveTracks = await callJson('GET', '/api/staff/tracks', undefined, adminCookie);
  assert.ok(!((afterRemoveTracks.body.find(t => t.id === t2.id).chairUsernames || []).includes('zaigham')));
  assert.ok((afterRemoveTracks.body.find(t => t.id === t1.id).chairUsernames || []).includes('zaigham'));

  // Re-add track 2 back
  const readded = await callJson('PUT', '/api/staff/users/zaigham/tracks', {
    mode: 'add',
    trackIds: [t2.id]
  }, adminCookie);
  assert.equal(readded.status, 200);
  assert.equal(readded.body.trackIds.length, 3);
});

test('2. Multi-Track Chair centralized vs individual workspace & strict unassigned isolation', async () => {
  const adminLogin = await callJson('POST', '/api/auth/login', {
    username: 'admin',
    password: 'cited-admin-2027'
  });
  const adminCookie = adminLogin.cookie;
  const authorLogin = await callJson('POST', '/api/auth/login', {
    username: 'author1',
    password: 'author-pass-27'
  });
  assert.equal(authorLogin.status, 200);

  const tracksRes = await callJson('GET', '/api/staff/tracks', undefined, adminCookie);
  const [t1, t2, , t4] = tracksRes.body;

  const s1 = await createSampleSubmission(authorLogin.cookie, {
    title: 'Track 1 Paper Alpha',
    theme: t1.title,
    contactEmail: 'a1@ptut.edu.pk'
  });
  const s2 = await createSampleSubmission(authorLogin.cookie, {
    title: '=SUM(A1:A2) Track 2 Paper Beta',
    theme: t2.title,
    contactEmail: 'a2@ptut.edu.pk'
  });
  const s4 = await createSampleSubmission(authorLogin.cookie, {
    title: 'Track 4 Restricted Paper',
    theme: t4.title,
    contactEmail: 'a4@ptut.edu.pk'
  });

  const chairLogin = await callJson('POST', '/api/auth/login', {
    username: 'zaigham',
    password: 'chair-pass-2027'
  });
  assert.equal(chairLogin.status, 200);
  const chairCookie = chairLogin.cookie;

  // Consolidated workspace submissions include t1 & t2, exclude t4
  const wsAll = await callJson('GET', '/api/staff/track-chair/submissions', undefined, chairCookie);
  assert.equal(wsAll.status, 200);
  const wsIds = wsAll.body.map(s => s.id);
  assert.ok(wsIds.includes(s1.id));
  assert.ok(wsIds.includes(s2.id));
  assert.ok(!wsIds.includes(s4.id));

  // Individual assigned track filter
  const wsOne = await callJson('GET', `/api/staff/track-chair/submissions?trackId=${encodeURIComponent(t2.id)}`, undefined, chairCookie);
  assert.equal(wsOne.status, 200);
  assert.ok(wsOne.body.some(s => s.id === s2.id));
  assert.ok(!wsOne.body.some(s => s.id === s1.id));

  // Accessing unassigned track is forbidden (403)
  const wsForbidden = await callJson('GET', `/api/staff/track-chair/submissions?trackId=${encodeURIComponent(t4.id)}`, undefined, chairCookie);
  assert.equal(wsForbidden.status, 403);
  const repForbidden = await callJson('GET', `/api/staff/track-reports/${encodeURIComponent(t4.id)}/xlsx`, undefined, chairCookie);
  assert.equal(repForbidden.status, 403);

  // Admin-only Export All Tracks endpoints reject non-admin users (403)
  const allPdfForbidden = await callBinary('/api/staff/track-reports/all/pdf', chairCookie);
  assert.equal(allPdfForbidden.status, 403);
  const allXlsxForbidden = await callBinary('/api/staff/track-reports/all/xlsx', chairCookie);
  assert.equal(allXlsxForbidden.status, 403);

  // Backward compatible array from my-reports & consolidated view
  const myReps = await callJson('GET', '/api/staff/track-chair/my-reports', undefined, chairCookie);
  assert.equal(myReps.status, 200);
  assert.ok(Array.isArray(myReps.body));
  assert.equal(myReps.body.length, 3);

  const consolidated = await callJson('GET', '/api/staff/track-chair/consolidated-report', undefined, chairCookie);
  assert.equal(consolidated.status, 200);
  assert.equal(consolidated.body.scope, 'assigned');
  assert.equal(consolidated.body.tracks.length, 3);
  assert.ok(consolidated.body.papers.some(p => p.id === s1.id && p.trackTitle === t1.title));
  assert.ok(!consolidated.body.papers.some(p => p.id === s4.id));
});

test('3. Export All Tracks PDF & Excel (.xlsx), separate per-track sheets, formula-injection safety, & bulk sharing', async () => {
  const adminLogin = await callJson('POST', '/api/auth/login', {
    username: 'admin',
    password: 'cited-admin-2027'
  });
  const adminCookie = adminLogin.cookie;
  const tracksRes = await callJson('GET', '/api/staff/tracks', undefined, adminCookie);
  const allTracks = tracksRes.body;
  const [t1, t2] = allTracks;

  // Consolidated filtered summary
  const summaryRes = await callJson('GET', `/api/staff/reports/summary?trackIds=${encodeURIComponent(`${t1.id},${t2.id}`)}`, undefined, adminCookie);
  assert.equal(summaryRes.status, 200);
  assert.equal(summaryRes.body.tracks.length, 2);

  // Admin Export All Tracks Excel (.xlsx)
  const allXlsxRes = await callBinary('/api/staff/track-reports/all/xlsx', adminCookie);
  assert.equal(allXlsxRes.status, 200);
  assert.match(allXlsxRes.headers.get('content-type') || '', /spreadsheetml\.sheet/);
  assert.match(allXlsxRes.headers.get('content-disposition') || '', /SITED2027-All-Tracks-Report\.xlsx/);

  const zip = new AdmZip(allXlsxRes.buffer);
  const workbookXml = zip.readAsText('xl/workbook.xml');
  const summaryXml = zip.readAsText('xl/worksheets/sheet1.xml');
  const submissionsXml = zip.readAsText('xl/worksheets/sheet2.xml');

  // Must include consolidated summary, detailed track-wise data, and separate sheets for individual tracks
  assert.ok(workbookXml.includes('Executive Summary'));
  assert.ok(workbookXml.includes('Submitted Papers'));
  assert.ok(workbookXml.includes('Authors Directory'));
  assert.ok(workbookXml.includes('Reviewers Workload'));
  const sheetCount = (workbookXml.match(/<sheet /g) || []).length;
  assert.equal(sheetCount, 4 + allTracks.length, 'Expected 4 consolidated sheets plus 1 separate sheet per track');

  // Every conference track must be represented in Executive Summary
  for (const tr of allTracks) {
    assert.ok(summaryXml.includes(tr.title.replace(/&/g, '&amp;')), `Missing track in Excel summary: ${tr.title}`);
  }
  assert.ok(submissionsXml.includes('&apos;=SUM(A1:A2) Track 2 Paper Beta'), 'Expected leading = formula to be neutralized');

  // Admin Export All Tracks PDF
  const allPdfRes = await callBinary('/api/staff/track-reports/all/pdf', adminCookie);
  assert.equal(allPdfRes.status, 200);
  assert.match(allPdfRes.headers.get('content-disposition') || '', /SITED2027-All-Tracks-Report\.pdf/);
  assert.equal(allPdfRes.buffer.subarray(0, 5).toString('utf8'), '%PDF-');
  const extracted = await extractTextFromFile(allPdfRes.buffer, 'all_tracks.pdf');
  const pdfText = `${allPdfRes.buffer.toString('latin1')}\n${extracted}`;
  assert.match(pdfText, /ALL CONFERENCE TRACKS CONSOLIDATED REPORT/i);
  assert.match(pdfText, /EXECUTIVE CONSOLIDATED SUMMARY/i);
  assert.match(pdfText, /TRACK-BY-TRACK BREAKDOWN/i);
  assert.match(pdfText, /Pending:\s*\d+/);
  assert.match(pdfText, /Under Review:\s*\d+/);
  assert.match(pdfText, /Accepted:\s*\d+/);
  assert.match(pdfText, /Rejected:\s*\d+/);
  assert.match(pdfText, /Completed Reviews:\s*\d+/);
  assert.match(pdfText, /Pending Reviews:\s*\d+/);
  assert.doesNotMatch(pdfText, /Status \(P\/R\/A\/X\)/);
  assert.doesNotMatch(pdfText, /\bdone \/ \d+ pend\b/);
  for (const tr of allTracks) {
    assert.ok(pdfText.includes(tr.title.slice(0, 18)), `Missing track in All Tracks PDF: ${tr.title}`);
  }

  // Bulk Share Reports
  const bulkShare = await callJson('POST', '/api/staff/track-reports/share-bulk', {
    trackIds: [t1.id, t2.id],
    note: 'Consolidated mid-conference review target.'
  }, adminCookie);
  assert.equal(bulkShare.status, 200);
  assert.equal(bulkShare.body.sharedCount, 2);
});

test('4. Opt-in pagination, forgot-password token hiding, concurrent JSON write safety, & UI wiring', async () => {
  const adminLogin = await callJson('POST', '/api/auth/login', {
    username: 'admin',
    password: 'cited-admin-2027'
  });
  const adminCookie = adminLogin.cookie;

  // Unpaginated remains plain array; paginated returns envelope
  const unpaginatedUsers = await callJson('GET', '/api/staff/users', undefined, adminCookie);
  assert.equal(unpaginatedUsers.status, 200);
  assert.ok(Array.isArray(unpaginatedUsers.body));

  const paginatedUsers = await callJson('GET', '/api/staff/users?page=1&limit=2', undefined, adminCookie);
  assert.equal(paginatedUsers.status, 200);
  assert.equal(paginatedUsers.body.page, 1);
  assert.equal(paginatedUsers.body.limit, 2);
  assert.equal(paginatedUsers.body.items.length, 2);
  assert.ok(paginatedUsers.body.total >= unpaginatedUsers.body.length);

  const paginatedSubs = await callJson('GET', '/api/staff/submissions?page=1&limit=2', undefined, adminCookie);
  assert.equal(paginatedSubs.status, 200);
  assert.ok(Array.isArray(paginatedSubs.body.items));
  assert.ok(paginatedSubs.body.items.length <= 2);

  const paginatedLogs = await callJson('GET', '/api/staff/activity-logs?page=1&limit=2', undefined, adminCookie);
  assert.equal(paginatedLogs.status, 200);
  assert.ok(Array.isArray(paginatedLogs.body.items));

  const paginatedQueries = await callJson('GET', '/api/contact/queries?page=1&limit=2', undefined, adminCookie);
  assert.equal(paginatedQueries.status, 200);
  assert.ok(Array.isArray(paginatedQueries.body.items));

  // Forgot-password must never leak token in HTTP JSON
  const forgot = await callJson('POST', '/api/auth/forgot-password', { email: 'zaigham@ptut.edu.pk' });
  assert.equal(forgot.status, 200);
  assert.equal(forgot.body.token, undefined);

  // Concurrent safeWriteJsonSync stress check
  const stressFile = path.join(tmp, 'data', 'stress_test.json');
  await Promise.all(
    Array.from({ length: 12 }, (_, idx) =>
      Promise.resolve().then(() => safeWriteJsonSync(stressFile, { seq: idx, ok: true }))
    )
  );
  invalidateJsonCache(stressFile);
  const finalObj = readJsonCachedSync(stressFile, null);
  assert.equal(finalObj.ok, true);

  // UI HTML/JS checks including Export All Tracks controls
  const dashHtml = await fetch(base + '/dashboard').then(r => r.text());
  assert.match(dashHtml, /id="btnExportAllTracksPdf"/);
  assert.match(dashHtml, /id="btnExportAllTracksXlsx"/);
  assert.match(dashHtml, /\/api\/staff\/track-reports\/all\/pdf/);
  assert.match(dashHtml, /\/api\/staff\/track-reports\/all\/xlsx/);
  assert.match(dashHtml, /id="tcScopeSelect"/);
  assert.match(dashHtml, /id="btnExportConsolidatedXlsx"/);
  assert.match(dashHtml, /id="btnTcDownloadReportXlsx"/);
  assert.match(dashHtml, /id="consolidatedReportModal"/);
  assert.match(dashHtml, /id="resetPasswordModal"/);

  const dashJs = await fetch(base + '/dashboard.js').then(r => r.text());
  assert.doesNotMatch(dashJs, /prompt\s*\(/);
});

test('5. Adding 12th and 13th tracks keeps IDs, numbers, counts, updates, and exports strictly separate', async () => {
  const adminLogin = await callJson('POST', '/api/auth/login', {
    username: 'admin',
    password: 'cited-admin-2027'
  });
  assert.equal(adminLogin.status, 200);
  const adminCookie = adminLogin.cookie;
  const authorLogin = await callJson('POST', '/api/auth/login', {
    username: 'author1',
    password: 'author-pass-27'
  });
  assert.equal(authorLogin.status, 200);

  // Ensure tracks 11 and 12 ("Others") exist first
  const t11 = await callJson('POST', '/api/staff/tracks', {
    no: '11',
    title: 'Special Track 11',
    chair: 'Dr. Eleven'
  }, adminCookie);
  assert.equal(t11.status, 201);

  const t12 = await callJson('POST', '/api/staff/tracks', {
    no: '12',
    title: 'Others',
    chair: 'Dr. Twelve'
  }, adminCookie);
  assert.equal(t12.status, 201);
  assert.equal(t12.body.no, '12');

  // Attempting to create 13th track with duplicate Track No 12 is rejected (409) instead of mixing 12th & 13th
  const dupNoRes = await callJson('POST', '/api/staff/tracks', {
    no: '12',
    title: 'Duplicate Twelve Attempt',
    chair: 'Dr. Conflict'
  }, adminCookie);
  assert.equal(dupNoRes.status, 409);

  // Creating 13th track without explicit no (or with 13) creates distinct track-13 / no 13 even with "Other" in title
  const t13 = await callJson('POST', '/api/staff/tracks', {
    title: 'Biomedical & Other Emerging Technologies',
    chair: 'Dr. Thirteen'
  }, adminCookie);
  assert.equal(t13.status, 201);
  assert.equal(t13.body.no, '13');
  assert.notEqual(t13.body.id, t12.body.id);

  // Submit 1 paper to Track 13 ("Others" should NOT match it)
  await createSampleSubmission(authorLogin.cookie, {
    title: 'Dedicated Track 13 Paper',
    theme: t13.body.title,
    contactEmail: 't13author@ptut.edu.pk'
  });

  // Update Track 13 and verify Track 12 ("Others") remains untouched
  const upd13 = await callJson('PUT', `/api/staff/tracks/${encodeURIComponent(t13.body.id)}`, {
    chair: 'Dr. Thirteen Updated'
  }, adminCookie);
  assert.equal(upd13.status, 200);
  assert.equal(upd13.body.chair, 'Dr. Thirteen Updated');

  const allTracksRes = await callJson('GET', '/api/staff/tracks', undefined, adminCookie);
  const track12After = allTracksRes.body.find(t => t.id === t12.body.id);
  const track13After = allTracksRes.body.find(t => t.id === t13.body.id);
  assert.equal(track12After.title, 'Others');
  assert.equal(track12After.chair, 'Dr. Twelve');
  assert.equal(track12After.submissionCount, 0);
  assert.equal(track13After.no, '13');
  assert.equal(track13After.chair, 'Dr. Thirteen Updated');
  assert.equal(track13After.submissionCount, 1);
});
