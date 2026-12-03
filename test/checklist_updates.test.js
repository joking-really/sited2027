const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sited27-checklist-'));
Object.assign(process.env, {
  DATA_DIR: path.join(tmp, 'data'),
  UPLOAD_DIR: path.join(tmp, 'uploads'),
  ADMIN_PASSWORD: 'admin-pass',
  REVIEWERS: 'reviewer1:r1-pass,reviewer2:r2-pass',
  SESSION_SECRET: 'test-secret'
});

const app = require('../server');
const mailer = require('../lib/mailer');
const { setupTestServer } = require('./testEnv');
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

async function getText(urlPath) {
  const res = await fetch(base + urlPath);
  return { status: res.status, text: await res.text() };
}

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

test('Point 1: ConferAI reflects 12 conference tracks in config, client widget, and tracks fallback', async () => {
  const cfg = await callJson('GET', '/api/chatbot/config');
  assert.equal(cfg.status, 200);
  assert.ok(
    cfg.body.suggestedQuestions.includes('What are the 12 conference tracks and track chairs?'),
    'API chatbot config suggestedQuestions includes 12 conference tracks prompt'
  );
  assert.ok(
    !cfg.body.suggestedQuestions.some(q => q.includes('10 conference tracks')),
    'API chatbot config does not reference 10 conference tracks'
  );

  const js = await getText('/chatbot.js');
  assert.equal(js.status, 200);
  assert.match(js.text, /What are the 12 conference tracks and track chairs\?/);
  assert.doesNotMatch(js.text, /What are the 10 conference tracks and track chairs\?/);
});

test('Point 2: Submission stages table uses table--stages and nowrap styling', async () => {
  const page = await getText('/guidelines');
  assert.equal(page.status, 200);
  assert.match(page.text, /class="table table--stages"/);
  assert.match(page.text, /<strong>3\. Camera-ready<\/strong>/);

  const css = await getText('/style.css');
  assert.equal(css.status, 200);
  assert.match(css.text, /\.table--stages\s+th:first-child[\s\S]*white-space:\s*nowrap/);
});

