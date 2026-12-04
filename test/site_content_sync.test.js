const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sited27-sitecontent-'));
Object.assign(process.env, {
  DATA_DIR: path.join(tmp, 'data'),
  UPLOAD_DIR: path.join(tmp, 'uploads'),
  SESSION_SECRET: 'test-secret'
});

const app = require('../server');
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

test('Unified site_content.json permissions, full-site editing, bidirectional sync, and AI KB update', async () => {
  const dashHtml = await fetch(base + '/dashboard').then(r => r.text());
  assert.match(dashHtml, /data-admin-tab="content"/);
  assert.match(dashHtml, /id="adminView_content"/);
  assert.match(dashHtml, /id="siteContentForm"/);
  assert.match(dashHtml, /id="scRawJsonTextarea"/);

  const dashJs = await fetch(base + '/dashboard.js').then(r => r.text());
  assert.match(dashJs, /initSiteContentAdmin/);
  assert.doesNotMatch(dashJs, /\balert\s*\(/);

  // Access control
  assert.equal((await callJson('GET', '/api/staff/site-content')).status, 401);
  const authorLogin = await callJson('POST', '/api/auth/login', { username: 'author1', password: 'author-pass-27' });
  assert.equal((await callJson('PUT', '/api/staff/site-content', { general: { conferenceName: 'X' } }, authorLogin.cookie)).status, 403);

  const adminLogin = await callJson('POST', '/api/auth/login', { username: 'admin', password: 'cited-admin-2027' });
  const adminCookie = adminLogin.cookie;

  // 1. Master data file is created and contains all sections + tracks + committee
  const initialRes = await callJson('GET', '/api/staff/site-content', undefined, adminCookie);
  assert.equal(initialRes.status, 200);
  for (const key of ['general', 'dates', 'fees', 'home', 'guidelines', 'venue', 'contact', 'tracks', 'committee']) {
    assert.ok(initialRes.body[key], `site_content.json has section "${key}"`);
  }
  assert.ok(fs.existsSync(path.join(tmp, 'data', 'site_content.json')));

  // 2. Edit every major section via Admin API and verify synchronization across pages, APIs, and ConferAI
  const updateRes = await callJson('PUT', '/api/staff/site-content', {
    general: {
      conferenceName: 'SITED 2028',
      acronym: 'SITED 2028',
      fullTitle: '2nd International Conference on Smart Innovation',
      shortLocation: 'PTUT Main Campus',
      footerCopyright: '© 2028 PTUT Research Portal.'
    },
    dates: {
      abstractDeadline: '2027-11-15',
      earlyBird: '2028-01-20',
      conferenceStart: '2028-03-10',
      conferenceEnd: '2028-03-11',
      deadlineNote: 'All deadlines close at 23:59 PKT sharp.'
    },
    fees: {
      categories: {
        'local-author': { label: 'Local author', amount: 'PKR 6,500' },
        'local-student': { label: 'Local student', amount: 'PKR 2,500' },
        'international-author': { label: 'International author', amount: 'US $180' },
        'international-student': { label: 'International student', amount: 'US $120' }
      },
      registrationNotes: ['Register by %%SHORT_EARLY_BIRD%% for discounted rate.']
    },
    home: {
      aboutHeading: 'About SITED 2028',
      aboutParagraphs: ['Custom home overview paragraph for testing synchronization.'],
      contributionsList: ['Original Research papers', 'Review articles', 'Industry whitepapers']
    },
    guidelines: {
      heroTitle: 'Author Guidelines 2028',
      abstractRules: ['250 words target paragraph'],
      fullPaperSpecs: [{ label: 'Page Limit', value: '8 pages maximum' }],
      reviewPolicy: ['Double-blind review by 3 reviewers'],
      checklist: ['Verify anonymized PDF']
    },
    venue: {
      heroLocation: 'Lahore Innovation Hub',
      weatherTemp: '22–30°C',
      hostName: 'PTUT Innovation Auditorium',
      hostAddress: 'Block 1, Township, Lahore 54770',
      accommodations: [{ name: 'Grand Sapphire Hotel', details: 'Near PTUT Campus' }],
      sights: [{ name: 'Lahore Heritage Fort', description: 'Historic landmark' }]
    },
    contact: {
      email: 'desk2028@ptut.edu.pk',
      phoneDisplay: '+92 42 1111 2222',
      organisers: [
        {
          name: 'Prof. Dr. Synchronized Chair',
          role: 'General Chair',
          affiliation: 'PTUT Lahore',
          email: 'chair2028@ptut.edu.pk'
        }
      ],
      querySectionTitle: 'Contact Help Desk'
    }
  }, adminCookie);
  assert.equal(updateRes.status, 200);
  assert.equal(updateRes.body.ok, true);

  // Verify /api/meta & /api/conference/settings synced
  const metaRes = await callJson('GET', '/api/meta');
  assert.equal(metaRes.status, 200);
  assert.equal(metaRes.body.fees['local-author'].amount, 'PKR 6,500');
  assert.equal(metaRes.body.dates.abstractDeadline, '2027-11-15');
  assert.equal(metaRes.body.settings.conferenceName, 'SITED 2028');
  assert.equal(metaRes.body.settings.contactEmail, 'desk2028@ptut.edu.pk');

  // Verify Home page
  const homeHtml = await fetch(base + '/').then(r => r.text());
  assert.match(homeHtml, /SITED 2028/);
  assert.match(homeHtml, /About SITED 2028/);
  assert.match(homeHtml, /Custom home overview paragraph for testing synchronization/);
  assert.match(homeHtml, /PKR 6,500/);
  assert.match(homeHtml, /© 2028 PTUT Research Portal/);

  // Verify Dates & Fees page
  const dfHtml = await fetch(base + '/dates-fees').then(r => r.text());
  assert.match(dfHtml, /All deadlines close at 23:59 PKT sharp/);
  assert.match(dfHtml, /PKR 6,500/);
  assert.match(dfHtml, /Register by <strong>20 Jan 2028<\/strong>|Register by 20 Jan 2028/);

  // Verify Guidelines page
  const glHtml = await fetch(base + '/guidelines').then(r => r.text());
  assert.match(glHtml, /Author Guidelines 2028/);
  assert.match(glHtml, /8 pages maximum/);
  assert.match(glHtml, /Verify anonymized PDF/);

  // Verify Venue page
  const vnHtml = await fetch(base + '/venue').then(r => r.text());
  assert.match(vnHtml, /PTUT Innovation Auditorium/);
  assert.match(vnHtml, /Grand Sapphire Hotel/);
  assert.match(vnHtml, /Lahore Heritage Fort/);

  // Verify Contact page + Footer
  const ctHtml = await fetch(base + '/contact').then(r => r.text());
  assert.match(ctHtml, /desk2028@ptut\.edu\.pk/);
  assert.match(ctHtml, /\+92 42 1111 2222/);
  assert.match(ctHtml, /Prof\. Dr\. Synchronized Chair/);
  assert.match(ctHtml, /Contact Help Desk/);

  // Verify Submit page fees sidebar
  const subHtml = await fetch(base + '/submit').then(r => r.text());
  assert.match(subHtml, /PKR 6,500/);

  // Verify ConferAI knowledge base reindexed with new fee & email
  const chatRes = await callJson('POST', '/api/chatbot/message', {
    message: 'What is the registration fee for a local author?'
  });
  assert.equal(chatRes.status, 200);
  assert.match(chatRes.body.reply, /6,500/);

  // 3. Reverse sync: updating /api/staff/conference/settings or /api/staff/committee updates site_content.json
  const settingsUpd = await callJson('PUT', '/api/staff/conference/settings', {
    conferenceName: 'SITED 2029'
  }, adminCookie);
  assert.equal(settingsUpd.status, 200);

  const cmAdd = await callJson('POST', '/api/staff/committee', {
    name: 'Dr. Sync Test Member',
    badge: 'Treasurer'
  }, adminCookie);
  assert.equal(cmAdd.status, 201);

  const afterReverseSync = await callJson('GET', '/api/staff/site-content', undefined, adminCookie);
  assert.equal(afterReverseSync.body.general.conferenceName, 'SITED 2029');
  assert.ok(afterReverseSync.body.committee.some(m => m.name === 'Dr. Sync Test Member'));

  // 4. Reset restores official defaults
  const resetRes = await callJson('POST', '/api/staff/site-content/reset', undefined, adminCookie);
  assert.equal(resetRes.status, 200);
  assert.equal(resetRes.body.content.general.conferenceName, 'SITED 2027');
  assert.equal(resetRes.body.content.fees.categories['local-author'].amount, 'PKR 5,000');

  // 5. Admin SMTP Config persistence & test-email endpoint
  assert.equal((await callJson('PUT', '/api/staff/smtp/config', { host: 'smtp.gmail.com' }, authorLogin.cookie)).status, 403);
  const badPort = await callJson('PUT', '/api/staff/smtp/config', { port: 99999 }, adminCookie);
  assert.equal(badPort.status, 400);

  const smtpUpd = await callJson('PUT', '/api/staff/smtp/config', {
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    user: 'mailer-test@ptut.edu.pk',
    pass: 'app-pass-1234',
    from: 'SITED 2027 <mailer-test@ptut.edu.pk>',
    verify: false
  }, adminCookie);
  assert.equal(smtpUpd.status, 200);
  assert.equal(smtpUpd.body.config.configured, true);
  assert.equal(smtpUpd.body.config.hasPassword, true);
  assert.equal(smtpUpd.body.config.pass, undefined);
  assert.equal(smtpUpd.body.config.user, 'mailer-test@ptut.edu.pk');

  const mailer = require('../lib/mailer');
  mailer.enableTestCapture();
  mailer.clearCapturedEmails();
  const testEmailRes = await callJson('POST', '/api/staff/smtp/test-email', { to: 'recipient@ptut.edu.pk' }, adminCookie);
  assert.equal(testEmailRes.status, 200);
  assert.equal(testEmailRes.body.ok, true);
  assert.ok(mailer.getCapturedEmails().some(m => m.to.includes('recipient@ptut.edu.pk')));
  mailer.resetMailer();
});
