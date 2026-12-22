const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sited27-track-reports-'));
Object.assign(process.env, {
  DATA_DIR: path.join(tmp, 'data'),
  UPLOAD_DIR: path.join(tmp, 'uploads'),
  SESSION_SECRET: 'test-secret'
});

const app = require('../server');
const mailer = require('../lib/mailer');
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
    body: await res.json().catch(() => null),
    cookie: setCookie ? setCookie.split(';')[0] : null
  };
}

async function createSampleSubmission(authorCookie, { theme, title, contactName, contactEmail }) {
  const form = new FormData();
  const fields = {
    ...sampleSubmissionFields,
    theme,
    title: title || sampleSubmissionFields.title,
    contactName,
    contactEmail,
    presenterName: contactName,
    presenterEmail: contactEmail
  };
  for (const [k, v] of Object.entries(fields)) {
    form.append(k, String(v));
  }
  form.append('abstractFile', new Blob([samplePdfBuffer], { type: 'application/pdf' }), 'paper.pdf');

  const res = await fetch(base + '/api/submissions', {
    method: 'POST',
    headers: { cookie: authorCookie },
    body: form
  });
  const body = await res.json();
  assert.equal(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(body)}`);
  return body.id;
}

async function uploadFullPaper(authorCookie, subId) {
  const form = new FormData();
  form.append('paperPdf', new Blob([samplePdfBuffer], { type: 'application/pdf' }), 'fullpaper.pdf');
  const res = await fetch(`${base}/api/track/${encodeURIComponent(subId)}/paper`, {
    method: 'POST',
    headers: { cookie: authorCookie },
    body: form
  });
  const body = await res.json();
  assert.equal(res.status, 200, `Expected 200 on full paper upload, got ${res.status}: ${JSON.stringify(body)}`);
  return body;
}

test('1. Dashboard HTML & JS expose Admin Track Reports & Sharing and Track Chair My Track Report UI', async () => {
  const dashHtml = await fetch(base + '/dashboard').then(r => r.text());
  assert.match(dashHtml, /\/dashboard\.js\?v=20261210/);
  assert.match(dashHtml, /data-admin-tab="reports"/);
  assert.match(dashHtml, /id="adminView_reports"/);
  assert.match(dashHtml, /id="trackReportsRows"/);
  assert.match(dashHtml, /id="trackReportModal"/);
  assert.match(dashHtml, /id="shareTrackReportModal"/);
  assert.match(dashHtml, /id="btnTcTabReport"/);
  assert.match(dashHtml, /id="tcReportPanel"/);
  assert.match(dashHtml, /id="btnTcDownloadReportPdf"/);

  const dashJs = await fetch(base + '/dashboard.js').then(r => r.text());
  assert.match(dashJs, /loadAdminTrackReports/);
  assert.match(dashJs, /openTrackReportModal/);
  assert.match(dashJs, /openShareTrackReportModal/);
  assert.match(dashJs, /loadTrackChairMyReport/);
  assert.match(dashJs, /\/api\/staff\/track-reports/);
  assert.match(dashJs, /\/api\/staff\/track-chair\/my-reports/);
  assert.doesNotMatch(dashJs, /\balert\s*\(/);
});

test('2. Dynamic Track Reports aggregate live stats, authors, papers, and review progress across workflow updates', async () => {
  const adminLogin = await callJson('POST', '/api/auth/login', { username: 'admin', password: 'cited-admin-2027' });
  const chairAiLogin = await callJson('POST', '/api/auth/login', { username: 'chair_ai', password: 'chair-pass-27' });
  const rev1Login = await callJson('POST', '/api/auth/login', { username: 'reviewer1', password: 'review-one-27' });
  const authorLogin = await callJson('POST', '/api/auth/login', { username: 'author1', password: 'author-pass-27' });
  assert.equal(adminLogin.status, 200);
  assert.equal(chairAiLogin.status, 200);
  assert.equal(rev1Login.status, 200);
  assert.equal(authorLogin.status, 200);

  const aiTheme = '1. Artificial Intelligence, Computing & Digital Technologies';
  const civilTheme = '5. Civil Engineering, Construction & Infrastructure Technologies';

  // Initial baseline report for all tracks
  const baselineRes = await callJson('GET', '/api/staff/track-reports', undefined, adminLogin.cookie);
  assert.equal(baselineRes.status, 200);
  assert.ok(Array.isArray(baselineRes.body) && baselineRes.body.length >= 10);
  const aiBefore = baselineRes.body.find(r => r.trackId === 'track-01');
  assert.ok(aiBefore);
  assert.match(aiBefore.chairName, /Zaigham Mushtaq/i);
  const basePapers = aiBefore.stats.totalPapers;

  // Create 2 distinct authors submitting to Track 01 + 1 submission to Track 05
  const aiSub1 = await createSampleSubmission(authorLogin.cookie, {
    theme: aiTheme,
    title: 'Federated Edge Learning for Campus Intrusion Detection',
    contactName: 'Dr. Bilal Ahmed',
    contactEmail: 'bilal.track01@ptut.edu.pk'
  });
  const aiSub2 = await createSampleSubmission(authorLogin.cookie, {
    theme: aiTheme,
    title: 'Explainable Transformers for Medical Imaging Triage',
    contactName: 'Engr. Ayesha Tariq',
    contactEmail: 'ayesha.track01@ptut.edu.pk'
  });
  const civilSub = await createSampleSubmission(authorLogin.cookie, {
    theme: civilTheme,
    title: 'Low-Carbon Geopolymer Concrete Bridges',
    contactName: 'Dr. Tariq Mahmood',
    contactEmail: 'tariq.civil@ptut.edu.pk'
  });
  assert.ok(aiSub1 && aiSub2 && civilSub);

  // Move aiSub1 through Full Paper -> Reviewer Assignment -> Submitted Review
  const approveRes = await callJson('POST', `/api/staff/submissions/${aiSub1}/screen-abstract`, {
    action: 'approve',
    comments: 'Proceed to full manuscript'
  }, chairAiLogin.cookie);
  assert.equal(approveRes.status, 200);

  await uploadFullPaper(authorLogin.cookie, aiSub1);

  const assignRes = await callJson('POST', `/api/staff/submissions/${aiSub1}/assign-reviewer`, {
    reviewerUsername: 'reviewer1',
    workType: 'formal_review'
  }, chairAiLogin.cookie);
  assert.equal(assignRes.status, 200);

  const revAssignmentsRes = await callJson('GET', '/api/staff/reviewer/assignments', undefined, rev1Login.cookie);
  const aiSub1Asg = (revAssignmentsRes.body || []).find(a => a.submissionId === aiSub1);
  assert.ok(aiSub1Asg && aiSub1Asg.id);

  const reviewRes = await callJson('POST', `/api/staff/assignments/${aiSub1Asg.id}/review`, {
    scores: { originality: 5, quality: 4, clarity: 5, relevance: 5, significance: 4 },
    recommendation: 'Accept',
    comments: 'Strong empirical evaluation and clear architecture suitable for conference proceedings.'
  }, rev1Login.cookie);
  assert.equal(reviewRes.status, 200);

  // Also add an extra author submissions for pagination test later and reject aiSub2
  const rejectRes = await callJson('POST', `/api/staff/submissions/${aiSub2}/abstract`, {
    decision: 'decline',
    note: 'Out of scope'
  }, adminLogin.cookie);
  assert.equal(rejectRes.status, 200);

  // Assign reviewer1 to a third paper (under_review) so we have both completed & pending reviews
  const aiSub3 = await createSampleSubmission(authorLogin.cookie, {
    theme: aiTheme,
    title: 'Adaptive Cloud Telemetry Anomaly Detection at PTUT',
    contactName: 'Dr. Bilal Ahmed',
    contactEmail: 'bilal.track01@ptut.edu.pk'
  });
  await callJson('POST', `/api/staff/submissions/${aiSub3}/screen-abstract`, { action: 'approve', comments: 'Approved' }, chairAiLogin.cookie);
  await uploadFullPaper(authorLogin.cookie, aiSub3);
  await callJson('POST', `/api/staff/submissions/${aiSub3}/assign-reviewer`, { reviewerUsername: 'reviewer1', workType: 'formal_review' }, chairAiLogin.cookie);

  // Verify live Admin report reflects every dynamic count & author/paper/reviewer detail
  const liveTrack1Res = await callJson('GET', '/api/staff/track-reports/track-01', undefined, adminLogin.cookie);
  assert.equal(liveTrack1Res.status, 200);
  const rep1 = liveTrack1Res.body;

  assert.equal(rep1.stats.totalPapers, basePapers + 3);
  assert.equal(rep1.stats.totalAuthors, 2, 'bilal.track01 & ayesha.track01 deduplicated accurately');
  assert.ok(rep1.stats.totalFullPapers >= 2);
  assert.ok(rep1.stats.underReviewPapers >= 2);
  assert.ok(rep1.stats.rejectedPapers >= 1);
  assert.ok(rep1.stats.totalReviewers >= 1);
  assert.equal(rep1.stats.completedReviews, 1);
  assert.equal(rep1.stats.pendingReviews, 1);

  assert.ok(rep1.authors.some(a => a.email === 'bilal.track01@ptut.edu.pk' && a.paperCount === 2));
  assert.ok(rep1.authors.some(a => a.email === 'ayesha.track01@ptut.edu.pk' && a.paperCount === 1));
  const sub1Row = rep1.papers.find(p => p.id === aiSub1);
  assert.ok(sub1Row);
  assert.equal(sub1Row.authorEmail, 'bilal.track01@ptut.edu.pk');
  assert.equal(sub1Row.completedReviewsCount, 1);
  assert.equal(sub1Row.reviewers[0].username, 'reviewer1');
  assert.equal(sub1Row.reviewers[0].completed, true);

  // Track Chair approves reviewer remarks & submits recommendation, then Admin accepts aiSub1
  const modRes = await callJson('POST', `/api/staff/submissions/${aiSub1}/reviews/reviewer1/remarks`, {
    approved: true
  }, chairAiLogin.cookie);
  assert.equal(modRes.status, 200);
  const recRes = await callJson('POST', `/api/staff/submissions/${aiSub1}/track-chair-recommendation`, {
    recommendation: 'Accept',
    internalComments: 'Recommended for acceptance',
    authorComments: 'Accepted cleanly'
  }, chairAiLogin.cookie);
  assert.equal(recRes.status, 200);

  const decisionRes = await callJson('POST', `/api/staff/submissions/${aiSub1}/decision`, {
    decision: 'accept',
    note: 'Accepted for SITED 2027 proceedings.'
  }, adminLogin.cookie);
  assert.equal(decisionRes.status, 200);
  const afterAcceptRes = await callJson('GET', '/api/staff/track-reports/track-01', undefined, adminLogin.cookie);
  assert.ok(afterAcceptRes.body.stats.approvedPapers >= 1);
});

test('3. Admin shares and re-shares Track Report; Track Chair sees ONLY their assigned track & cannot access other tracks', async () => {
  const adminLogin = await callJson('POST', '/api/auth/login', { username: 'admin', password: 'cited-admin-2027' });
  const chairAiLogin = await callJson('POST', '/api/auth/login', { username: 'chair_ai', password: 'chair-pass-27' });
  const chairCivilLogin = await callJson('POST', '/api/auth/login', { username: 'chair_civil', password: 'chair-pass-27' });
  const rev1Login = await callJson('POST', '/api/auth/login', { username: 'reviewer1', password: 'review-one-27' });
  const authorLogin = await callJson('POST', '/api/auth/login', { username: 'author1', password: 'author-pass-27' });

  // Authorization rejections
  assert.equal((await callJson('GET', '/api/staff/track-reports')).status, 401);
  assert.equal((await callJson('GET', '/api/staff/track-reports', undefined, chairAiLogin.cookie)).status, 403);
  assert.equal((await callJson('GET', '/api/staff/track-reports', undefined, rev1Login.cookie)).status, 403);
  assert.equal((await callJson('GET', '/api/staff/track-reports', undefined, authorLogin.cookie)).status, 403);
  assert.equal((await callJson('POST', '/api/staff/track-reports/track-01/share', { note: 'Nope' }, chairAiLogin.cookie)).status, 403);
  assert.equal((await callJson('GET', '/api/staff/track-reports/track-05', undefined, chairAiLogin.cookie)).status, 403);
  assert.equal((await callJson('GET', '/api/staff/track-reports/track-05/pdf', undefined, chairAiLogin.cookie)).status, 403);
  assert.equal((await callJson('GET', '/api/staff/track-reports/track-01', undefined, chairCivilLogin.cookie)).status, 403);
  assert.equal((await callJson('GET', '/api/staff/track-reports/track-01/pdf', undefined, chairCivilLogin.cookie)).status, 403);

  // Admin shares Track 01 report with Track Chair (chair_ai)
  mailer.clearCapturedEmails();
  const share1 = await callJson('POST', '/api/staff/track-reports/track-01/share', {
    note: 'Please expedite pending reviews before Friday.'
  }, adminLogin.cookie);
  assert.equal(share1.status, 200);
  assert.equal(share1.body.ok, true);
  assert.equal(share1.body.isUpdate, false);
  assert.equal(share1.body.share.shareCount, 1);
  assert.equal(share1.body.share.note, 'Please expedite pending reviews before Friday.');

  const shareEmails1 = mailer.getCapturedEmails();
  assert.equal(shareEmails1.length, 1);
  assert.match(String(shareEmails1[0].to), /z\.mushtaq@ptut\.edu\.pk/);
  assert.match(shareEmails1[0].text, /Please expedite pending reviews before Friday/);

  // Confirm chair_ai received notification and chair_civil did NOT
  const aiNotifs = await callJson('GET', '/api/auth/notifications', undefined, chairAiLogin.cookie);
  assert.ok(aiNotifs.body.some(n => n.title.includes('Track Report Shared')));
  const civilNotifs = await callJson('GET', '/api/auth/notifications', undefined, chairCivilLogin.cookie);
  assert.ok(!civilNotifs.body.some(n => n.title.includes('Track 01')));

  // Admin updates and re-shares Track 01 report
  mailer.clearCapturedEmails();
  const share2 = await callJson('POST', '/api/staff/track-reports/track-01/share', {
    note: 'Updated stats after new submission.'
  }, adminLogin.cookie);
  assert.equal(share2.status, 200);
  assert.equal(share2.body.isUpdate, true);
  assert.equal(share2.body.share.shareCount, 2);

  // Track Chair views My Track Report -> only Track 01, includes share details & live stats
  const myRepRes = await callJson('GET', '/api/staff/track-chair/my-reports', undefined, chairAiLogin.cookie);
  assert.equal(myRepRes.status, 200);
  assert.equal(myRepRes.body.length, 1);
  assert.equal(myRepRes.body[0].trackId, 'track-01');
  assert.equal(myRepRes.body[0].share.shareCount, 2);
  assert.equal(myRepRes.body[0].share.note, 'Updated stats after new submission.');

  // New author submission immediately updates Track Chair's live report automatically
  const beforeNewCount = myRepRes.body[0].stats.totalPapers;
  await createSampleSubmission(authorLogin.cookie, {
    theme: '1. Artificial Intelligence, Computing & Digital Technologies',
    title: 'Real-Time Graph Neural Fraud Detection',
    contactName: 'Dr. Kamran Haider',
    contactEmail: 'kamran.haider@ptut.edu.pk'
  });
  const myRepAfterRes = await callJson('GET', '/api/staff/track-chair/my-reports', undefined, chairAiLogin.cookie);
  assert.equal(myRepAfterRes.body[0].stats.totalPapers, beforeNewCount + 1);
  assert.ok(myRepAfterRes.body[0].authors.some(a => a.email === 'kamran.haider@ptut.edu.pk'));
});

test('4. Multi-page PDF export includes conference header, track chair, stats, authors, papers, and page numbers', async () => {
  const adminLogin = await callJson('POST', '/api/auth/login', { username: 'admin', password: 'cited-admin-2027' });
  const chairAiLogin = await callJson('POST', '/api/auth/login', { username: 'chair_ai', password: 'chair-pass-27' });
  const authorLogin = await callJson('POST', '/api/auth/login', { username: 'author1', password: 'author-pass-27' });

  // Add several more papers to ensure multi-page PDF pagination triggers cleanly
  for (let i = 1; i <= 5; i++) {
    await createSampleSubmission(authorLogin.cookie, {
      theme: '1. Artificial Intelligence, Computing & Digital Technologies',
      title: `Multi-Page Pagination Benchmark Paper ${i}: Distributed Edge Inference Architecture`,
      contactName: `Author Benchmark ${i}`,
      contactEmail: `bench${i}@ptut.edu.pk`
    });
  }

  for (const cookie of [adminLogin.cookie, chairAiLogin.cookie]) {
    const pdfRes = await fetch(`${base}/api/staff/track-reports/track-01/pdf`, {
      headers: { cookie }
    });
    assert.equal(pdfRes.status, 200);
    assert.match(pdfRes.headers.get('content-type') || '', /application\/pdf/);
    assert.match(pdfRes.headers.get('content-disposition') || '', /SITED2027-Track-01-Report\.pdf/);

    const buf = Buffer.from(await pdfRes.arrayBuffer());
    assert.ok(buf.subarray(0, 8).toString('latin1').startsWith('%PDF-1.4'));

    const rawPdf = buf.toString('latin1');
    const extracted = await extractTextFromFile(buf, 'report.pdf');
    const combinedText = `${rawPdf}\n${extracted}`;

    assert.match(combinedText, /SITED 2027/);
    assert.match(combinedText, /Artificial Intelligence/i);
    assert.match(combinedText, /Zaigham Mushtaq/i);
    assert.match(combinedText, /EXECUTIVE STATISTICS SUMMARY/);
    assert.match(combinedText, /AUTHORS DIRECTORY/);
    assert.match(combinedText, /SUBMITTED PAPERS & REVIEW PROGRESS/);
    assert.match(combinedText, /bench5@ptut\.edu\.pk/);
    assert.match(combinedText, /Page 1 of [2-9]/, 'PDF should span multiple pages with Page 1 of N footer');
    assert.match(combinedText, /Page 2 of [2-9]/, 'PDF should contain Page 2 of N footer');
  }
});