test('Point 3: Submit page displays generic Theme_Surname_Abstract (.pdf / .docx) example', async () => {
  const page = await getText('/submit');
  assert.equal(page.status, 200);
  assert.match(page.text, /Theme_Surname_Abstract\.pdf/);
  assert.match(page.text, /Theme_Surname_Abstract\.docx/);
  assert.doesNotMatch(page.text, /Theme_Iqbal_Abstract/);

  const js = await getText('/submit.js');
  assert.equal(js.status, 200);
  assert.doesNotMatch(js.text, /_Abstract\.docx`/);
});

test('Point 4: Submit page displays all 4 registration fee categories', async () => {
  const page = await getText('/submit');
  assert.equal(page.status, 200);
  assert.match(page.text, /Local Author[\s\S]*PKR 5,000/);
  assert.match(page.text, /Local Student[\s\S]*PKR 2,000/);
  assert.match(page.text, /International Author[\s\S]*\$150/);
  assert.match(page.text, /International Student[\s\S]*\$100/);
});

test('Point 5: Contact Us has Send Us a Query form and POST /api/contact/query works end-to-end', async () => {
  const tracker = await getText('/tracker');
  assert.match(tracker.text, /href="\/contact#send-query"/);

  const page = await getText('/contact');
  assert.equal(page.status, 200);
  assert.match(page.text, /Send Us a Query/);
  assert.match(page.text, /id="contactQueryForm"/);
  assert.match(page.text, /name="submissionId"/);
  assert.match(page.text, /Lost Submission ID \/ Correction in Submitted Paper/);

  const bad = await callJson('POST', '/api/contact/query', {
    name: 'A',
    email: 'not-an-email',
    category: '',
    message: 'short'
  });
  assert.equal(bad.status, 400);

  mailer.clearCapturedEmails();
  const ok = await callJson('POST', '/api/contact/query', {
    name: 'Dr. Bilal Ahmed',
    email: 'bilal.ahmed@ptut.edu.pk',
    submissionId: 'SITED27-0016',
    category: 'Lost Submission ID / Correction in Submitted Paper',
    message: 'I need to update the second author affiliation on my submitted abstract.'
  });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.ok, true);
  assert.match(ok.body.id, /^QRY-/);

  // Give async mail dispatch a tick
  await new Promise(r => setTimeout(r, 30));
  const emails = mailer.getCapturedEmails();
  assert.ok(emails.length >= 2, 'Sends staff notification and sender confirmation email');

  // Unauthenticated access to queries list is forbidden
  const unauth = await callJson('GET', '/api/contact/queries');
  assert.equal(unauth.status, 403);

  // Admin can list submitted queries
  const adminLogin = await callJson('POST', '/api/auth/login', {
    username: 'admin',
    password: 'admin-pass'
  });
  assert.equal(adminLogin.status, 200);
  const queriesRes = await callJson('GET', '/api/contact/queries', undefined, adminLogin.cookie);
  assert.equal(queriesRes.status, 200);
  assert.ok(queriesRes.body.some(q => q.id === ok.body.id && q.submissionId === 'SITED27-0016'));
});

test('Point 6: Public Sign Up restricts UI to Author role only and rejects Reviewer/Track Chair signup', async () => {
  const loginPage = await getText('/login');
  assert.equal(loginPage.status, 200);
  assert.doesNotMatch(loginPage.text, /data-role="reviewer"/);
  assert.doesNotMatch(loginPage.text, /data-role="track_chair"/);
  assert.match(loginPage.text, /Create Your Author Account/);

  for (const role of ['reviewer', 'track_chair']) {
    const res = await callJson('POST', '/api/auth/register', {
      name: 'Unauthorized Applicant',
      email: `unauth_${role}@example.edu.pk`,
      role,
      affiliation: 'Test University',
      country: 'Pakistan',
      password: 'password123',
      confirmPassword: 'password123'
    });
    assert.equal(res.status, 403);
  }
});

test('Points 7, 8, 9: Committee & Contact cards align Dr. Zaigham, Dr. Nijah, and capitalize Member/ Focal Person', async () => {
  const contactPage = await getText('/contact');
  assert.equal(contactPage.status, 200);
  assert.match(contactPage.text, /Associate Professor & Chairperson of Department of Software and Computer Engineering\s+Technology/);
  assert.match(contactPage.text, /Head of Department, Architecture Engineering Technology, PTUT/);
  assert.match(contactPage.text, /Programme, review and invitation letters/);
  assert.doesNotMatch(contactPage.text, /Member\/ Focal person/);
  assert.match(contactPage.text, /Member\/ Focal Person/);

  const committeePage = await getText('/committee');
  assert.equal(committeePage.status, 200);
  assert.match(committeePage.text, /Associate Professor &amp; Chairperson of Department of Software and\s+Computer\s+Engineering Technology/);
  assert.doesNotMatch(committeePage.text, /Member\/ Focal person/);
  assert.match(committeePage.text, /Member\/ Focal Person/);
});

test('Pending Checklist Dec 1: Hero superscript, Contact card designations, bottom Query form & Admin Dashboard tab', async () => {
  const home = await getText('/');
  assert.equal(home.status, 200);
  assert.match(home.text, /<span class="hero__lead">1<sup>st<\/sup> International Conference on<\/span>/);

  const contact = await getText('/contact');
  assert.equal(contact.status, 200);
  assert.match(contact.text, /<h3>Engr\. M\. Junaid Saleem<\/h3>/);
  assert.match(contact.text, /Head of Department, Fashion Design &amp; Textiles Engineering Technology, PTUT/);
  assert.match(contact.text, /<h3>Mr\. Hafiz Muhammad Ateeq Ur Rehman<\/h3>/);
  assert.match(contact.text, /Deputy Director Academics, PTUT/);

  // Verify Send Us a Query appears after Organisers section
  const organisersIdx = contact.text.indexOf('<h2>Organisers</h2>');
  const queryIdx = contact.text.indexOf('id="send-query"');
  assert.ok(organisersIdx > 0 && queryIdx > organisersIdx, 'Send Us a Query section appears below Organisers');

  const dash = await getText('/dashboard');
  assert.equal(dash.status, 200);
  assert.match(dash.text, /data-admin-tab="queries"/);
  assert.match(dash.text, /id="adminView_queries"/);
});
