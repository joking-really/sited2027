const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const AdmZip = require('adm-zip');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sited27-m4-'));
const tempDataDir = path.join(tmp, 'data');
const tempUploadDir = path.join(tmp, 'uploads');
fs.mkdirSync(tempDataDir, { recursive: true });
fs.mkdirSync(tempUploadDir, { recursive: true });

// Copy seed data files so existing users/tracks are isolated cleanly
const srcDataDir = path.resolve(__dirname, '..', 'data');
for (const file of fs.readdirSync(srcDataDir)) {
  const srcPath = path.join(srcDataDir, file);
  if (fs.statSync(srcPath).isFile()) {
    fs.copyFileSync(srcPath, path.join(tempDataDir, file));
  }
}

Object.assign(process.env, {
  DATA_DIR: tempDataDir,
  UPLOAD_DIR: tempUploadDir,
  ADMIN_PASSWORD: 'cited-admin-2027',
  SESSION_SECRET: 'test-m4-secret',
  NODE_ENV: 'test'
});

const app = require('../server');
const { setupTestServer } = require('./testEnv');
const { generateBlindPdf, wrapText, redactAuthorInfo } = require('../lib/pdfGenerator');
const conferenceSettings = require('../lib/conferenceSettings');
const store = require('../lib/store');
const knowledgeBase = require('../lib/ai/knowledgeBase');

const testEnv = setupTestServer(app);
let base;

async function req(method, url, { body, cookie } = {}) {
  const headers = cookie ? { cookie } : {};
  let payload = body;
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${base}${url}`, { method, headers, body: payload });
  const setCookie = res.headers.get('set-cookie');
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json')
    ? await res.json().catch(() => null)
    : await res.text().catch(() => '');
  return {
    status: res.status,
    headers: res.headers,
    body: data,
    cookie: setCookie ? setCookie.split(';')[0] : null
  };
}

function buildValidDocxBuffer(authorName = 'Dr. Secret Author') {
  const zip = new AdmZip();
  zip.addFile('[Content_Types].xml', Buffer.from(
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/contenttypes">' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
    '</Types>'
  ));
  zip.addFile('docProps/core.xml', Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>${authorName}</dc:creator><cp:lastModifiedBy>${authorName}</cp:lastModifiedBy></cp:coreProperties>`
  ));
  zip.addFile('word/document.xml', Buffer.from(
    '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Double-blind manuscript content for SITED 2027.</w:t></w:r></w:p></w:body></w:document>'
  ));
  return zip.toBuffer();
}

