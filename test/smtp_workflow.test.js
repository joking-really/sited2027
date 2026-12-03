const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sited27-smtp-'));
Object.assign(process.env, {
  DATA_DIR: path.join(tmp, 'data'),
  UPLOAD_DIR: path.join(tmp, 'uploads'),
  ADMIN_PASSWORD: 'admin-smtp-password',
  SESSION_SECRET: 'smtp-workflow-test-secret',
  NODE_ENV: 'test'
});

const app = require('../server');
const C = require('../lib/conference');
const mailer = require('../lib/mailer');
const users = require('../lib/users');
const tracks = require('../lib/tracks');
const { setupTestServer } = require('./testEnv');

const testEnv = setupTestServer(app);
let base;

const docx = name => [new Blob([Buffer.from('504b0304140000000800', 'hex')]), name];
const pdf = name => [new Blob(['%PDF-1.4 test file content']), name];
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
  return {
    status: res.status,
    body: await res.json().catch(() => null),
    cookie: setCookie && setCookie.split(';')[0]
  };
}

function recipientList(mail) {
  if (Array.isArray(mail?.recipients)) return mail.recipients;
  return String(mail?.to || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
}

async function waitForCount(list, targetCount, timeoutMs = 1500) {
  const start = Date.now();
  while (list.length < targetCount) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out waiting for ${targetCount} captured emails (got ${list.length}).`);
    }
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

function splitUploadBatch(batch, authorEmail) {
  const staffMail = batch.find(m => !recipientList(m).includes(authorEmail.toLowerCase()));
  const authorMail = batch.find(m => recipientList(m).includes(authorEmail.toLowerCase()));
  assert.ok(staffMail, 'expected staff upload alert email');
  assert.ok(authorMail, 'expected author confirmation receipt email');
  return { staffMail, authorMail };
}

const SMTP_ENV_KEYS = [
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_SECURE',
  'SMTP_USER',
  'SMTP_PASS',
  'SMTP_FROM',
  'SMTP_DISABLED',
  'SMTP_TEST_MODE',
  'SMTP_OAUTH_CLIENT_ID',
  'SMTP_OAUTH_CLIENT_SECRET',
  'SMTP_OAUTH_REDIRECT_URI',
  'SMTP_OAUTH_REFRESH_TOKEN'
];

function snapshotSmtpEnv() {
  const snap = {};
  for (const key of SMTP_ENV_KEYS) {
    snap[key] = process.env[key];
  }
  return snap;
}

function restoreSmtpEnv(snap) {
  for (const key of SMTP_ENV_KEYS) {
    if (snap[key] === undefined) delete process.env[key];
    else process.env[key] = snap[key];
  }
}

describe('SMTP Mailer & End-to-End Email Notification Workflows', () => {
  let adminCookie;
  let chairAiCookie;
  let rev1Cookie;
  let rev2Cookie;
  let initialEnvSnap;

  before(async () => {
    initialEnvSnap = snapshotSmtpEnv();
    const env = await testEnv.start();
    base = env.base;

    const a = await call('POST', '/api/auth/login', {
      body: { username: 'admin', password: process.env.ADMIN_PASSWORD, requestedRole: 'admin' }
    });
    assert.equal(a.status, 200);
    adminCookie = a.cookie;

    const c = await call('POST', '/api/auth/login', {
      body: { username: 'chair_ai', password: 'chair-pass-27', requestedRole: 'track_chair' }
    });
    assert.equal(c.status, 200);
    chairAiCookie = c.cookie;

    const r1 = await call('POST', '/api/auth/login', {
      body: { username: 'reviewer1', password: 'review-one-27', requestedRole: 'reviewer' }
    });
    assert.equal(r1.status, 200);
    rev1Cookie = r1.cookie;

    const r2 = await call('POST', '/api/auth/login', {
      body: { username: 'reviewer2', password: 'review-two-27', requestedRole: 'reviewer' }
    });
    assert.equal(r2.status, 200);
    rev2Cookie = r2.cookie;
  });

  beforeEach(() => {
    mailer.resetMailer();
    restoreSmtpEnv(initialEnvSnap);
    const oauthStoreFile = path.join(process.env.DATA_DIR, 'smtp_oauth.json');
    if (fs.existsSync(oauthStoreFile)) fs.rmSync(oauthStoreFile, { force: true });
  });

  after(() => {
    mailer.resetMailer();
    restoreSmtpEnv(initialEnvSnap);
    testEnv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  describe('1. Mailer Configuration, SMTP Env Parsing & Security', () => {
    it('parses SMTP environment variables accurately and masks password in getSafeSmtpConfig()', () => {
      process.env.SMTP_HOST = 'smtp.gmail.com';
      process.env.SMTP_PORT = '465';
      process.env.SMTP_SECURE = 'true';
      process.env.SMTP_USER = 'sited@ptut.edu.pk';
      process.env.SMTP_PASS = 'super-secret-pass';
      process.env.SMTP_FROM = 'SITED 2027 <sited@ptut.edu.pk>';
      process.env.SMTP_DISABLED = 'false';

      const cfg = mailer.getSmtpConfig();
      assert.equal(cfg.host, 'smtp.gmail.com');
      assert.equal(cfg.port, 465);
      assert.equal(cfg.secure, true);
      assert.equal(cfg.user, 'sited@ptut.edu.pk');
      assert.equal(cfg.pass, 'super-secret-pass');
      assert.equal(cfg.from, 'SITED 2027 <sited@ptut.edu.pk>');
      assert.equal(cfg.disabled, false);
      assert.equal(cfg.configured, true);
      assert.equal(cfg.isTestMode, true);
      assert.equal(mailer.isSmtpConfigured(), true);

      const safeCfg = mailer.getSafeSmtpConfig();
      assert.equal(safeCfg.hasPassword, true);
      assert.equal('pass' in safeCfg, false);

      // Port 587 defaults secure=false when SMTP_SECURE is unset
      process.env.SMTP_PORT = '587';
      delete process.env.SMTP_SECURE;
      const startTlsCfg = mailer.getSmtpConfig();
      assert.equal(startTlsCfg.port, 587);
      assert.equal(startTlsCfg.secure, false);

      // SMTP_DISABLED disables configured check
      process.env.SMTP_DISABLED = 'true';
      assert.equal(mailer.isSmtpConfigured(), false);

      // .env.example exists with expected SMTP & OAuth2 keys and without real credentials
      const envExample = fs.readFileSync(path.resolve(__dirname, '..', '.env.example'), 'utf8');
      for (const key of [
        'SMTP_HOST',
        'SMTP_PORT',
        'SMTP_SECURE',
        'SMTP_USER',
        'SMTP_PASS',
        'SMTP_FROM',
        'SMTP_DISABLED',
        'SMTP_OAUTH_CLIENT_ID',
        'SMTP_OAUTH_CLIENT_SECRET',
        'SMTP_OAUTH_REDIRECT_URI',
        'SMTP_OAUTH_REFRESH_TOKEN'
      ]) {
        assert.match(envExample, new RegExp(`^${key}=`, 'm'));
      }
      assert.doesNotMatch(envExample, /cited11@ptut|GOCSPX-|747577885144-/);
    });

    it('skips real SMTP in test mode, captures via built-in test capture, and verifies mock transport', async () => {
      assert.equal(mailer.isTestEnvironment(), true);

      process.env.SMTP_HOST = 'smtp.gmail.com';
      process.env.SMTP_PORT = '465';
      process.env.SMTP_SECURE = 'true';
      process.env.SMTP_USER = 'sited@ptut.edu.pk';
      process.env.SMTP_PASS = 'secret';

      const skippedVerify = await mailer.verifySmtp();
      assert.equal(skippedVerify.ok, false);
      assert.equal(skippedVerify.skipped, true);
      assert.equal(skippedVerify.reason, 'test_mode');

      const skippedSend = await mailer.sendMail({
        to: 'recipient@example.com',
        subject: 'Should be skipped in test mode',
        text: 'No real SMTP socket opened'
      });
      assert.equal(skippedSend.ok, true);
      assert.equal(skippedSend.skipped, true);
      assert.equal(skippedSend.reason, 'test_mode');

      // Built-in capture mode
      mailer.enableTestCapture(true);
      const capRes = await mailer.sendMail({
        to: ['alpha@example.com', 'ALPHA@example.com'],
        subject: 'Capture check',
        text: 'Captured safely'
      });
      assert.equal(capRes.ok, true);
      assert.equal(capRes.captured, true);
      assert.equal(mailer.getCapturedEmails().length, 1);
      assert.deepEqual(mailer.getCapturedEmails()[0].recipients, ['alpha@example.com']);
      mailer.clearCapturedEmails();
      assert.equal(mailer.getCapturedEmails().length, 0);
      mailer.enableTestCapture(false);

      mailer.setTransport({
        verify: async () => true,
        sendMail: async () => ({ messageId: 'ok-1' })
      });
      const mockVerifyOk = await mailer.verifySmtp();
      assert.equal(mockVerifyOk.ok, true);
      assert.equal(mockVerifyOk.mocked, true);

      mailer.setTransport({
        verify: async () => {
          const err = new Error('Invalid login');
          err.code = 'EAUTH';
          err.responseCode = 535;
          throw err;
        },
        sendMail: async () => ({ messageId: 'unused' })
      });
      const mockVerifyFail = await mailer.verifySmtp();
      assert.equal(mockVerifyFail.ok, false);
      assert.equal(mockVerifyFail.mocked, true);
      assert.equal(mockVerifyFail.code, 'EAUTH');
      assert.equal(mockVerifyFail.responseCode, 535);
    });

    it('sanitizes headers and escapes untrusted HTML across templates', async () => {
      const sent = [];
      mailer.setTransport({
        sendMail: async payload => {
          sent.push(payload);
          return { messageId: `msg-${sent.length}` };
        }
      });

      const res = await mailer.notifyAuthorUpload({
        submission: {
          id: 'SITED27-XSS',
          title: 'Paper <script>alert(1)</script> Title\r\nBcc: evil@attacker.com',
          theme: C.THEMES[0],
          round: 0,
          contact: { name: '<b>Alice</b>', email: 'alice@example.com' },
          files: [{ kind: 'abstract', originalName: '<img src=x onerror=alert(1)>.docx' }]
        },
        uploadType: 'initial_abstract'
      });

      assert.equal(res.ok, true);
      assert.equal(sent.length, 1);
      assert.doesNotMatch(sent[0].subject, /[\r\n]/);
      assert.doesNotMatch(sent[0].html, /<script>|<img\s+src=x|<b>Alice<\/b>/i);
      assert.match(sent[0].html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
      assert.match(sent[0].html, /&lt;b&gt;Alice&lt;\/b&gt;/);
      assert.match(sent[0].html, /&lt;img src=x onerror=alert\(1\)&gt;\.docx/);
    });

    it('resolves admin (always including contactEmail + SMTP_USER) and track chair recipients for strings and submissions', () => {
      delete process.env.SMTP_USER;
      const admins = mailer.resolveAdminRecipients();
      assert.deepEqual(admins.emails, ['admin@ptut.edu.pk', 'sited@ptut.edu.pk']);
      assert.equal(admins.usedFallback, false);

      // Deduplicates when SMTP_USER matches contactEmail, and appends when distinct
      process.env.SMTP_USER = 'sited@ptut.edu.pk';
      assert.deepEqual(mailer.resolveAdminRecipients().emails, ['admin@ptut.edu.pk', 'sited@ptut.edu.pk']);
      process.env.SMTP_USER = 'mailer-ops@ptut.edu.pk';
      assert.deepEqual(mailer.resolveAdminRecipients().emails, [
        'admin@ptut.edu.pk',
        'sited@ptut.edu.pk',
        'mailer-ops@ptut.edu.pk'
      ]);
      delete process.env.SMTP_USER;

      // Verify usedFallback=true when no active admin user exists
      users.updateUser('admin', { active: false });
      try {
        const fallbackAdmins = mailer.resolveAdminRecipients();
        assert.deepEqual(fallbackAdmins.emails, ['sited@ptut.edu.pk']);
        assert.equal(fallbackAdmins.usedFallback, true);
      } finally {
        users.updateUser('admin', { active: true });
      }

      const aiChair = mailer.resolveTrackChairRecipients(C.THEMES[0]);
      assert.deepEqual(aiChair.emails, ['z.mushtaq@ptut.edu.pk']);

      const civilChair = mailer.resolveTrackChairRecipients('Civil Engineering, Construction & Infrastructure Technologies');
      assert.deepEqual(civilChair.emails, ['usman.rashid@ptut.edu.pk']);

      // Track with empty chairUsername matched via chair display name (like track-11 / track-12)
      const customTrack = tracks.createTrack({
        no: '15',
        title: 'Quantum Systems & Photonics',
        chairName: 'Dr. Zaigham Mushtaq',
        chairUsername: '',
        summary: 'Quantum engineering'
      });
      const resolvedByName = mailer.resolveTrackChairRecipients(customTrack.title);
      assert.deepEqual(resolvedByName.emails, ['z.mushtaq@ptut.edu.pk']);

      // Passing a full submission object (with id, title, theme, abstract) must resolve the track record, not treat submission as a track
      users.createUser({
        username: 'chair_quantum_only',
        email: 'quantum.only@ptut.edu.pk',
        password: 'chair-password-88',
        name: 'Dr. Quantum Only',
        role: 'track_chair',
        tracks: []
      });
      const trackByUsernameOnly = tracks.createTrack({
        no: '16',
        title: 'Aerospace Avionics & Propulsion',
        chairName: 'Dr. Quantum Only',
        chairUsername: 'chair_quantum_only',
        summary: 'Avionics'
      });
      const subObj = {
        id: 'SITED27-9999',
        title: 'Unrelated Paper Title',
        abstract: 'Test abstract',
        theme: trackByUsernameOnly.title
      };
      const resolvedFromSub = mailer.resolveSubmissionStaffRecipients(subObj);
      assert.equal(resolvedFromSub.track?.id, trackByUsernameOnly.id);
      assert.deepEqual(resolvedFromSub.trackChairEmails, ['quantum.only@ptut.edu.pk']);
      assert.deepEqual(resolvedFromSub.adminEmails, ['admin@ptut.edu.pk', 'sited@ptut.edu.pk']);

      // Track chair user with stale track number prefix in tracks array
      users.createUser({
        username: 'chair_energy_custom',
        email: 'energy.chair@ptut.edu.pk',
        password: 'chair-password-99',
        name: 'Dr. Energy Chair',
        role: 'track_chair',
        tracks: ['99. Energy, Environment & Sustainable Development']
      });
      const energyResolved = mailer.resolveTrackChairRecipients(C.THEMES[6]);
      assert.ok(energyResolved.emails.includes('energy.chair@ptut.edu.pk'));
    });
  });

  describe('2. Full Submission, Upload, Review & Decision Workflow Emails (Double-Blind)', () => {
    it('triggers accurate, double-blind emails (including author confirmations & sited@ptut.edu.pk) across the entire paper lifecycle', async () => {
      const sent = [];
      mailer.setTransport({
        sendMail: async payload => {
          sent.push(payload);
          return { messageId: `mock-${sent.length}` };
        }
      });

      const secretAuthorName = 'Dr. Secret Author Name';
      const secretAuthorEmail = 'secret.author@university.edu.pk';
      const secretPresenterName = 'Ms. Secret Presenter';
      const secretPresenterEmail = 'secret.presenter@university.edu.pk';
      const secretAffiliation = 'Secretive Lab of Solar Photonics, Lahore';

      // A. Author initial abstract submission -> (1) Admin (incl. sited@ptut.edu.pk) + Track 01 Chair AND (2) Author confirmation
      const subRes = await call('POST', '/api/submissions', {
        body: form({
          title: 'Deep Learning for Campus Microgrids',
          abstract: words(220),
          keywords: 'deep learning; microgrids; smart campus; forecasting',
          theme: C.THEMES[0],
          paperType: 'Original Research',
          format: 'Oral',
          mode: 'In person',
          authors: `${secretAuthorName}, ${secretAffiliation}; ${secretPresenterName}, ${secretAffiliation}`,
          country: 'Pakistan',
          region: 'local',
          student: 'no',
          contactName: secretAuthorName,
          contactEmail: secretAuthorEmail,
          presenterDifferent: 'yes',
          presenterName: secretPresenterName,
          presenterEmail: secretPresenterEmail,
          originality: 'yes',
          policies: 'yes'
        }, {
          abstractFile: docx('SecretAuthor_Abstract_File.docx')
        })
      });
      assert.equal(subRes.status, 201);
      const subId = subRes.body.id;

      await waitForCount(sent, 2);
      const { staffMail: initStaffMail, authorMail: initAuthorMail } = splitUploadBatch(sent.slice(0, 2), secretAuthorEmail);
      const initTo = recipientList(initStaffMail);
      assert.ok(initTo.includes('admin@ptut.edu.pk'));
      assert.ok(initTo.includes('sited@ptut.edu.pk'));
      assert.ok(initTo.includes('z.mushtaq@ptut.edu.pk'));
      assert.ok(!initTo.includes('usman.rashid@ptut.edu.pk'));
      assert.match(initStaffMail.text, new RegExp(subId));
      assert.match(initStaffMail.text, /Deep Learning for Campus Microgrids/);
      assert.match(initStaffMail.text, /Artificial Intelligence, Computing & Digital Technologies/);
      assert.match(initStaffMail.text, new RegExp(secretAuthorName));
      assert.match(initStaffMail.text, new RegExp(secretAuthorEmail));
      assert.match(initStaffMail.text, /SecretAuthor_Abstract_File\.docx/);

      assert.deepEqual(recipientList(initAuthorMail), [secretAuthorEmail]);
      assert.match(initAuthorMail.subject, /Submission Confirmation/i);
      assert.match(initAuthorMail.text, new RegExp(subId));
      assert.match(initAuthorMail.text, /Deep Learning for Campus Microgrids/);
      assert.match(initAuthorMail.text, /SecretAuthor_Abstract_File\.docx/);

      // B. Track Chair approves abstract -> Author receives abstract screening decision email
      const screenRes = await call('POST', `/api/staff/submissions/${subId}/screen-abstract`, {
        cookie: chairAiCookie,
        body: { action: 'approve', comments: 'Strong technical alignment with Track 01.' }
      });
      assert.equal(screenRes.status, 200);

      await waitForCount(sent, 3);
      const absMail = sent[2];
      assert.deepEqual(recipientList(absMail), [secretAuthorEmail]);
      assert.match(absMail.text, /Abstract Approved/i);
      assert.match(absMail.text, /Strong technical alignment with Track 01\./);

      // C. Author uploads Full Paper -> Staff upload alert + Author confirmation receipt
      const paperRes = await call('POST', `/api/track/${subId}/paper`, {
        body: form(
          { email: secretAuthorEmail },
          {
            paperDocx: docx('SecretAuthor_FullPaper_v1.docx'),
            paperPdf: pdf('SecretAuthor_FullPaper_v1.pdf')
          }
        )
      });
      assert.equal(paperRes.status, 200);
      assert.equal(paperRes.body.status, 'under_review');

      await waitForCount(sent, 5);
      const { staffMail: fullPaperStaffMail, authorMail: fullPaperAuthorMail } = splitUploadBatch(sent.slice(3, 5), secretAuthorEmail);
      const fpTo = recipientList(fullPaperStaffMail);
      assert.ok(fpTo.includes('admin@ptut.edu.pk'));
      assert.ok(fpTo.includes('sited@ptut.edu.pk'));
      assert.ok(fpTo.includes('z.mushtaq@ptut.edu.pk'));
      assert.match(fullPaperStaffMail.text, /Full Paper Manuscript Upload/i);
      assert.match(fullPaperStaffMail.text, /SecretAuthor_FullPaper_v1\.docx/);
      assert.match(fullPaperStaffMail.text, /SecretAuthor_FullPaper_v1\.pdf/);
      assert.doesNotMatch(fullPaperStaffMail.text, /SecretAuthor_Abstract_File\.docx/);

      assert.deepEqual(recipientList(fullPaperAuthorMail), [secretAuthorEmail]);
      assert.match(fullPaperAuthorMail.subject, /Submission Confirmation/i);
      assert.match(fullPaperAuthorMail.text, /Full Paper Manuscript Upload/i);
      assert.match(fullPaperAuthorMail.text, /SecretAuthor_FullPaper_v1\.pdf/);

      // D. Track Chair assigns reviewer1 via /assign-reviewer -> ONLY reviewer1 gets email, ZERO author PII
      const assignRes = await call('POST', `/api/staff/submissions/${subId}/assign-reviewer`, {
        cookie: chairAiCookie,
        body: {
          reviewerUsername: 'reviewer1',
          workType: 'formal_review',
          deadline: '2027-02-14',
          instructions: 'Please evaluate experimental validation and novelty.'
        }
      });
      assert.equal(assignRes.status, 200);

      await waitForCount(sent, 6);
      const assignMail1 = sent[5];
      assert.deepEqual(recipientList(assignMail1), ['m.imran@ptut.edu.pk']);
      assert.match(assignMail1.text, new RegExp(subId));
      assert.match(assignMail1.text, /Deep Learning for Campus Microgrids/);
      assert.match(assignMail1.text, /Please evaluate experimental validation and novelty\./);
      const assignCombined1 = `${assignMail1.subject}\n${assignMail1.text}\n${assignMail1.html}`;
      assert.doesNotMatch(assignCombined1, /Secret Author Name|secret\.author@|Secret Presenter|secret\.presenter@|Secretive Lab|SecretAuthor_/i);

      // E. Admin assigns ['reviewer1', 'reviewer2'] via /reviewers -> ONLY newly added reviewer2 gets email
      const assignBulkRes = await call('POST', `/api/staff/submissions/${subId}/reviewers`, {
        cookie: adminCookie,
        body: { reviewers: ['reviewer1', 'reviewer2'] }
      });
      assert.equal(assignBulkRes.status, 200);

      await waitForCount(sent, 7);
      const assignMail2 = sent[6];
      assert.deepEqual(recipientList(assignMail2), ['saima.munir@ptut.edu.pk']);
      const assignCombined2 = `${assignMail2.subject}\n${assignMail2.text}\n${assignMail2.html}`;
      assert.doesNotMatch(assignCombined2, /Secret Author Name|secret\.author@|Secret Presenter|secret\.presenter@|Secretive Lab|SecretAuthor_/i);

      // F. Reviewer1 saves a draft review -> NO email sent
      const rev1AsgRes = await call('GET', '/api/staff/reviewer/assignments', { cookie: rev1Cookie });
      const rev1Asg = rev1AsgRes.body.find(a => a.submissionId === subId);
      assert.ok(rev1Asg);

      const draftRes = await call('POST', `/api/staff/assignments/${rev1Asg.assignmentId}/review`, {
        cookie: rev1Cookie,
        body: {
          isDraft: true,
          scores: { originality: 8 },
          comments: 'Draft note'
        }
      });
      assert.equal(draftRes.status, 200);
      await new Promise(resolve => setTimeout(resolve, 40));
      assert.equal(sent.length, 7, 'draft review must not dispatch emails');

      // G. Reviewer1 & Reviewer2 submit final formal reviews -> Admin (incl. sited@ptut.edu.pk) + Track Chair emailed; Author NOT emailed yet
      const r1Final = await call('POST', `/api/staff/submissions/${subId}/reviews`, {
        cookie: rev1Cookie,
        body: {
          scores: { originality: 8, quality: 8, clarity: 9, relevance: 9, significance: 8 },
          recommendation: 'Minor revision',
          comments: 'Solid experiments, though reviewer1 (Dr. Muhammad Imran) suggests clarifying section 3.',
          strengths: 'Strong dataset and reproducible pipeline.',
          weaknesses: 'Minor notation typos in Eq. 2.',
          confidential: 'TOP_SECRET_CONFIDENTIAL_NOTE_1'
        }
      });
      assert.equal(r1Final.status, 200);

      const rev2AsgRes = await call('GET', '/api/staff/reviewer/assignments', { cookie: rev2Cookie });
      const rev2Asg = rev2AsgRes.body.find(a => a.submissionId === subId);
      assert.ok(rev2Asg);

      const r2Final = await call('POST', `/api/staff/assignments/${rev2Asg.assignmentId}/review`, {
        cookie: rev2Cookie,
        body: {
          scores: { originality: 9, quality: 8, clarity: 8, relevance: 9, significance: 8 },
          recommendation: 'Accept',
          comments: 'Well-written paper with clear practical value for smart campus energy systems.',
          strengths: 'Clear methodology.',
          weaknesses: 'Needs brief discussion on edge latency.',
          confidential: 'TOP_SECRET_CONFIDENTIAL_NOTE_2'
        }
      });
      assert.equal(r2Final.status, 200);

      await waitForCount(sent, 9);
      for (const m of sent.slice(7, 9)) {
        const to = recipientList(m);
        assert.ok(to.includes('admin@ptut.edu.pk'));
        assert.ok(to.includes('sited@ptut.edu.pk'));
        assert.ok(to.includes('z.mushtaq@ptut.edu.pk'));
        assert.ok(!to.includes(secretAuthorEmail));
      }

      // H. Track Chair moderates and approves remarks -> still no premature author decision email
      const mod1 = await call('POST', `/api/staff/submissions/${subId}/reviews/reviewer1/remarks`, {
        cookie: chairAiCookie,
        body: {
          approved: true,
          comments: 'Solid experiments; please clarify section 3 notation (checked by Dr. Muhammad Imran).'
        }
      });
      assert.equal(mod1.status, 200);

      const mod2 = await call('POST', `/api/staff/submissions/${subId}/reviews/reviewer2/remarks`, {
        cookie: chairAiCookie,
        body: { approved: true }
      });
      assert.equal(mod2.status, 200);
      await new Promise(resolve => setTimeout(resolve, 40));
      assert.equal(sent.length, 9);

      // I. Admin issues Minor Revision editorial decision -> Author receives decision + sanitized reviews, ZERO reviewer PII or confidential notes
      const decMinor = await call('POST', `/api/staff/submissions/${subId}/decision`, {
        cookie: adminCookie,
        body: {
          decision: 'minor',
          note: 'Please address the minor comments noted by reviewer1 and submit a revised manuscript.'
        }
      });
      assert.equal(decMinor.status, 200);
      assert.equal(decMinor.body.status, 'minor_revision');

      await waitForCount(sent, 10);
      const decMinorMail = sent[9];
      assert.deepEqual(recipientList(decMinorMail), [secretAuthorEmail]);
      assert.match(decMinorMail.text, /Minor Revision Requested/i);
      assert.match(decMinorMail.text, /Reviewer 1 Feedback/);
      assert.match(decMinorMail.text, /Reviewer 2 Feedback/);
      assert.match(decMinorMail.text, /clarify section 3 notation/);
      assert.match(decMinorMail.text, /Clear methodology\./);

      const decMinorCombined = `${decMinorMail.subject}\n${decMinorMail.text}\n${decMinorMail.html}`;
      assert.doesNotMatch(
        decMinorCombined,
        /reviewer1|reviewer2|Muhammad Imran|Saima Munir|m\.imran@ptut\.edu\.pk|saima\.munir@ptut\.edu\.pk|TOP_SECRET_CONFIDENTIAL_NOTE/i,
        'author decision email must never leak reviewer identities or confidential notes'
      );

      // J. Author uploads Revised Manuscript -> Staff revision alert + Author confirmation receipt
      const revUploadRes = await call('POST', `/api/track/${subId}/paper`, {
        body: form(
          { email: secretAuthorEmail },
          {
            paperDocx: docx('SecretAuthor_Revision_v2.docx'),
            paperPdf: pdf('SecretAuthor_Revision_v2.pdf'),
            response: pdf('SecretAuthor_Response_v2.pdf')
          }
        )
      });
      assert.equal(revUploadRes.status, 200);

      await waitForCount(sent, 12);
      const { staffMail: revStaffMail, authorMail: revAuthorMail } = splitUploadBatch(sent.slice(10, 12), secretAuthorEmail);
      const revTo = recipientList(revStaffMail);
      assert.ok(revTo.includes('admin@ptut.edu.pk'));
      assert.ok(revTo.includes('sited@ptut.edu.pk'));
      assert.ok(revTo.includes('z.mushtaq@ptut.edu.pk'));
      assert.match(revStaffMail.text, /Revised Manuscript Upload/i);
      assert.match(revStaffMail.text, /SecretAuthor_Revision_v2\.docx/);
      assert.match(revStaffMail.text, /SecretAuthor_Response_v2\.pdf/);

      assert.deepEqual(recipientList(revAuthorMail), [secretAuthorEmail]);
      assert.match(revAuthorMail.subject, /Submission Confirmation/i);
      assert.match(revAuthorMail.text, /Revised Manuscript Upload/i);
      assert.match(revAuthorMail.text, /SecretAuthor_Response_v2\.pdf/);

      // K. Prune reviewer1 in Round 2 before accepting, and verify historical reviewer1 identity is still scrubbed
      const pruneRes = await call('POST', `/api/staff/submissions/${subId}/reviewers`, {
        cookie: adminCookie,
        body: { reviewers: ['reviewer2'] }
      });
      assert.equal(pruneRes.status, 200);

      const decAccept = await call('POST', `/api/staff/submissions/${subId}/decision`, {
        cookie: adminCookie,
        body: { decision: 'accept', note: 'Revisions verified (following reviewer1 feedback). Accepted for presentation.', force: true }
      });
      assert.equal(decAccept.status, 200);
      assert.equal(decAccept.body.status, 'accepted');

      await waitForCount(sent, 13);
      const acceptMail = sent[12];
      assert.deepEqual(recipientList(acceptMail), [secretAuthorEmail]);
      assert.match(acceptMail.text, /Accepted/i);
      assert.doesNotMatch(`${acceptMail.text}\n${acceptMail.html}`, /reviewer1|Muhammad Imran/i);

      // L. Author uploads Camera-Ready package -> Staff alert + Author confirmation receipt
      const camUpload = await call('POST', `/api/track/${subId}/camera-ready`, {
        body: form(
          { email: secretAuthorEmail },
          {
            finalDocx: docx('FinalPaper.docx'),
            finalPdf: pdf('FinalPaper.pdf'),
            response: pdf('FinalResponse.pdf'),
            copyright: pdf('Copyright.pdf'),
            feeProof: pdf('FeeProof.pdf')
          }
        )
      });
      assert.equal(camUpload.status, 200);

      await waitForCount(sent, 15);
      const { staffMail: camStaffMail, authorMail: camAuthorMail } = splitUploadBatch(sent.slice(13, 15), secretAuthorEmail);
      const camTo = recipientList(camStaffMail);
      assert.ok(camTo.includes('admin@ptut.edu.pk'));
      assert.ok(camTo.includes('sited@ptut.edu.pk'));
      assert.ok(camTo.includes('z.mushtaq@ptut.edu.pk'));
      assert.match(camStaffMail.text, /Camera-Ready Package/i);
      assert.match(camStaffMail.text, /FinalPaper\.docx/);
      assert.match(camStaffMail.text, /FeeProof\.pdf/);

      assert.deepEqual(recipientList(camAuthorMail), [secretAuthorEmail]);
      assert.match(camAuthorMail.subject, /Submission Confirmation/i);
      assert.match(camAuthorMail.text, /Camera-Ready Package/i);
      assert.match(camAuthorMail.text, /FinalPaper\.pdf/);

      // M. Track Chair requests corrections first -> Author emailed; then re-upload (+2) + Track Chair approves -> Admins emailed
      const tcCorrections = await call('POST', `/api/staff/submissions/${subId}/camera-ready-track`, {
        cookie: chairAiCookie,
        body: { action: 'request_corrections', comments: 'Please embed all fonts in final PDF.' }
      });
      assert.equal(tcCorrections.status, 200);
      await waitForCount(sent, 16);
      assert.deepEqual(recipientList(sent[15]), [secretAuthorEmail]);
      assert.match(sent[15].text, /Please embed all fonts in final PDF\./);

      const camReupload = await call('POST', `/api/track/${subId}/camera-ready`, {
        body: form(
          { email: secretAuthorEmail },
          {
            finalDocx: docx('FinalPaper_fixed.docx'),
            finalPdf: pdf('FinalPaper_fixed.pdf'),
            response: pdf('FinalResponse_fixed.pdf'),
            copyright: pdf('Copyright_fixed.pdf'),
            feeProof: pdf('FeeProof_fixed.pdf')
          }
        )
      });
      assert.equal(camReupload.status, 200);
      await waitForCount(sent, 18);

      const tcCamApprove = await call('POST', `/api/staff/submissions/${subId}/camera-ready-track`, {
        cookie: chairAiCookie,
        body: { action: 'approve', comments: 'Formatting and template verified.' }
      });
      assert.equal(tcCamApprove.status, 200);

      await waitForCount(sent, 19);
      const tcCamMail = sent[18];
      assert.deepEqual(recipientList(tcCamMail), ['admin@ptut.edu.pk', 'sited@ptut.edu.pk']);
      assert.match(tcCamMail.text, /Formatting and template verified\./);

      // N. Admin verifies fee and confirms proceedings -> Author receives confirmation email
      const feeRes = await call('POST', `/api/staff/submissions/${subId}/fee`, {
        cookie: adminCookie,
        body: { verified: true }
      });
      assert.equal(feeRes.status, 200);

      const camConfirm = await call('POST', `/api/staff/submissions/${subId}/camera-ready`, {
        cookie: adminCookie,
        body: { action: 'confirm', note: 'See you in Lahore for SITED 2027!' }
      });
      assert.equal(camConfirm.status, 200);
      assert.equal(camConfirm.body.status, 'confirmed');

      await waitForCount(sent, 20);
      const confirmMail = sent[19];
      assert.deepEqual(recipientList(confirmMail), [secretAuthorEmail]);
      assert.match(confirmMail.text, /Confirmed for Conference Proceedings/i);
      assert.match(confirmMail.text, /See you in Lahore for SITED 2027!/);
    });

    it('notifies author on /abstract, /request-full-paper, and staff on /assignments/:id/screen via capture hook', async () => {
      const captured = [];
      mailer.setCaptureHook(payload => captured.push(payload));

      const subRes = await call('POST', '/api/submissions', {
        body: form({
          title: 'Resilient Concrete Bridges in Flood Zones',
          abstract: words(220),
          keywords: 'concrete; bridges; flood; infrastructure',
          theme: C.THEMES[4],
          paperType: 'Review',
          format: 'Poster',
          mode: 'Online',
          authors: 'Engr. Test Author, PTUT Lahore, Pakistan',
          country: 'Pakistan',
          region: 'local',
          student: 'yes',
          contactName: 'Engr. Test Author',
          contactEmail: 'civil.author@example.com',
          originality: 'yes',
          policies: 'yes'
        }, { abstractFile: docx('civil_abs.docx') })
      });
      assert.equal(subRes.status, 201);
      const id = subRes.body.id;

      await waitForCount(captured, 2);
      const { staffMail, authorMail } = splitUploadBatch(captured.slice(0, 2), 'civil.author@example.com');
      assert.ok(staffMail.recipients.includes('admin@ptut.edu.pk'));
      assert.ok(staffMail.recipients.includes('sited@ptut.edu.pk'));
      assert.ok(staffMail.recipients.includes('usman.rashid@ptut.edu.pk'));
      assert.deepEqual(authorMail.recipients, ['civil.author@example.com']);

      // Track chair / admin assigns screening_only reviewer -> reviewer receives double-blind assignment
      const assignScreen = await call('POST', `/api/staff/submissions/${id}/assign-reviewer`, {
        cookie: adminCookie,
        body: { reviewerUsername: 'reviewer2', workType: 'screening_only', instructions: 'Check scope fit.' }
      });
      assert.equal(assignScreen.status, 200);
      await waitForCount(captured, 3);
      assert.deepEqual(captured[2].recipients, ['saima.munir@ptut.edu.pk']);

      // Reviewer submits screening assessment -> admin (incl. sited@ptut.edu.pk) + civil track chair receive staff alert, NOT author
      const rev2AsgRes = await call('GET', '/api/staff/reviewer/assignments', { cookie: rev2Cookie });
      const rev2Asg = rev2AsgRes.body.find(a => a.submissionId === id);
      assert.ok(rev2Asg);

      const screenSubmit = await call('POST', `/api/staff/assignments/${rev2Asg.assignmentId}/screen`, {
        cookie: rev2Cookie,
        body: { recommendation: 'proceed', comments: 'Fits civil track scope.' }
      });
      assert.equal(screenSubmit.status, 200);
      await waitForCount(captured, 4);
      assert.ok(captured[3].recipients.includes('admin@ptut.edu.pk'));
      assert.ok(captured[3].recipients.includes('sited@ptut.edu.pk'));
      assert.ok(captured[3].recipients.includes('usman.rashid@ptut.edu.pk'));
      assert.ok(!captured[3].recipients.includes('civil.author@example.com'));
      assert.match(captured[3].text, /Preliminary Screening/i);

      // Admin requests full paper explicitly
      const reqFull = await call('POST', `/api/staff/submissions/${id}/request-full-paper`, {
        cookie: adminCookie,
        body: { deadline: '2027-02-05', comments: 'Include flood return-period tables.' }
      });
      assert.equal(reqFull.status, 200);
      await waitForCount(captured, 5);
      assert.deepEqual(captured[4].recipients, ['civil.author@example.com']);
      assert.match(captured[4].text, /2027-02-05/);
      assert.match(captured[4].text, /Include flood return-period tables\./);

      // Second submission declined via /abstract
      const sub2 = await call('POST', '/api/submissions', {
        body: form({
          title: 'Out of Scope Essay on Poetry',
          abstract: words(220),
          keywords: 'poetry; literature; art; culture',
          theme: C.THEMES[4],
          paperType: 'Review',
          format: 'Oral',
          mode: 'Online',
          authors: 'Literary Author, Lahore, Pakistan',
          country: 'Pakistan',
          region: 'local',
          student: 'no',
          contactName: 'Literary Author',
          contactEmail: 'lit.author@example.com',
          originality: 'yes',
          policies: 'yes'
        }, { abstractFile: docx('lit.docx') })
      });
      assert.equal(sub2.status, 201);
      await waitForCount(captured, 7);

      const decAbstract = await call('POST', `/api/staff/submissions/${sub2.body.id}/abstract`, {
        cookie: adminCookie,
        body: { decision: 'decline', note: 'Outside civil infrastructure scope.' }
      });
      assert.equal(decAbstract.status, 200);
      await waitForCount(captured, 8);
      assert.deepEqual(captured[7].recipients, ['lit.author@example.com']);
      assert.match(captured[7].text, /Abstract Not Accepted/i);
      assert.match(captured[7].text, /Outside civil infrastructure scope\./);
    });
  });

  describe('3. Non-Blocking Behavior & SMTP Failure Resilience', () => {
    it('never fails or blocks HTTP routes when mail transport rejects or throws synchronously', async () => {
      let attempts = 0;
      mailer.setTransport({
        sendMail: () => {
          attempts++;
          if (attempts % 2 === 1) {
            throw new Error('Synchronous transport crash');
          }
          return new Promise((_, reject) => {
            setTimeout(() => reject(new Error('Simulated SMTP ECONNREFUSED timeout')), 15);
          });
        }
      });

      const directResult = await mailer.sendMail({
        to: 'test@example.com',
        subject: 'Direct failure test',
        text: 'Hello'
      });
      assert.equal(directResult.ok, false);
      assert.equal(directResult.mocked, true);
      assert.match(directResult.error, /Synchronous transport crash/);

      const subRes = await call('POST', '/api/submissions', {
        body: form({
          title: 'Resilience Test Paper Under SMTP Outage',
          abstract: words(220),
          keywords: 'resilience; smtp; fault tolerance; testing',
          theme: C.THEMES[0],
          paperType: 'Original Research',
          format: 'Oral',
          mode: 'In person',
          authors: 'Resilient Author, PTUT, Lahore, Pakistan',
          country: 'Pakistan',
          region: 'local',
          student: 'no',
          contactName: 'Resilient Author',
          contactEmail: 'resilient.author@example.com',
          originality: 'yes',
          policies: 'yes'
        }, { abstractFile: docx('resilient.docx') })
      });
      assert.equal(subRes.status, 201, 'initial submission must succeed even when SMTP rejects');
      const id = subRes.body.id;

      const absRes = await call('POST', `/api/staff/submissions/${id}/abstract`, {
        cookie: adminCookie,
        body: { decision: 'accept', note: 'Proceed.' }
      });
      assert.equal(absRes.status, 200);

      const paperRes = await call('POST', `/api/track/${id}/paper`, {
        body: form({ email: 'resilient.author@example.com' }, { paperPdf: pdf('resilient.pdf') })
      });
      assert.equal(paperRes.status, 200, 'full paper upload must succeed even when SMTP throws');

      const assignRes = await call('POST', `/api/staff/submissions/${id}/assign-reviewer`, {
        cookie: chairAiCookie,
        body: { reviewerUsername: 'reviewer1', workType: 'formal_review' }
      });
      assert.equal(assignRes.status, 200, 'reviewer assignment must succeed even when SMTP rejects');

      const decRes = await call('POST', `/api/staff/submissions/${id}/decision`, {
        cookie: adminCookie,
        body: { decision: 'accept', note: 'Accepted despite mail outage.', force: true }
      });
      assert.equal(decRes.status, 200, 'decision must succeed even when SMTP fails');
      assert.equal(decRes.body.status, 'accepted');

      await new Promise(resolve => setTimeout(resolve, 40));
      assert.ok(attempts >= 7, 'all notification attempts ran asynchronously without breaking requests');
    });
  });

  describe('4. Gmail OAuth 2.0 (XOAUTH2) Flow, Callback Route & Admin SMTP APIs', () => {
    it('parses OAuth2 authMode, masks all OAuth secrets, and builds OAuth2 nodemailer transport', () => {
      process.env.SMTP_HOST = 'smtp.gmail.com';
      process.env.SMTP_PORT = '465';
      process.env.SMTP_SECURE = 'true';
      process.env.SMTP_USER = 'sited@ptut.edu.pk';
      delete process.env.SMTP_PASS;
      delete process.env.SMTP_OAUTH_CLIENT_ID;
      delete process.env.SMTP_OAUTH_CLIENT_SECRET;
      delete process.env.SMTP_OAUTH_REFRESH_TOKEN;

      assert.equal(mailer.getSmtpConfig().authMode, 'none');
      assert.equal(mailer.getSmtpConfig().configured, false);

      process.env.SMTP_PASS = 'pw-only';
      assert.equal(mailer.getSmtpConfig().authMode, 'password');
      assert.equal(mailer.getSmtpConfig().configured, true);

      process.env.SMTP_OAUTH_CLIENT_ID = 'client-id-test.apps.googleusercontent.com';
      process.env.SMTP_OAUTH_CLIENT_SECRET = 'secret-oauth-value';
      process.env.SMTP_OAUTH_REDIRECT_URI = 'https://sitedapp.ptut.edu.pk';
      process.env.SMTP_OAUTH_REFRESH_TOKEN = 'refresh-token-secret';

      const cfg = mailer.getSmtpConfig();
      assert.equal(cfg.authMode, 'oauth2');
      assert.equal(cfg.configured, true);

      const safe = mailer.getSafeSmtpConfig();
      assert.equal(safe.authMode, 'oauth2');
      assert.equal(safe.hasPassword, true);
      assert.equal(safe.hasOAuthClient, true);
      assert.equal(safe.hasOAuthRefreshToken, true);
      assert.equal(safe.oauthRedirectUri, 'https://sitedapp.ptut.edu.pk');
      assert.equal('pass' in safe, false);
      assert.equal('oauthClientSecret' in safe, false);
      assert.equal('oauthRefreshToken' in safe, false);
      assert.doesNotMatch(JSON.stringify(safe), /pw-only|secret-oauth-value|refresh-token-secret/);

      const transport = mailer.createSmtpTransport();
      assert.equal(transport.options.auth.type, 'OAuth2');
      assert.equal(transport.options.auth.user, 'sited@ptut.edu.pk');
      assert.equal(transport.options.auth.clientId, 'client-id-test.apps.googleusercontent.com');
      assert.equal(transport.options.auth.clientSecret, 'secret-oauth-value');
      assert.equal(transport.options.auth.refreshToken, 'refresh-token-secret');
    });

    it('enforces single-use hashed state, email verification, and isolated token persistence in handleGoogleOAuthCallback()', async () => {
      process.env.SMTP_HOST = 'smtp.gmail.com';
      process.env.SMTP_PORT = '465';
      process.env.SMTP_USER = 'sited@ptut.edu.pk';
      process.env.SMTP_OAUTH_CLIENT_ID = 'client-id-test.apps.googleusercontent.com';
      process.env.SMTP_OAUTH_CLIENT_SECRET = 'secret-oauth-value';
      process.env.SMTP_OAUTH_REDIRECT_URI = 'https://sitedapp.ptut.edu.pk';
      delete process.env.SMTP_OAUTH_REFRESH_TOKEN;

      // 1. Missing/invalid/replayed state rejected
      const noSessionRes = await mailer.handleGoogleOAuthCallback({ code: 'abc', state: 'xyz' });
      assert.equal(noSessionRes.ok, false);
      assert.equal(noSessionRes.status, 400);

      const session = mailer.createGoogleOAuthSession();
      const authUrl = new URL(session.authUrl);
      assert.equal(authUrl.origin + authUrl.pathname, 'https://accounts.google.com/o/oauth2/auth');
      assert.equal(authUrl.searchParams.get('client_id'), 'client-id-test.apps.googleusercontent.com');
      assert.equal(authUrl.searchParams.get('redirect_uri'), 'https://sitedapp.ptut.edu.pk');
      assert.equal(authUrl.searchParams.get('response_type'), 'code');
      assert.equal(authUrl.searchParams.get('access_type'), 'offline');
      assert.equal(authUrl.searchParams.get('login_hint'), 'sited@ptut.edu.pk');
      const state = authUrl.searchParams.get('state');
      assert.ok(state && state.length >= 64);

      const storePath = path.join(process.env.DATA_DIR, 'smtp_oauth.json');
      const storedPending = JSON.parse(fs.readFileSync(storePath, 'utf8'));
      assert.ok(storedPending.pendingState?.stateHash);
      assert.notEqual(storedPending.pendingState.stateHash, state);

      // Invalid state clears pendingState (single-use)
      const badStateRes = await mailer.handleGoogleOAuthCallback({ code: 'abc', state: 'wrong-state' });
      assert.equal(badStateRes.ok, false);
      assert.equal(badStateRes.status, 400);
      const replayAfterBad = await mailer.handleGoogleOAuthCallback({ code: 'abc', state });
      assert.equal(replayAfterBad.ok, false);
      assert.equal(replayAfterBad.status, 400);

      // 2. Expired state rejected
      const session2 = mailer.createGoogleOAuthSession();
      const state2 = new URL(session2.authUrl).searchParams.get('state');
      const expStore = JSON.parse(fs.readFileSync(storePath, 'utf8'));
      expStore.pendingState.expiresAt = new Date(Date.now() - 1000).toISOString();
      fs.writeFileSync(storePath, JSON.stringify(expStore));
      const expiredRes = await mailer.handleGoogleOAuthCallback({ code: 'abc', state: state2 });
      assert.equal(expiredRes.ok, false);
      assert.equal(expiredRes.status, 400);
      assert.match(expiredRes.error, /expired/i);

      // 3. Mismatched Google email rejected (403) without storing refresh token
      const session3 = mailer.createGoogleOAuthSession();
      const state3 = new URL(session3.authUrl).searchParams.get('state');
      const mismatchRes = await mailer.handleGoogleOAuthCallback(
        { code: 'good-code', state: state3 },
        {
          verify: false,
          fetchImpl: async url => {
            if (String(url).startsWith('https://oauth2.googleapis.com/token')) {
              return new Response(JSON.stringify({ access_token: 'at-1', refresh_token: 'rt-wrong' }), { status: 200 });
            }
            return new Response(JSON.stringify({ email: 'otheruser@gmail.com' }), { status: 200 });
          }
        }
      );
      assert.equal(mismatchRes.ok, false);
      assert.equal(mismatchRes.status, 403);
      const afterMismatch = JSON.parse(fs.readFileSync(storePath, 'utf8'));
      assert.equal(afterMismatch.refreshToken, undefined);

      // 4. Valid exchange stores refresh token in temp DATA_DIR, preserves on re-consent, and enables oauth2 mode
      const session4 = mailer.createGoogleOAuthSession();
      const state4 = new URL(session4.authUrl).searchParams.get('state');
      mailer.setTransport({ verify: async () => true, sendMail: async () => ({ messageId: 'ok' }) });
      const okRes = await mailer.handleGoogleOAuthCallback(
        { code: 'valid-code-1', state: state4 },
        {
          fetchImpl: async url => {
            if (String(url).startsWith('https://oauth2.googleapis.com/token')) {
              return new Response(JSON.stringify({
                access_token: 'at-valid',
                refresh_token: 'rt-persisted-1',
                scope: 'https://mail.google.com/'
              }), { status: 200 });
            }
            return new Response(JSON.stringify({ email: 'SITED@PTUT.EDU.PK' }), { status: 200 });
          }
        }
      );
      assert.equal(okRes.ok, true);
      assert.equal(okRes.status, 200);
      assert.equal(okRes.email, 'sited@ptut.edu.pk');
      assert.equal(okRes.smtpVerified, true);

      const safeAfter = mailer.getSafeSmtpConfig();
      assert.equal(safeAfter.authMode, 'oauth2');
      assert.equal(safeAfter.hasOAuthRefreshToken, true);
      assert.equal(safeAfter.oauthAuthorizedEmail, 'sited@ptut.edu.pk');
      assert.equal(mailer.getSmtpConfig().oauthRefreshToken, 'rt-persisted-1');

      // Re-consent omitting refresh_token preserves existing refreshToken for same user
      const session5 = mailer.createGoogleOAuthSession();
      const state5 = new URL(session5.authUrl).searchParams.get('state');
      const reConsentRes = await mailer.handleGoogleOAuthCallback(
        { code: 'valid-code-2', state: state5 },
        {
          verify: false,
          fetchImpl: async url => {
            if (String(url).startsWith('https://oauth2.googleapis.com/token')) {
              return new Response(JSON.stringify({ access_token: 'at-2' }), { status: 200 });
            }
            return new Response(JSON.stringify({ email: 'sited@ptut.edu.pk' }), { status: 200 });
          }
        }
      );
      assert.equal(reConsentRes.ok, true);
      assert.equal(mailer.getSmtpConfig().oauthRefreshToken, 'rt-persisted-1');
    });

    it('handles GET / OAuth2 callback route safely with Cache-Control: no-store and escaped HTML', async () => {
      process.env.SMTP_HOST = 'smtp.gmail.com';
      process.env.SMTP_PORT = '465';
      process.env.SMTP_USER = 'sited@ptut.edu.pk';
      process.env.SMTP_OAUTH_CLIENT_ID = 'client-id-test.apps.googleusercontent.com';
      process.env.SMTP_OAUTH_CLIENT_SECRET = 'secret-oauth-value';
      process.env.SMTP_OAUTH_REDIRECT_URI = 'https://sitedapp.ptut.edu.pk';

      // Test error query param XSS escaping
      const errSession = mailer.createGoogleOAuthSession();
      const errState = new URL(errSession.authUrl).searchParams.get('state');
      const errRes = await fetch(`${base}/?error=${encodeURIComponent('<script>alert(1)</script>')}&state=${encodeURIComponent(errState)}`);
      assert.equal(errRes.status, 400);
      assert.equal(errRes.headers.get('cache-control'), 'no-store');
      const errHtml = await errRes.text();
      assert.doesNotMatch(errHtml, /<script>alert\(1\)<\/script>/);
      assert.match(errHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);

      // Test successful callback via GET /?code=...&state=... with mocked fetch & mock SMTP verify
      const session = mailer.createGoogleOAuthSession();
      const state = new URL(session.authUrl).searchParams.get('state');
      mailer.setTransport({ verify: async () => true, sendMail: async () => ({}) });
      const origFetch = globalThis.fetch;
      globalThis.fetch = async (url, opts) => {
        const u = String(url);
        if (u.startsWith('https://oauth2.googleapis.com/token')) {
          return new Response(JSON.stringify({
            access_token: 'at-route',
            refresh_token: 'rt-route-secret',
            scope: 'https://mail.google.com/'
          }), { status: 200 });
        }
        if (u.startsWith('https://www.googleapis.com/oauth2/v2/userinfo')) {
          return new Response(JSON.stringify({ email: 'sited@ptut.edu.pk' }), { status: 200 });
        }
        return origFetch(url, opts);
      };

      try {
        const okRes = await origFetch(`${base}/?code=route-code&state=${encodeURIComponent(state)}`);
        assert.equal(okRes.status, 200);
        assert.equal(okRes.headers.get('cache-control'), 'no-store');
        const okHtml = await okRes.text();
        assert.match(okHtml, /Gmail OAuth2 Connected/);
        assert.match(okHtml, /Verified successfully/);
        assert.doesNotMatch(okHtml, /rt-route-secret|secret-oauth-value/);

        // Normal index and other pages remain unaffected
        const homeRes = await origFetch(`${base}/`);
        assert.equal(homeRes.status, 200);
        const submitWithCode = await origFetch(`${base}/submit?code=ignored`);
        assert.equal(submitWithCode.status, 200);
        assert.doesNotMatch(await submitWithCode.text(), /Gmail OAuth2 Connected/);
      } finally {
        globalThis.fetch = origFetch;
      }
    });

    it('restricts /api/staff/smtp/* endpoints strictly to admin and returns masked status, verify, and oauth-start', async () => {
      process.env.SMTP_HOST = 'smtp.gmail.com';
      process.env.SMTP_PORT = '465';
      process.env.SMTP_USER = 'sited@ptut.edu.pk';
      process.env.SMTP_OAUTH_CLIENT_ID = 'client-id-test.apps.googleusercontent.com';
      process.env.SMTP_OAUTH_CLIENT_SECRET = 'secret-oauth-value';
      process.env.SMTP_OAUTH_REDIRECT_URI = 'https://sitedapp.ptut.edu.pk';

      const authorLogin = await call('POST', '/api/auth/login', {
        body: { username: 'author1', password: 'author-pass-27', requestedRole: 'author' }
      });
      assert.equal(authorLogin.status, 200);

      // 401 unauthenticated
      assert.equal((await call('GET', '/api/staff/smtp/status')).status, 401);
      assert.equal((await call('POST', '/api/staff/smtp/verify')).status, 401);
      assert.equal((await call('POST', '/api/staff/smtp/oauth-start')).status, 401);

      // 403 for author, track_chair, and reviewer
      for (const nonAdminCookie of [authorLogin.cookie, chairAiCookie, rev1Cookie]) {
        assert.equal((await call('GET', '/api/staff/smtp/status', { cookie: nonAdminCookie })).status, 403);
        assert.equal((await call('POST', '/api/staff/smtp/verify', { cookie: nonAdminCookie })).status, 403);
        assert.equal((await call('POST', '/api/staff/smtp/oauth-start', { cookie: nonAdminCookie })).status, 403);
      }

      // 200 for admin
      const statusRes = await call('GET', '/api/staff/smtp/status', { cookie: adminCookie });
      assert.equal(statusRes.status, 200);
      assert.equal(statusRes.body.config.hasOAuthClient, true);
      assert.doesNotMatch(JSON.stringify(statusRes.body), /secret-oauth-value/);

      mailer.setTransport({ verify: async () => true, sendMail: async () => ({}) });
      const verifyRes = await call('POST', '/api/staff/smtp/verify', { cookie: adminCookie, body: { force: true } });
      assert.equal(verifyRes.status, 200);
      assert.equal(verifyRes.body.ok, true);
      assert.equal(verifyRes.body.mocked, true);

      const startRes = await call('POST', '/api/staff/smtp/oauth-start', { cookie: adminCookie });
      assert.equal(startRes.status, 200);
      assert.match(startRes.body.authUrl, /^https:\/\/accounts\.google\.com\/o\/oauth2\/auth\?/);
      assert.equal(startRes.body.redirectUri, 'https://sitedapp.ptut.edu.pk');
      assert.ok(startRes.body.expiresAt);
      assert.doesNotMatch(JSON.stringify(startRes.body), /secret-oauth-value/);

      // 400 when OAuth client secret is missing
      delete process.env.SMTP_OAUTH_CLIENT_SECRET;
      const badStart = await call('POST', '/api/staff/smtp/oauth-start', { cookie: adminCookie });
      assert.equal(badStart.status, 400);
    });
  });

  describe('5. Admin Dashboard Connect Gmail UI, CSP & End-to-End Browser Authorization Workflow', () => {
    function createDashboardDomHarness({ url, cookie }) {
      const elements = new Map();
      const docListeners = {};
      const locationAssignCalls = [];
      const replaceStateCalls = [];

      function makeEl(id = '', tagName = 'DIV') {
        const listeners = {};
        const attributes = {};
        const el = {
          id,
          tagName,
          hidden: false,
          disabled: false,
          value: '',
          textContent: '',
          innerHTML: '',
          className: '',
          style: { setProperty() {}, removeProperty() {} },
          dataset: {},
          children: [],
          classList: {
            add() {},
            remove() {},
            toggle() { return false; },
            contains() { return false; }
          },
          setAttribute(k, v) { attributes[k] = String(v); },
          getAttribute(k) { return attributes[k] ?? null; },
          removeAttribute(k) { delete attributes[k]; },
          addEventListener(type, fn) {
            listeners[type] = listeners[type] || [];
            listeners[type].push(fn);
          },
          removeEventListener() {},
          async dispatch(type, eventObj = {}) {
            const handlers = listeners[type] || [];
            const evt = {
              type,
              target: el,
              currentTarget: el,
              preventDefault() {},
              ...eventObj
            };
            for (const fn of handlers) {
              await fn(evt);
            }
          },
          querySelector() { return makeEl('', 'SPAN'); },
          querySelectorAll() { return []; },
          appendChild(child) { el.children.push(child); return child; },
          remove() {},
          closest() { return null; },
          scrollIntoView() {},
          focus() {},
          showModal() { el.open = true; },
          close() { el.open = false; }
        };
        if (id) elements.set(id, el);
        return el;
      }

      const dashHtml = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'dashboard.html'), 'utf8');
      for (const m of dashHtml.matchAll(/\bid="([^"]+)"/g)) {
        makeEl(m[1]);
      }
      const btnConnectGmail = elements.get('btnConnectGmail');
      btnConnectGmail.textContent = 'Connect Gmail';
      const btnVerifySmtp = elements.get('btnVerifySmtp');
      btnVerifySmtp.textContent = 'Verify SMTP Connection';
      const adminContainer = elements.get('adminContainer');
      adminContainer.hidden = true;
      const smtpNotice = elements.get('smtpSettingsNotice');
      smtpNotice.hidden = true;

      const tabButtons = [];
      for (const tabName of ['submissions', 'overview', 'users', 'tracks', 'logs', 'chatbot', 'settings']) {
        const b = makeEl(`tabBtn_${tabName}`, 'BUTTON');
        b.dataset.adminTab = tabName;
        tabButtons.push(b);
      }
      const tabViews = [];
      for (const tabName of ['submissions', 'overview', 'users', 'tracks', 'logs', 'chatbot', 'settings']) {
        const v = elements.get(`adminView_${tabName}`) || makeEl(`adminView_${tabName}`, 'SECTION');
        v.hidden = true;
        tabViews.push(v);
      }

      const parsedUrl = new URL(url);
      const trackedRequests = [];
      let inFlight = 0;
      const sandboxFetch = async (reqUrl, opts = {}) => {
        const target = String(reqUrl).startsWith('http') ? String(reqUrl) : `${base}${reqUrl}`;
        const headers = { ...(opts.headers || {}) };
        if (cookie && opts.credentials === 'same-origin') {
          headers.cookie = cookie;
        }
        trackedRequests.push({
          method: opts.method || 'GET',
          path: new URL(target).pathname,
          credentials: opts.credentials || null
        });
        inFlight++;
        try {
          return await fetch(target, { ...opts, headers });
        } finally {
          inFlight--;
        }
      };

      async function waitForIdle(timeoutMs = 2000) {
        const start = Date.now();
        while (inFlight > 0) {
          if (Date.now() - start > timeoutMs) {
            throw new Error('Timed out waiting for dashboard fetches to settle.');
          }
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        await new Promise(resolve => setTimeout(resolve, 20));
        if (inFlight > 0) return waitForIdle(timeoutMs);
      }

      const documentObj = {
        body: { dataset: { page: 'dashboard' } },
        documentElement: { classList: { contains: () => false } },
        title: '',
        getElementById(id) {
          return elements.get(id) || null;
        },
        querySelector() { return null; },
        querySelectorAll(selector) {
          if (selector === '.admin-tab-btn') return tabButtons;
          if (selector === '.admin-tab-view') return tabViews;
          return [];
        },
        createElement(tag) {
          return makeEl('', tag.toUpperCase());
        },
        addEventListener(type, fn) {
          docListeners[type] = docListeners[type] || [];
          docListeners[type].push(fn);
        }
      };

      const windowObj = {
        innerWidth: 1280,
        scrollY: 0,
        location: {
          search: parsedUrl.search,
          hash: parsedUrl.hash,
          href: parsedUrl.toString(),
          assign(nextUrl) { locationAssignCalls.push(String(nextUrl)); },
          replace(nextUrl) { locationAssignCalls.push(`replace:${nextUrl}`); }
        },
        history: {
          replaceState(_state, _title, nextUrl) { replaceStateCalls.push(String(nextUrl)); }
        },
        addEventListener() {},
        document: documentObj
      };
      windowObj.window = windowObj;
      windowObj.self = windowObj;

      const context = {
        window: windowObj,
        document: documentObj,
        location: windowObj.location,
        history: windowObj.history,
        URL,
        URLSearchParams,
        FormData,
        fetch: sandboxFetch,
        setTimeout,
        clearTimeout,
        requestAnimationFrame: fn => setTimeout(fn, 0),
        console
      };
      vm.createContext(context);

      const scriptJs = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'script.js'), 'utf8');
      const dashJs = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'dashboard.js'), 'utf8');
      vm.runInContext(scriptJs, context, { filename: 'public/script.js' });
      vm.runInContext(dashJs, context, { filename: 'public/dashboard.js' });

      return {
        elements,
        trackedRequests,
        locationAssignCalls,
        replaceStateCalls,
        async boot() {
          for (const fn of (docListeners.DOMContentLoaded || [])) {
            await fn();
          }
          await waitForIdle();
        }
      };
    }

    it('keeps strict CSP (no unsafe-inline scripts, no Cloudflare analytics loosening) and renders admin-only Connect Gmail markup', async () => {
      for (const route of ['/', '/dashboard']) {
        const res = await fetch(`${base}${route}`);
        assert.equal(res.status, 200);
        const csp = res.headers.get('content-security-policy') || '';
        const directives = Object.fromEntries(
          csp.split(';').map(part => part.trim()).filter(Boolean).map(part => {
            const [k, ...rest] = part.split(/\s+/);
            return [k, rest.join(' ')];
          })
        );
        assert.equal(directives['script-src'], "'self'");
        assert.equal(directives['connect-src'], "'self'");
        assert.doesNotMatch(csp, /cloudflareinsights\.com/i);
      }

      const dashHtml = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'dashboard.html'), 'utf8');
      assert.match(dashHtml, /<button[^>]*id="btnConnectGmail"[^>]*>Connect Gmail<\/button>/);
      assert.match(dashHtml, /id="smtpSettingsCard"/);
      assert.match(dashHtml, /id="btnVerifySmtp"/);
      assert.match(dashHtml, /id="smtpSettingsNotice"/);
      assert.match(dashHtml, /id="smtpConnectionBadge"/);
      // Button must reside inside #adminContainer -> #adminView_settings
      const adminStart = dashHtml.indexOf('id="adminContainer"');
      const settingsStart = dashHtml.indexOf('id="adminView_settings"');
      const connectBtnIdx = dashHtml.indexOf('id="btnConnectGmail"');
      const trackChairStart = dashHtml.indexOf('id="trackChairContainer"');
      assert.ok(adminStart > 0 && settingsStart > adminStart && connectBtnIdx > settingsStart && connectBtnIdx < trackChairStart);
      // CSP compliance: zero inline scripts or inline DOM event handlers
      assert.doesNotMatch(dashHtml, /<script(?![^>]*\bsrc=)[^>]*>/i);
      assert.doesNotMatch(dashHtml, /\son[a-z]+\s*=/i);

      const dashJs = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'dashboard.js'), 'utf8');
      assert.doesNotMatch(dashJs, /\balert\s*\(/);
      assert.doesNotMatch(dashJs, /oauthRefreshToken|oauthClientSecret/);
    });

    it('executes the complete browser Connect Gmail -> Google OAuth -> / callback -> dashboard status workflow', async () => {
      process.env.SMTP_HOST = 'smtp.gmail.com';
      process.env.SMTP_PORT = '465';
      process.env.SMTP_SECURE = 'true';
      process.env.SMTP_USER = 'sited@ptut.edu.pk';
      process.env.SMTP_PASS = 'placeholder-smtp-pass';
      process.env.SMTP_OAUTH_CLIENT_ID = 'client-id-e2e.apps.googleusercontent.com';
      process.env.SMTP_OAUTH_CLIENT_SECRET = 'super-secret-oauth-client-value';
      process.env.SMTP_OAUTH_REDIRECT_URI = 'https://sitedapp.ptut.edu.pk';
      delete process.env.SMTP_OAUTH_REFRESH_TOKEN;

      // 1. Non-admin session (reviewer1) must not see admin container or call SMTP endpoints
      const revHarness = createDashboardDomHarness({
        url: `${base}/dashboard?tab=settings`,
        cookie: rev1Cookie
      });
      await revHarness.boot();
      assert.equal(revHarness.elements.get('adminContainer').hidden, true);
      assert.equal(
        revHarness.trackedRequests.some(r => r.path.startsWith('/api/staff/smtp')),
        false,
        'non-admin dashboard boot must not request SMTP endpoints'
      );

      // 2. Admin loads /dashboard?tab=settings -> displays pre-OAuth SMTP status, zero secrets
      const adminHarness = createDashboardDomHarness({
        url: `${base}/dashboard?tab=settings`,
        cookie: adminCookie
      });
      await adminHarness.boot();

      assert.equal(adminHarness.elements.get('adminContainer').hidden, false);
      assert.equal(adminHarness.elements.get('adminView_settings').hidden, false);
      assert.equal(adminHarness.elements.get('smtpAuthMode').textContent, 'SMTP Password / App Password');
      assert.equal(adminHarness.elements.get('smtpAuthorizedEmail').textContent, 'Not connected');
      assert.match(adminHarness.elements.get('smtpConnectionBadge').innerHTML, /Password Auth/);
      assert.equal(
        adminHarness.trackedRequests.some(r => r.method === 'GET' && r.path === '/api/staff/smtp/status' && r.credentials === 'same-origin'),
        true
      );

      // 3. Admin clicks "Connect Gmail" -> calls POST /api/staff/smtp/oauth-start with session and redirects to authUrl
      await adminHarness.elements.get('btnConnectGmail').dispatch('click');
      const oauthStartReq = adminHarness.trackedRequests.find(
        r => r.method === 'POST' && r.path === '/api/staff/smtp/oauth-start' && r.credentials === 'same-origin'
      );
      assert.ok(oauthStartReq, 'Connect Gmail click must call POST /api/staff/smtp/oauth-start with same-origin credentials');
      assert.equal(adminHarness.locationAssignCalls.length, 1);

      const authUrl = new URL(adminHarness.locationAssignCalls[0]);
      assert.equal(authUrl.origin + authUrl.pathname, 'https://accounts.google.com/o/oauth2/auth');
      assert.equal(authUrl.searchParams.get('client_id'), 'client-id-e2e.apps.googleusercontent.com');
      assert.equal(authUrl.searchParams.get('redirect_uri'), 'https://sitedapp.ptut.edu.pk');
      assert.equal(authUrl.searchParams.get('login_hint'), 'sited@ptut.edu.pk');
      const oauthState = authUrl.searchParams.get('state');
      assert.ok(oauthState && oauthState.length >= 64);
      assert.doesNotMatch(authUrl.toString(), /super-secret-oauth-client-value|placeholder-smtp-pass/);

      // 4. Google redirects back to existing / route -> exchanges token, verifies SMTP, renders status + return link
      mailer.setTransport({ verify: async () => true, sendMail: async () => ({ messageId: 'e2e-ok' }) });
      const origFetch = globalThis.fetch;
      globalThis.fetch = async (url, opts) => {
        const u = String(url);
        if (u.startsWith('https://oauth2.googleapis.com/token')) {
          return new Response(JSON.stringify({
            access_token: 'access-tok-e2e',
            refresh_token: 'refresh-tok-secret-e2e',
            scope: 'https://mail.google.com/'
          }), { status: 200 });
        }
        if (u.startsWith('https://www.googleapis.com/oauth2/v2/userinfo')) {
          return new Response(JSON.stringify({ email: 'sited@ptut.edu.pk' }), { status: 200 });
        }
        return origFetch(url, opts);
      };

      let callbackHtml;
      try {
        const callbackRes = await origFetch(`${base}/?code=google-auth-code-e2e&state=${encodeURIComponent(oauthState)}`);
        assert.equal(callbackRes.status, 200);
        assert.equal(callbackRes.headers.get('cache-control'), 'no-store');
        const cbCsp = callbackRes.headers.get('content-security-policy') || '';
        assert.match(cbCsp, /script-src 'self'/);
        assert.doesNotMatch(cbCsp, /script-src[^;]*unsafe-inline/i);
        callbackHtml = await callbackRes.text();

        // Single-use CSRF state: replaying same code+state must fail
        const replayRes = await origFetch(`${base}/?code=google-auth-code-e2e&state=${encodeURIComponent(oauthState)}`);
        assert.equal(replayRes.status, 400);
      } finally {
        globalThis.fetch = origFetch;
      }

      assert.match(callbackHtml, /Gmail OAuth2 Connected/);
      assert.match(callbackHtml, /Verified successfully/);
      assert.match(callbackHtml, /sited@ptut\.edu\.pk/);
      assert.doesNotMatch(callbackHtml, /<script/i);
      assert.doesNotMatch(callbackHtml, /refresh-tok-secret-e2e|super-secret-oauth-client-value|placeholder-smtp-pass|google-auth-code-e2e/);

      const returnLinkMatch = callbackHtml.match(/href="(\/dashboard\?[^"]+)"/);
      assert.ok(returnLinkMatch, 'callback page must link back to /dashboard?tab=settings');
      const returnHref = returnLinkMatch[1].replace(/&amp;/g, '&');
      const returnUrlObj = new URL(`${base}${returnHref}`);
      assert.equal(returnUrlObj.searchParams.get('tab'), 'settings');
      assert.equal(returnUrlObj.searchParams.get('oauth'), 'success');
      assert.equal(returnUrlObj.searchParams.get('smtpVerified'), '1');

      // 5. Admin follows callback return link back to /dashboard -> shows success notice, cleans URL, shows live SMTP status
      const postAuthHarness = createDashboardDomHarness({
        url: returnUrlObj.toString(),
        cookie: adminCookie
      });
      await postAuthHarness.boot();

      assert.equal(postAuthHarness.elements.get('adminView_settings').hidden, false);
      assert.deepEqual(postAuthHarness.replaceStateCalls, ['/dashboard?tab=settings']);
      assert.equal(postAuthHarness.elements.get('smtpAuthMode').textContent, 'Gmail OAuth2 (XOAUTH2)');
      assert.equal(postAuthHarness.elements.get('smtpAuthorizedEmail').textContent, 'sited@ptut.edu.pk');
      assert.match(postAuthHarness.elements.get('smtpConnectionBadge').innerHTML, /Connected &amp; Verified/);
      assert.equal(postAuthHarness.elements.get('smtpSettingsNotice').hidden, false);
      assert.match(postAuthHarness.elements.get('smtpSettingsNotice').className, /notice--ok/);
      assert.match(postAuthHarness.elements.get('smtpSettingsNotice').textContent, /verified successfully/i);
      assert.equal(
        postAuthHarness.trackedRequests.some(r => r.method === 'POST' && r.path === '/api/staff/smtp/verify'),
        true
      );
      const renderedDomDump = [...postAuthHarness.elements.values()]
        .map(el => `${el.textContent} ${el.innerHTML}`)
        .join('\n');
      assert.doesNotMatch(renderedDomDump, /refresh-tok-secret-e2e|super-secret-oauth-client-value|placeholder-smtp-pass/);

      // 6. Failure callback return renders clear escaped error notice without DOM XSS
      const errReturnHarness = createDashboardDomHarness({
        url: `${base}/dashboard?tab=settings&oauth=error&oauthError=${encodeURIComponent('<img src=x onerror=alert(1)> Authorization denied')}`,
        cookie: adminCookie
      });
      await errReturnHarness.boot();

      const errNotice = errReturnHarness.elements.get('smtpSettingsNotice');
      assert.equal(errNotice.hidden, false);
      assert.match(errNotice.className, /notice--bad/);
      assert.match(errNotice.textContent, /Authorization denied/);
      assert.equal(errNotice.innerHTML, '');

      // 7. Network timeout / fetch error on GET / callback renders escaped error HTML without returning HTTP 502 to proxies
      const netMod = require('net');
      if (typeof netMod.getDefaultAutoSelectFamilyAttemptTimeout === 'function') {
        assert.ok(netMod.getDefaultAutoSelectFamilyAttemptTimeout() >= 5000);
      }
      const netErrSession = mailer.createGoogleOAuthSession();
      const netErrState = new URL(netErrSession.authUrl).searchParams.get('state');
      const prevFetch = globalThis.fetch;
      globalThis.fetch = async url => {
        if (String(url).startsWith('https://oauth2.googleapis.com/token')) {
          throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' }) });
        }
        return prevFetch(url);
      };
      try {
        const netErrRes = await prevFetch(`${base}/?code=net-fail&state=${encodeURIComponent(netErrState)}`);
        assert.equal(netErrRes.status, 400);
        assert.equal(netErrRes.headers.get('cache-control'), 'no-store');
        const netErrHtml = await netErrRes.text();
        assert.match(netErrHtml, /Gmail OAuth2 Authorization Failed/);
        assert.match(netErrHtml, /Google OAuth token request failed/);
      } finally {
        globalThis.fetch = prevFetch;
      }
    });
  });
});
