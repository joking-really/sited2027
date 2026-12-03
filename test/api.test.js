// End-to-end check of the paper lifecycle against a throwaway data folder.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cited27-'));
Object.assign(process.env, {
  DATA_DIR: path.join(tmp, 'data'),
  UPLOAD_DIR: path.join(tmp, 'uploads'),
  ADMIN_PASSWORD: 'admin-pass',
  REVIEWERS: 'reviewer1:r1-pass,reviewer2:r2-pass',
  SESSION_SECRET: 'test-secret'
});
const app = require('../server');
const C = require('../lib/conference');

const { setupTestServer } = require('./testEnv');
const testEnv = setupTestServer(app);

let base;
before(async () => {
  const env = await testEnv.start();
  base = env.base;
});
after(() => {
  testEnv.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const docx = name => [new Blob([Buffer.from('504b0304140000000800', 'hex')]), name];
const pdf = name => [new Blob(['%PDF-1.4 test file']), name];
const words = n => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');

function form(fields, files = {}) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  for (const [k, [blob, name]] of Object.entries(files)) f.append(k, blob, name);
  return f;
}

async function call(method, url, { body, cookie } = {}) {
  const headers = cookie ? { cookie } : {};
  let payload = body;
  if (body && !(body instanceof FormData)) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(base + url, { method, headers, body: payload });
  const setCookie = res.headers.get('set-cookie');
  return { status: res.status, body: await res.json().catch(() => null), cookie: setCookie && setCookie.split(';')[0] };
}

const abstract = {
  title: 'Solar Cooling for Public Schools in Lahore',
  abstract: words(220),
  keywords: 'solar cooling; schools; energy; Lahore',
  theme: C.THEMES[6],
  paperType: 'Original Research',
  format: 'Oral',
  mode: 'In person',
  authors: 'Sample Author, Department of Energy, PTUT, Lahore, Pakistan',
  country: 'Pakistan',
  region: 'local',
  student: 'no',
  contactName: 'Sample Author',
  contactEmail: 'Author@Example.com',
  originality: 'yes',
  policies: 'yes'
};

test('abstract to confirmed paper', async () => {
  let r = await call('POST', '/api/submissions', { body: form(abstract, { abstractFile: [new Blob(['MZ not a docx']), 'abstract.docx'] }) });
  assert.equal(r.status, 400, 'renamed non-docx file is rejected');

  r = await call('POST', '/api/submissions', { body: form({ ...abstract, abstract: words(50) }, { abstractFile: docx('a.docx') }) });
  assert.equal(r.status, 400);
  assert.match(r.body.problems.join(' '), /200–300 words/);

  r = await call('POST', '/api/submissions', { body: form(abstract, { abstractFile: docx('7_Author_Abstract.docx') }) });
  assert.equal(r.status, 201);
  const id = r.body.id;
  assert.match(id, /^(CITED|SITED)27-0001$/);

  r = await call('POST', '/api/track', { body: { id, email: 'someone@else.com' } });
  assert.equal(r.status, 404, 'tracking needs the matching email');
  r = await call('POST', '/api/track', { body: { id: id.toLowerCase(), email: 'author@example.com' } });
  assert.equal(r.body.status, 'abstract_review');

  r = await call('GET', '/api/staff/submissions');
  assert.equal(r.status, 401, 'staff API is locked without sign-in');
  r = await call('POST', '/api/auth/login', { body: { username: 'admin', password: 'wrong' } });
  assert.equal(r.status, 401);
  const adminLogin = await call('POST', '/api/auth/login', { body: { username: 'admin', password: 'admin-pass' } });
  const adminCookie = adminLogin.cookie;
  assert.equal(adminLogin.body.role, 'admin');

  r = await call('POST', `/api/staff/submissions/${id}/abstract`, { cookie: adminCookie, body: { decision: 'accept', note: 'Good fit for theme 7.' } });
  assert.equal(r.body.status, 'full_paper_due');

  r = await call('POST', `/api/track/${id}/paper`, { body: form({ email: 'author@example.com' }, { paperDocx: docx('7_Author_FullPaper.docx'), paperPdf: pdf('7_Author_FullPaper.pdf') }) });
  assert.equal(r.body.status, 'under_review');

  r = await call('POST', `/api/staff/submissions/${id}/reviewers`, { cookie: adminCookie, body: { reviewers: ['reviewer1', 'reviewer2'] } });
  assert.deepEqual(r.body.reviewers, ['reviewer1', 'reviewer2']);

  r = await call('POST', `/api/staff/submissions/${id}/decision`, { cookie: adminCookie, body: { decision: 'accept' } });
  assert.equal(r.status, 409, 'no decision before two reviews');

  for (const [name, pass] of [['reviewer1', 'r1-pass'], ['reviewer2', 'r2-pass']]) {
    const login = await call('POST', '/api/auth/login', { body: { username: name, password: pass } });
    const list = await call('GET', '/api/staff/submissions', { cookie: login.cookie });
    assert.equal(list.body.length, 1);
    assert.doesNotMatch(JSON.stringify(list.body), /author@example\.com|Sample Author|FullPaper/, 'reviewer view is blind');
    const file = await fetch(`${base}/api/staff/submissions/${id}/files/${list.body[0].paper.storedName}`, { headers: { cookie: login.cookie } });
    assert.match(file.headers.get('content-disposition'), /(CITED|SITED)27-0001-v1\.pdf/);
    r = await call('POST', `/api/staff/submissions/${id}/reviews`, {
      cookie: login.cookie,
      body: {
        scores: { originality: 8, quality: 7, clarity: 9, relevance: 9, significance: 7 },
        recommendation: 'Accept',
        comments: 'Clear method and useful results for school buildings in hot climates.',
        confidential: 'Strong paper.'
      }
    });
    assert.equal(r.body.average, 8);
  }

  r = await call('POST', `/api/staff/submissions/${id}/decision`, { cookie: adminCookie, body: { decision: 'accept', note: 'Premature without moderation.' } });
  assert.equal(r.status, 409, 'no decision before Track Chair approves remarks');

  for (const revName of ['reviewer1', 'reviewer2']) {
    const modRes = await call('POST', `/api/staff/submissions/${id}/reviews/${revName}/remarks`, {
      cookie: adminCookie,
      body: { approved: true }
    });
    assert.equal(modRes.status, 200);
  }

  r = await call('POST', `/api/staff/submissions/${id}/decision`, { cookie: adminCookie, body: { decision: 'accept', note: 'Well done.' } });
  assert.equal(r.body.status, 'accepted');

  r = await call('POST', '/api/track', { body: { id, email: 'author@example.com' } });
  assert.equal(r.body.reviews.length, 2);
  assert.doesNotMatch(JSON.stringify(r.body), /Strong paper|reviewer1/, 'authors never see confidential notes or reviewer names');

  r = await call('POST', `/api/track/${id}/camera-ready`, {
    body: form({ email: 'author@example.com' }, {
      finalDocx: docx('f.docx'), finalPdf: pdf('f.pdf'), response: pdf('r.pdf'), copyright: pdf('c.pdf'), feeProof: pdf('fee.pdf')
    })
  });
  assert.ok(r.body.status === 'camera_ready_check' || r.body.status === 'camera_ready_track_check');

  r = await call('POST', `/api/staff/submissions/${id}/camera-ready`, { cookie: adminCookie, body: { action: 'confirm' } });
  assert.equal(r.status, 409, 'fee must be verified first');
  await call('POST', `/api/staff/submissions/${id}/fee`, { cookie: adminCookie, body: { verified: true } });
  r = await call('POST', `/api/staff/submissions/${id}/camera-ready`, { cookie: adminCookie, body: { action: 'confirm' } });
  assert.equal(r.status, 409, 'track verification required before admin confirmation');
  const tcCamRes = await call('POST', `/api/staff/submissions/${id}/camera-ready-track`, { cookie: adminCookie, body: { action: 'approve', comments: 'Verified' } });
  assert.equal(tcCamRes.status, 200);
  r = await call('POST', `/api/staff/submissions/${id}/camera-ready`, { cookie: adminCookie, body: { action: 'confirm' } });
  assert.equal(r.body.status, 'confirmed');

  // 1 abstract + 2 paper files + 5 camera-ready files; rejected uploads must not be left behind.
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(fs.readdirSync(process.env.UPLOAD_DIR).length, 8);
});

test('a person can present at most two papers', async () => {
  const other = { ...abstract, contactEmail: 'busy@example.com' };
  for (let i = 0; i < 2; i++) {
    const r = await call('POST', '/api/submissions', { body: form(other, { abstractFile: docx('a.docx') }) });
    assert.equal(r.status, 201);
  }
  const r = await call('POST', '/api/submissions', { body: form(other, { abstractFile: docx('a.docx') }) });
  assert.equal(r.status, 400);
  assert.match(r.body.problems.join(' '), /at most 2/);
});