describe('Milestone 4: UI, Downloads, Branding & Dynamic Conference Configuration', () => {
  let adminCookie;
  let chairCookie;
  let reviewerCookie;
  let authorCookie;

  before(async () => {
    const started = await testEnv.start();
    base = started.base;

    const a = await req('POST', '/api/auth/login', { body: { username: 'admin', password: process.env.ADMIN_PASSWORD } });
    assert.equal(a.status, 200);
    adminCookie = a.cookie;

    const c = await req('POST', '/api/auth/login', { body: { username: 'chair_ai', password: 'chair-pass-27' } });
    assert.equal(c.status, 200);
    chairCookie = c.cookie;

    const r = await req('POST', '/api/auth/login', { body: { username: 'reviewer1', password: 'review-one-27' } });
    assert.equal(r.status, 200);
    reviewerCookie = r.cookie;

    const u = await req('POST', '/api/auth/login', { body: { username: 'author1', password: 'author-pass-27' } });
    assert.equal(u.status, 200);
    authorCookie = u.cookie;
  });

  after(() => {
    testEnv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  describe('Feature 16: Responsive Author Login/Signup Popup UI', () => {
    it('renders simplified 4-field signup popup without overflow:hidden clipping', async () => {
      const res = await req('GET', '/submit');
      assert.equal(res.status, 200);
      assert.match(res.body, /id="submitAuthModal"/);
      assert.doesNotMatch(res.body, /id="submitAuthModal"[^>]*overflow:\s*hidden/i);
      assert.match(res.body, /id="modalAuthorName"/);
      assert.match(res.body, /id="modalAuthorEmail"/);
      assert.match(res.body, /id="modalAuthorPassword"/);
      assert.match(res.body, /id="modalAuthorConfirmPassword"/);
      assert.doesNotMatch(res.body, /id="modalAuthorAffiliation"/);
      assert.doesNotMatch(res.body, /id="modalAuthorCountry"/);

      const css = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'style.css'), 'utf8');
      assert.match(css, /\.submit-auth-box\s*\{[^}]*max-height:\s*min\(92dvh,\s*580px\)[^}]*overflow-y:\s*auto/s);
    });

    it('allows 4-field author signup without affiliation in POST /api/auth/register', async () => {
      const rand = crypto.randomBytes(3).toString('hex');
      const res = await req('POST', '/api/auth/register', {
        body: {
          name: 'Dr. Four Field Author',
          email: `fourfield_${rand}@ptut.edu.pk`,
          role: 'author',
          password: 'password123',
          confirmPassword: 'password123'
        }
      });
      assert.equal(res.status, 201);
      assert.equal(res.body.user.role, 'author');
      assert.equal(res.body.user.affiliation, '');
    });
  });

  describe('Feature 17 & 18: Reviewer Formal Review Drafts, Layout & Dual Word/PDF Downloads', () => {
    let subId;
    let asgId;
    let docxStoredName;
    let pdfStoredName;

    before(async () => {
      const words = Array.from({ length: 220 }, (_, i) => `research${i}`).join(' ');
      const fd = new FormData();
      fd.append('title', 'Dual Format Review & Draft Verification Paper');
      fd.append('abstract', words);
      fd.append('keywords', 'ai; systems; review; double-blind');
      fd.append('theme', '1. Artificial Intelligence, Computing & Digital Technologies');
      fd.append('paperType', 'Original Research');
      fd.append('format', 'Oral');
      fd.append('mode', 'In person');
      fd.append('authors', 'Dr. Bilal Ahmed, PTUT Lahore');
      fd.append('country', 'Pakistan');
      fd.append('contactName', 'Dr. Bilal Ahmed');
      fd.append('contactEmail', 'author@ptut.edu.pk');
      fd.append('originality', 'yes');
      fd.append('policies', 'yes');
      fd.append('abstractFile', new Blob([Buffer.from('%PDF-1.4\n%test')], { type: 'application/pdf' }), '1_Ahmed_Abstract.pdf');

      const subRes = await req('POST', '/api/submissions', { cookie: authorCookie, body: fd });
      assert.equal(subRes.status, 201);
      subId = subRes.body.id;

      await req('POST', `/api/staff/submissions/${subId}/screen-abstract`, {
        cookie: chairCookie,
        body: { action: 'approve', comments: 'Approved' }
      });

      const paperFd = new FormData();
      paperFd.append('email', 'author@ptut.edu.pk');
      paperFd.append('paperDocx', new Blob([buildValidDocxBuffer('Dr. Bilal Ahmed')], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), '1_Ahmed_FullPaper.docx');
      paperFd.append('paperPdf', new Blob([Buffer.from('%PDF-1.4\n' + 'x'.repeat(1500))], { type: 'application/pdf' }), '1_Ahmed_FullPaper.pdf');

      const upRes = await req('POST', `/api/track/${subId}/paper`, { cookie: authorCookie, body: paperFd });
      assert.equal(upRes.status, 200);

      const asgRes = await req('POST', `/api/staff/submissions/${subId}/assign-reviewer`, {
        cookie: chairCookie,
        body: { reviewerUsername: 'reviewer1', workType: 'formal_review' }
      });
      assert.equal(asgRes.status, 200);
      asgId = asgRes.body.reviewerAssignments.find(a => a.reviewerUsername === 'reviewer1').id;

      const tcView = await req('GET', `/api/staff/submissions/${subId}`, { cookie: chairCookie });
      docxStoredName = tcView.body.files.find(f => f.kind === 'paper-docx').storedName;
      pdfStoredName = tcView.body.files.find(f => f.kind === 'paper-pdf').storedName;
    });

    it('accepts partial draft review with isDraft: true without enforcing 30-char comments or recommendation', async () => {
      const res = await req('POST', `/api/staff/assignments/${asgId}/review`, {
        cookie: reviewerCookie,
        body: {
          scores: { originality: 8, quality: 7, clarity: 7, relevance: 9, significance: 8 },
          recommendation: '',
          comments: 'Short draft note',
          isDraft: true
        }
      });
      assert.equal(res.status, 200);
      assert.equal(res.body.assignmentStatus, 'in_progress');
      assert.equal(res.body.formalReview.status, 'draft');
      assert.equal(res.body.formalReview.comments, 'Short draft note');
    });

    it('rejects final review with short comments or missing recommendation (HTTP 400)', async () => {
      const res = await req('POST', `/api/staff/assignments/${asgId}/review`, {
        cookie: reviewerCookie,
        body: {
          scores: { originality: 8, quality: 7, clarity: 7, relevance: 9, significance: 8 },
          recommendation: '',
          comments: 'Too short',
          isDraft: false
        }
      });
      assert.equal(res.status, 400);
    });

    it('renders single-column .score-grid in dashboard.html', async () => {
      const res = await req('GET', '/dashboard');
      assert.equal(res.status, 200);
      assert.match(res.body, /id="scoreGrid"[^>]*grid-template-columns:\s*1fr/i);
      assert.match(res.body, /id="reviewDraftStatus"/);
    });

    it('serves reviewer Word (.docx) download with .docx extension and strips author core.xml metadata', async () => {
      const res = await fetch(`${base}/api/staff/submissions/${subId}/files/${docxStoredName}`, {
        headers: { cookie: reviewerCookie }
      });
      assert.equal(res.status, 200);
      const cd = res.headers.get('content-disposition') || '';
      const ct = res.headers.get('content-type') || '';
      assert.match(cd, new RegExp(`${subId}-v1\\.docx`));
      assert.match(ct, /wordprocessingml/);

      const buf = Buffer.from(await res.arrayBuffer());
      const zip = new AdmZip(buf);
      const coreXml = zip.getEntry('docProps/core.xml').getData().toString('utf8');
      assert.doesNotMatch(coreXml, /Dr\. Bilal Ahmed/);
      assert.match(coreXml, /Anonymous Author/);
    });

    it('exposes dual paperPdf and paperDocx in reviewer assignments without leaking originalName', async () => {
      const res = await req('GET', '/api/staff/reviewer/assignments', { cookie: reviewerCookie });
      assert.equal(res.status, 200);
      const item = res.body.find(x => x.submissionId === subId);
      assert.ok(item.paperPdf?.storedName);
      assert.ok(item.paperDocx?.storedName);
      assert.equal(item.paperPdf.originalName, undefined);
      assert.equal(item.paperDocx.originalName, undefined);
      assert.doesNotMatch(JSON.stringify(item), /1_Ahmed_FullPaper/);
    });

    it('allows Track Chair to download both Word (.docx) and PDF (.pdf)', async () => {
      const docxRes = await fetch(`${base}/api/staff/submissions/${subId}/files/${docxStoredName}`, { headers: { cookie: chairCookie } });
      assert.equal(docxRes.status, 200);
      assert.match(docxRes.headers.get('content-disposition') || '', /\.docx/);

      const pdfRes = await fetch(`${base}/api/staff/submissions/${subId}/files/${pdfStoredName}`, { headers: { cookie: chairCookie } });
      assert.equal(pdfRes.status, 200);
      assert.match(pdfRes.headers.get('content-disposition') || '', /\.pdf/);
    });
  });

  describe('Feature 19: Blind PDF Formatting Fixes', () => {
    it('wraps long unbroken strings cleanly in wrapText', () => {
      const longStr = 'A'.repeat(140);
      const lines = wrapText(longStr, 50);
      assert.ok(lines.length >= 3);
      assert.ok(lines.every(l => l.length <= 50));
    });

    it('generates multi-page blind PDF with wrapped track metadata, non-clipped 2-digit page numbers, and zero author leaks', async () => {
      const longBody = Array.from({ length: 450 }, (_, i) =>
        `Paragraph ${i + 1}: Experimental evaluation of distributed optimization in smart microgrids shows significant efficiency gains across benchmarks.`
      ).join('\n\n');

      const dummyFile = 'test_blind_source.txt';
      fs.writeFileSync(path.join(tempUploadDir, dummyFile),
        'Title: Smart Microgrids\nDr. Secret ReviewerLeak\nDepartment of Computing, Example University\nORCID: 0000-0002-1825-0097\nEmail: leak@example.edu\n\nAbstract\n' + longBody
      );

      const submission = {
        id: 'SITED27-9999',
        title: 'Long Multi-Page Double-Blind Test Paper With UnbrokenToken_' + 'X'.repeat(80),
        theme: '1. Artificial Intelligence, Computing, Quantum Systems, Autonomous Robotics & Sustainable Digital Technologies For Future Cities',
        paperType: 'Original Research',
        format: 'Oral',
        mode: 'In person',
        round: 1,
        status: 'under_review',
        authors: 'Dr. Secret ReviewerLeak, Example University',
        authorUsername: 'secretuser',
        contact: { name: 'Dr. Secret ReviewerLeak', email: 'leak@example.edu' },
        abstract: 'This paper investigates double-blind PDF formatting and multi-page pagination.',
        keywords: ['microgrids', 'optimization', 'blind-review', 'pdf'],
        files: [{ kind: 'paper-pdf', storedName: dummyFile, originalName: '1_ReviewerLeak_FullPaper.pdf', round: 1 }],
        createdAt: new Date().toISOString()
      };

      const pdfBuf = await generateBlindPdf(submission);
      const pdfStr = pdfBuf.toString('latin1');

      assert.ok(pdfStr.startsWith('%PDF-1.4'));
      assert.doesNotMatch(pdfStr, /ReviewerLeak/);
      assert.doesNotMatch(pdfStr, /leak@example\.edu/);
      assert.doesNotMatch(pdfStr, /secretuser/);
      assert.doesNotMatch(pdfStr, /0000-0002-1825-0097/);
      assert.doesNotMatch(pdfStr, /1_ReviewerLeak_FullPaper/);

      // Ensure 10+ pages generated and "Page 10 of" has sufficient right-margin offset (x <= 480)
      const page10Match = pdfStr.match(/(\d+(?:\.\d+)?)\s+28\s+Td\s+\(Page 10 of (\d+)\)/);
      assert.ok(page10Match, 'Should have at least 10 pages with Page 10 footer');
      const xPos = Number(page10Match[1]);
      assert.ok(xPos <= 480, `Expected Page 10 x-offset <= 480 to avoid clipping, got ${xPos}`);
    });
  });

  describe('Feature 20: SITED Branding Standardization', () => {
    it('uses official SITED branding while maintaining backward compatibility aliases', async () => {
      const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'));
      assert.equal(pkg.name, 'sited2027-portal');
      assert.match(pkg.description, /SITED 2027/);

      const scriptJs = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'script.js'), 'utf8');
      assert.match(scriptJs, /window\.SITED\s*=\s*window\.CITED\s*=/);

      const guidelines = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'guidelines.html'), 'utf8');
      assert.match(guidelines, /All figures and tables cited/);

      // Auth login sets sited_staff cookie and still accepts legacy cited_staff cookie
      assert.match(adminCookie, /^sited_staff=/);
      const legacyCookie = adminCookie.replace(/^sited_staff=/, 'cited_staff=');
      const meRes = await req('GET', '/api/auth/me', { cookie: legacyCookie });
      assert.equal(meRes.status, 200);
      assert.equal(meRes.body.username, 'admin');

      // Store resolves both SITED27- and CITED27- prefixes
      const foundViaCited = store.get('CITED27-0001');
      const foundViaSited = store.get('SITED27-0001');
      if (foundViaCited || foundViaSited) {
        assert.equal(foundViaCited?.id, foundViaSited?.id);
      }
    });
  });

  describe('Feature 21: Centralized Admin Conference Settings Module', () => {
    it('validates dates strictly and dynamically updates GET /api/meta and HTML templates', async () => {
      // Reject invalid calendar date (Feb 30)
      const badDateRes = await req('PUT', '/api/staff/conference/settings', {
        cookie: adminCookie,
        body: { dates: { abstractDeadline: '2027-02-30' } }
      });
      assert.equal(badDateRes.status, 400);

      // Update abstractDeadline and conference dates as Admin
      const updRes = await req('PUT', '/api/staff/conference/settings', {
        cookie: adminCookie,
        body: {
          dates: {
            abstractDeadline: '2027-01-15',
            fullPaperDeadline: '2027-02-12',
            conferenceStart: '2027-05-10',
            conferenceEnd: '2027-05-11'
          }
        }
      });
      assert.equal(updRes.status, 200);
      assert.equal(updRes.body.settings.dates.abstractDeadline, '2027-01-15');

      // Check GET /api/meta reflects new dates
      const metaRes = await req('GET', '/api/meta');
      assert.equal(metaRes.status, 200);
      assert.equal(metaRes.body.dates.abstractDeadline, '2027-01-15');
      assert.equal(metaRes.body.dates.fullPaperDeadline, '2027-02-12');

      // Check HTML pages rendered via server.js reflect updated dates dynamically
      const homeRes = await req('GET', '/');
      assert.equal(homeRes.status, 200);
      assert.match(homeRes.body, /15 January 2027/);
      assert.match(homeRes.body, /10&ndash;11 May 2027/);

      const datesRes = await req('GET', '/dates-fees');
      assert.equal(datesRes.status, 200);
      assert.match(datesRes.body, /15 January 2027/);
      assert.match(datesRes.body, /12 February 2027/);

      const submitRes = await req('GET', '/submit');
      assert.equal(submitRes.status, 200);
      assert.match(submitRes.body, /15 January 2027/);
      assert.match(submitRes.body, /data-countdown="2027-01-15"/);
    });
  });

  describe('Feature 22: Standardized Contextual Error Handling', () => {
    it('replaces native alert() in dashboard.js and provides inline field-error spans', () => {
      const dashJs = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'dashboard.js'), 'utf8');
      assert.doesNotMatch(dashJs, /\balert\s*\(/);
      assert.match(dashJs, /function showToast/);

      const submitHtml = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'submit.html'), 'utf8');
      assert.match(submitHtml, /class="field-error"/);

      const dashHtml = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'dashboard.html'), 'utf8');
      assert.match(dashHtml, /class="field-error"/);
    });

    it('sanitizes 500 error responses in chatbotAdmin.js so filesystem paths are never leaked', async () => {
      const origReindex = knowledgeBase.reindexAll;
      knowledgeBase.reindexAll = async () => {
        throw new Error('ENOENT: no such file or directory, open \'C:\\Users\\secret\\data\\kb.json\'');
      };
      try {
        const res = await req('POST', '/api/chatbot/admin/documents/reindex-all', { cookie: adminCookie });
        assert.equal(res.status, 500);
        assert.ok(res.body.error);
        assert.doesNotMatch(res.body.error, /C:\\Users/);
        assert.doesNotMatch(res.body.error, /ENOENT/);
        assert.equal(res.body.stack, undefined);
      } finally {
        knowledgeBase.reindexAll = origReindex;
      }
    });
  });

  describe('Feature 23: May 2026 Portal Synchronization & Fixes', () => {
    it('restricts paperType options to Original Research and Review across API, HTML, and docx', async () => {
      const metaRes = await req('GET', '/api/meta');
      assert.equal(metaRes.status, 200);
      assert.deepEqual(metaRes.body.paperTypes, ['Original Research', 'Review']);

      const fd = new FormData();
      fd.append('title', 'Rejected Legacy Paper Type Check');
      fd.append('abstract', Array.from({ length: 220 }, (_, i) => `word${i}`).join(' '));
      fd.append('keywords', 'ai; systems; test; review');
      fd.append('theme', '1. Artificial Intelligence, Computing & Digital Technologies');
      fd.append('paperType', 'Applied study');
      fd.append('format', 'Oral');
      fd.append('mode', 'In person');
      fd.append('authors', 'Dr. Test Author, PTUT Lahore');
      fd.append('country', 'Pakistan');
      fd.append('contactName', 'Dr. Test Author');
      fd.append('contactEmail', 'legacytype@ptut.edu.pk');
      fd.append('originality', 'yes');
      fd.append('policies', 'yes');
      fd.append('abstractFile', new Blob([Buffer.from('504b0304140000000800', 'hex')]), 'abs.docx');

      const badRes = await req('POST', '/api/submissions', { cookie: authorCookie, body: fd });
      assert.equal(badRes.status, 400);
      assert.match((badRes.body.problems || []).join(' '), /Choose the type of paper/i);

      const indexHtml = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'index.html'), 'utf8');
      assert.match(indexHtml, /Original Research papers/);
      assert.match(indexHtml, /Review articles/);
      assert.doesNotMatch(indexHtml, /Applied studies and case studies/);

      const zip = new AdmZip(path.resolve(__dirname, '..', 'public', 'downloads', 'SITED2027_Abstract_Template.docx'));
      const docXml = zip.readAsText('word/document.xml');
      assert.match(docXml, /Original Research \/ Review/);
      assert.doesNotMatch(docXml, /Applied study|Case study|Design or education practice/);
    });

    it('preserves paragraph breaks when redacting author info in blind PDFs', () => {
      const text = '1. Introduction\nFirst paragraph line.\n\nDr. Secret Author\nauthor@example.edu\n\nSecond paragraph content.';
      const redacted = redactAuthorInfo(text, {
        authors: 'Dr. Secret Author, PTUT',
        contact: { name: 'Dr. Secret Author', email: 'author@example.edu' }
      });
      assert.doesNotMatch(redacted, /Secret Author/);
      assert.doesNotMatch(redacted, /author@example\.edu/);
      assert.match(redacted, /First paragraph line\.\n\n/);
      assert.match(redacted, /Second paragraph content\./);
    });

    it('synchronizes tracker logout cleanup, reviewer instruction modal clearing, 4-column tracks, venue, and ConferAI', async () => {
      const trackerJs = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'tracker.js'), 'utf8');
      assert.match(trackerJs, /clearTrackingStorage/);
      assert.match(trackerJs, /sessionStorage/);
      assert.match(trackerJs, /trackerLogoutBtn/);

      const dashJs = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'dashboard.js'), 'utf8');
      assert.match(dashJs, /clearClientSessionState/);
      assert.match(dashJs, /instrInput\.value\s*=\s*''/);

      const styleCss = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'style.css'), 'utf8');
      assert.match(styleCss, /\.theme-grid\s*\{[^}]*repeat\(4,\s*minmax\(0,\s*1fr\)\)/s);

      const venueRes = await req('GET', '/venue');
      assert.equal(venueRes.status, 200);
      assert.match(venueRes.body, /Punjab Tianjin University of Technology/);
      assert.match(venueRes.body, /Sector C-II, Township, Lahore/);
      assert.match(venueRes.body, /Pearl Continental/);
      assert.match(venueRes.body, /Avari Lahore/);
      assert.match(venueRes.body, /Hotel Days Inn Emporium/);
      assert.match(venueRes.body, /Rose Palace Hotel/);
      assert.match(venueRes.body, /Hotel One/);
      assert.match(venueRes.body, /April is a busy month/);
      assert.doesNotMatch(venueRes.body, /Expo Center|March is a busy month/);

      const instZip = new AdmZip(path.resolve(__dirname, '..', 'public', 'downloads', 'SITED2027_Instructions_to_Authors.docx'));
      const instXml = instZip.readAsText('word/document.xml');
      assert.doesNotMatch(instXml, /March/);
      assert.match(instXml, /8[–-]9 April 2027/);

      const cfgRes = await req('GET', '/api/chatbot/config');
      assert.equal(cfgRes.status, 200);
      assert.equal(cfgRes.body.welcomeMessage, 'Welcome to ConferAI! How can I help you today?');

      const chatbotJs = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'chatbot.js'), 'utf8');
      assert.doesNotMatch(chatbotJs, /ConferAI ASTC|'ConferAI '/);
      assert.match(chatbotJs, /Welcome to ConferAI! How can I help you today\?/);

      const committeeRes = await req('GET', '/committee');
      assert.equal(committeeRes.status, 200);
      assert.match(committeeRes.body, /<a href="\/committee" data-nav="committee">Organizing Committee<\/a>/);
      assert.match(committeeRes.body, /Prof\. Dr\. Adeel Akram/);
      assert.match(committeeRes.body, /Prof\. Dr\. Muhammad Usman Rashid/);
      assert.match(committeeRes.body, /Prof\. Dr\. Tipu Sultan/);
      assert.match(committeeRes.body, /Dr\. Zaigham Mushtaq/);
      assert.match(committeeRes.body, /Dr\. Nijah Akram/);
      assert.match(committeeRes.body, /Dr\. Hafiz Muhammad Obaid/);
      assert.match(committeeRes.body, /Dr\. Hafiz Abdul Muqeet/);
      assert.match(committeeRes.body, /Dr\. Usman Ahmed/);
      assert.match(committeeRes.body, /Dr\. Ali Tabraiz/);
      assert.match(committeeRes.body, /Engr\. Muhammad Noman/);
      assert.match(committeeRes.body, /Engr\. M\. Junaid Saleem/);
      assert.match(committeeRes.body, /Hafiz Muhammad Ateeq Ur Rehman/);
    });
  });
});
