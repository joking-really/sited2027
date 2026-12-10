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
const mailer = require('../lib/mailer');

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

      // Check HTML pages rendered via server.js reflect updated dates & About copy dynamically
      const homeRes = await req('GET', '/');
      assert.equal(homeRes.status, 200);
      assert.match(homeRes.body, /15 January 2027/);
      assert.match(homeRes.body, /10&ndash;11 May 2027/);
      assert.match(homeRes.body, /across multiple tracks/);
      assert.doesNotMatch(homeRes.body, /across ten tracks/);

      const datesRes = await req('GET', '/dates-fees');
      assert.equal(datesRes.status, 200);
      assert.match(datesRes.body, /15 January 2027/);
      assert.match(datesRes.body, /12 February 2027/);

      const submitRes = await req('GET', '/submit');
      assert.equal(submitRes.status, 200);
      assert.match(submitRes.body, /15 January 2027/);
      assert.match(submitRes.body, /data-countdown="2027-01-15"/);

      // Check downloadable DOCX templates match updated website dates cleanly
      const dlRes = await fetch(`${base}/downloads/SITED2027_Instructions_to_Authors.docx`);
      assert.equal(dlRes.status, 200);
      const dlBuf = Buffer.from(await dlRes.arrayBuffer());
      const dlPlain = new AdmZip(dlBuf).readAsText('word/document.xml').replace(/<[^>]+>/g, '');
      assert.match(dlPlain, /15 January 2027/);
      assert.match(dlPlain, /12 February 2027/);
      assert.match(dlPlain, /10–11 May 2027/);
      assert.match(dlPlain, /11 May 2027/);
      assert.doesNotMatch(dlPlain, /18–20 March 2027/);
      assert.doesNotMatch(dlPlain, /8–9 April 2027/);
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

  describe('Turnitin Similarity (<=18% overall, <=5% per source) & AI Check Workflow', () => {
    let tSubId;
    let reportStoredName;

    before(async () => {
      const words = Array.from({ length: 210 }, (_, i) => `turnitinword${i}`).join(' ');
      const fd = new FormData();
      fd.append('title', 'Turnitin Threshold & Abstract Check Paper');
      fd.append('abstract', words);
      fd.append('keywords', 'turnitin; plagiarism; integrity; review');
      fd.append('theme', '1. Artificial Intelligence, Computing & Digital Technologies');
      fd.append('paperType', 'Review');
      fd.append('format', 'Oral');
      fd.append('mode', 'In person');
      fd.append('authors', 'Dr. Tariq Mahmood, PTUT Lahore');
      fd.append('country', 'Pakistan');
      fd.append('contactName', 'Dr. Tariq Mahmood');
      fd.append('contactEmail', 'turnitin-author@ptut.edu.pk');
      fd.append('originality', 'yes');
      fd.append('policies', 'yes');
      fd.append('abstractFile', new Blob([Buffer.from('%PDF-1.4\n%turnitin-abstract')], { type: 'application/pdf' }), 'Abstract_Tariq.pdf');

      const subRes = await req('POST', '/api/submissions', { cookie: authorCookie, body: fd });
      assert.equal(subRes.status, 201);
      tSubId = subRes.body.id;

      const asgRes = await req('POST', `/api/staff/submissions/${tSubId}/assign-reviewer`, {
        cookie: chairCookie,
        body: { reviewerUsername: 'reviewer1', workType: 'screening' }
      });
      assert.equal(asgRes.status, 200);
    });

    it('blocks reviewers from writing Turnitin scores and validates percentages (0-100)', async () => {
      const revAttempt = await req('POST', `/api/staff/submissions/${tSubId}/turnitin`, {
        cookie: reviewerCookie,
        body: { overallSimilarity: 10, singleSourceSimilarity: 2 }
      });
      assert.equal(revAttempt.status, 403);

      const badPct = await req('POST', `/api/staff/submissions/${tSubId}/turnitin`, {
        cookie: chairCookie,
        body: { overallSimilarity: 105, singleSourceSimilarity: 2 }
      });
      assert.equal(badPct.status, 400);
    });

    it('flags submissions exceeding 18% overall or 5% per source and passes compliant ones', async () => {
      const overSingle = await req('POST', `/api/staff/submissions/${tSubId}/turnitin`, {
        cookie: chairCookie,
        body: { overallSimilarity: 14, singleSourceSimilarity: 5.5, aiWritingPercent: 18 }
      });
      assert.equal(overSingle.status, 200);
      assert.equal(overSingle.body.turnitinCheck.compliant, false);
      assert.equal(overSingle.body.turnitinCheck.status, 'flagged');

      const overOverall = await req('POST', `/api/staff/submissions/${tSubId}/turnitin`, {
        cookie: chairCookie,
        body: { overallSimilarity: 18.5, singleSourceSimilarity: 4 }
      });
      assert.equal(overOverall.status, 200);
      assert.equal(overOverall.body.turnitinCheck.compliant, false);
      assert.equal(overOverall.body.turnitinCheck.status, 'flagged');

      const fd = new FormData();
      fd.append('overallSimilarity', '16.5');
      fd.append('singleSourceSimilarity', '4.5');
      fd.append('aiWritingPercent', '12');
      fd.append('notes', 'Checked directly in Turnitin');
      fd.append('reportPdf', new Blob([Buffer.from('%PDF-1.4\n%turnitin-report')], { type: 'application/pdf' }), 'Turnitin_Report.pdf');

      const passRes = await req('POST', `/api/staff/submissions/${tSubId}/turnitin`, {
        cookie: chairCookie,
        body: fd
      });
      assert.equal(passRes.status, 200);
      assert.equal(passRes.body.turnitinCheck.compliant, true);
      assert.equal(passRes.body.turnitinCheck.status, 'passed');
      assert.equal(passRes.body.turnitinCheck.overallSimilarity, 16.5);
      assert.equal(passRes.body.turnitinCheck.singleSourceSimilarity, 4.5);
      assert.equal(passRes.body.turnitinCheck.aiWritingPercent, 12);
      assert.ok(passRes.body.turnitinCheck.reportFile?.storedName);
      reportStoredName = passRes.body.turnitinCheck.reportFile.storedName;
    });

    it('exposes sanitized Turnitin results to assigned reviewer and blocks Turnitin report PDF download for blind review', async () => {
      const revList = await req('GET', '/api/staff/reviewer/assignments', { cookie: reviewerCookie });
      assert.equal(revList.status, 200);
      const asg = revList.body.find(a => a.submissionId === tSubId);
      assert.ok(asg);
      assert.equal(asg.submission.turnitinCheck.overallSimilarity, 16.5);
      assert.equal(asg.submission.turnitinCheck.singleSourceSimilarity, 4.5);
      assert.equal(asg.submission.turnitinCheck.aiWritingPercent, 12);
      assert.equal(asg.submission.turnitinCheck.compliant, true);
      assert.equal(asg.submission.turnitinCheck.checkedBy, undefined);
      assert.equal(asg.submission.turnitinCheck.reportFile, undefined);

      const dlRes = await fetch(`${base}/api/staff/submissions/${tSubId}/files/${reportStoredName}`, {
        headers: { cookie: reviewerCookie }
      });
      assert.equal(dlRes.status, 403);
    });
  });

  describe('SMTP Email Notifications Across Complete Conference Flow', () => {
    const sentEmails = [];
    let smtpSubId;
    let smtpAsgId;

    before(async () => {
      mailer.setTransportForTests(async mail => {
        sentEmails.push({
          to: String(mail.to).toLowerCase(),
          from: mail.from,
          subject: mail.subject,
          text: mail.text,
          html: mail.html
        });
        return { messageId: `mock-${sentEmails.length}@sited.test` };
      });
    });

    after(() => {
      mailer.setTransportForTests(null);
    });

    it('emails Author, Admin, and Track Chair immediately upon abstract submission and emails every workflow action', async () => {
      sentEmails.length = 0;

      // 1. Author submits abstract
      const words = Array.from({ length: 215 }, (_, i) => `smtpword${i}`).join(' ');
      const absFd = new FormData();
      absFd.append('title', 'End-to-End SMTP Notification Paper');
      absFd.append('abstract', words);
      absFd.append('keywords', 'smtp; notification; workflow; conference');
      absFd.append('theme', '1. Artificial Intelligence, Computing & Digital Technologies');
      absFd.append('paperType', 'Original Research');
      absFd.append('format', 'Oral');
      absFd.append('mode', 'In person');
      absFd.append('authors', 'Dr. Ayesha Khan, PTUT Lahore');
      absFd.append('country', 'Pakistan');
      absFd.append('contactName', 'Dr. Ayesha Khan');
      absFd.append('contactEmail', 'ayesha.smtp@ptut.edu.pk');
      absFd.append('originality', 'yes');
      absFd.append('policies', 'yes');
      absFd.append('abstractFile', new Blob([Buffer.from('%PDF-1.4\n%smtp-abstract')], { type: 'application/pdf' }), 'Abstract_Ayesha.pdf');

      const subRes = await req('POST', '/api/submissions', { cookie: authorCookie, body: absFd });
      assert.equal(subRes.status, 201);
      smtpSubId = subRes.body.id;
      await mailer.flush();

      const afterSubmitRecipients = new Set(sentEmails.map(m => m.to));
      assert.ok(afterSubmitRecipients.has('ayesha.smtp@ptut.edu.pk'), 'Author should receive abstract confirmation email');
      assert.ok(afterSubmitRecipients.has('admin@ptut.edu.pk'), 'Admin should receive new abstract email');
      assert.ok(afterSubmitRecipients.has('z.mushtaq@ptut.edu.pk'), 'Track Chair (chair_ai) should receive new abstract email');

      // 2. Track Chair screens & approves abstract -> Author & Admin receive email
      sentEmails.length = 0;
      const screenRes = await req('POST', `/api/staff/submissions/${smtpSubId}/screen-abstract`, {
        cookie: chairCookie,
        body: { action: 'approve', comments: 'Strong abstract' }
      });
      assert.equal(screenRes.status, 200);
      await mailer.flush();
      assert.ok(sentEmails.some(m => m.to === 'ayesha.smtp@ptut.edu.pk' && m.subject.includes(smtpSubId)));
      assert.ok(sentEmails.some(m => m.to === 'admin@ptut.edu.pk' && m.subject.includes(smtpSubId)));

      // 3. Author uploads full paper -> Author, Track Chair, & Admin receive email
      sentEmails.length = 0;
      const paperFd = new FormData();
      paperFd.append('email', 'ayesha.smtp@ptut.edu.pk');
      paperFd.append('paperDocx', new Blob([buildValidDocxBuffer('Dr. Ayesha Khan')], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), 'Full_Ayesha.docx');
      paperFd.append('paperPdf', new Blob([Buffer.from('%PDF-1.4\n' + 'p'.repeat(1500))], { type: 'application/pdf' }), 'Full_Ayesha.pdf');
      const upPaper = await req('POST', `/api/track/${smtpSubId}/paper`, { cookie: authorCookie, body: paperFd });
      assert.equal(upPaper.status, 200);
      await mailer.flush();
      assert.ok(sentEmails.some(m => m.to === 'ayesha.smtp@ptut.edu.pk'));
      assert.ok(sentEmails.some(m => m.to === 'z.mushtaq@ptut.edu.pk'));
      assert.ok(sentEmails.some(m => m.to === 'admin@ptut.edu.pk'));

      // 4. Track Chair assigns reviewer -> Reviewer (blind-safe!) & Admin receive email
      sentEmails.length = 0;
      const asgRes = await req('POST', `/api/staff/submissions/${smtpSubId}/assign-reviewer`, {
        cookie: chairCookie,
        body: { reviewerUsername: 'reviewer1', workType: 'formal_review', instructions: 'Check methodology rigor' }
      });
      assert.equal(asgRes.status, 200);
      smtpAsgId = asgRes.body.reviewerAssignments.find(a => a.reviewerUsername === 'reviewer1').id;
      await mailer.flush();
      const revMail = sentEmails.find(m => m.to === 'm.imran@ptut.edu.pk');
      assert.ok(revMail, 'Reviewer should receive assignment email');
      assert.doesNotMatch(revMail.text, /ayesha\.smtp@ptut\.edu\.pk/);
      assert.match(revMail.text, /Check methodology rigor/);
      assert.ok(sentEmails.some(m => m.to === 'admin@ptut.edu.pk'));

      // 5. Track Chair records Turnitin check -> Author & Admin receive email
      sentEmails.length = 0;
      const turRes = await req('POST', `/api/staff/submissions/${smtpSubId}/turnitin`, {
        cookie: chairCookie,
        body: { overallSimilarity: 11, singleSourceSimilarity: 3, aiWritingPercent: 5, notes: 'Within limits' }
      });
      assert.equal(turRes.status, 200);
      await mailer.flush();
      assert.ok(sentEmails.some(m => m.to === 'ayesha.smtp@ptut.edu.pk'));
      assert.ok(sentEmails.some(m => m.to === 'admin@ptut.edu.pk'));

      // 6. Reviewer accepts assignment & submits formal review -> Track Chair & Admin receive email
      sentEmails.length = 0;
      const stRes = await req('POST', `/api/staff/assignments/${smtpAsgId}/status`, {
        cookie: reviewerCookie,
        body: { status: 'accepted' }
      });
      assert.equal(stRes.status, 200);
      const revSubRes = await req('POST', `/api/staff/assignments/${smtpAsgId}/review`, {
        cookie: reviewerCookie,
        body: {
          scores: { originality: 8, quality: 8, clarity: 9, relevance: 9, significance: 8 },
          recommendation: 'Accept',
          comments: 'Well-structured manuscript with solid empirical evaluation and clear presentation.',
          isDraft: false
        }
      });
      assert.equal(revSubRes.status, 200);
      await mailer.flush();
      assert.ok(sentEmails.some(m => m.to === 'z.mushtaq@ptut.edu.pk'));
      assert.ok(sentEmails.some(m => m.to === 'admin@ptut.edu.pk'));

      // 7. Track Chair moderates/approves remarks & recommends -> Admin receives email
      sentEmails.length = 0;
      const modRes = await req('POST', `/api/staff/submissions/${smtpSubId}/approve-remarks`, {
        cookie: chairCookie,
        body: { reviewer: 'reviewer1', approved: true }
      });
      assert.equal(modRes.status, 200);
      const recRes = await req('POST', `/api/staff/submissions/${smtpSubId}/track-chair-recommendation`, {
        cookie: chairCookie,
        body: { recommendation: 'Accept', authorComments: 'Proceed to camera-ready.' }
      });
      assert.equal(recRes.status, 200);
      await mailer.flush();
      assert.ok(sentEmails.some(m => m.to === 'admin@ptut.edu.pk'));

      // 8. Admin issues decision, author uploads camera-ready, TC approves, Admin verifies fee & confirms proceedings
      sentEmails.length = 0;
      const decRes = await req('POST', `/api/staff/submissions/${smtpSubId}/decision`, {
        cookie: adminCookie,
        body: { decision: 'accept', note: 'Accepted for proceedings' }
      });
      assert.equal(decRes.status, 200);
      await mailer.flush();
      assert.ok(sentEmails.some(m => m.to === 'ayesha.smtp@ptut.edu.pk'));
      assert.ok(sentEmails.some(m => m.to === 'z.mushtaq@ptut.edu.pk'));

      sentEmails.length = 0;
      const crFd = new FormData();
      crFd.append('email', 'ayesha.smtp@ptut.edu.pk');
      crFd.append('finalDocx', new Blob([buildValidDocxBuffer('Dr. Ayesha Khan')], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), 'CR.docx');
      crFd.append('finalPdf', new Blob([Buffer.from('%PDF-1.4\n' + 'c'.repeat(1500))], { type: 'application/pdf' }), 'CR.pdf');
      crFd.append('response', new Blob([Buffer.from('%PDF-1.4\n%resp')], { type: 'application/pdf' }), 'Response.pdf');
      crFd.append('copyright', new Blob([Buffer.from('%PDF-1.4\n%copy')], { type: 'application/pdf' }), 'Copyright.pdf');
      crFd.append('feeProof', new Blob([Buffer.from('%PDF-1.4\n%fee')], { type: 'application/pdf' }), 'Fee.pdf');
      const crUp = await req('POST', `/api/track/${smtpSubId}/camera-ready`, { cookie: authorCookie, body: crFd });
      assert.equal(crUp.status, 200);

      const tcCrRes = await req('POST', `/api/staff/submissions/${smtpSubId}/camera-ready-track`, {
        cookie: chairCookie,
        body: { action: 'approve' }
      });
      assert.equal(tcCrRes.status, 200);

      const feeRes = await req('POST', `/api/staff/submissions/${smtpSubId}/fee`, {
        cookie: adminCookie,
        body: { verified: true }
      });
      assert.equal(feeRes.status, 200);

      const confRes = await req('POST', `/api/staff/submissions/${smtpSubId}/camera-ready`, {
        cookie: adminCookie,
        body: { action: 'confirm', note: 'Ready for ISBN proceedings' }
      });
      assert.equal(confRes.status, 200);
      await mailer.flush();

      const finalRecipients = new Set(sentEmails.map(m => m.to));
      assert.ok(finalRecipients.has('ayesha.smtp@ptut.edu.pk'));
      assert.ok(finalRecipients.has('z.mushtaq@ptut.edu.pk'));
      assert.ok(finalRecipients.has('admin@ptut.edu.pk'));
      assert.ok(sentEmails.some(m => m.subject.includes('Confirmed for Proceedings')));
    });

    it('exposes masked SMTP settings and supports Admin SMTP save + test email delivery', async () => {
      const saveRes = await req('PUT', '/api/staff/smtp/settings', {
        cookie: adminCookie,
        body: {
          enabled: true,
          host: 'smtp.example.org',
          port: 587,
          secure: false,
          user: 'noreply@ptut.edu.pk',
          pass: 'super-secret-pass',
          fromName: 'SITED 2027 Portal',
          fromEmail: 'noreply@ptut.edu.pk'
        }
      });
      assert.equal(saveRes.status, 200);
      assert.equal(saveRes.body.settings.host, 'smtp.example.org');
      assert.equal(saveRes.body.settings.hasPassword, true);
      assert.equal(saveRes.body.settings.pass, undefined);

      const getRes = await req('GET', '/api/staff/smtp/settings', { cookie: adminCookie });
      assert.equal(getRes.status, 200);
      assert.equal(getRes.body.hasPassword, true);
      assert.equal(getRes.body.pass, undefined);

      sentEmails.length = 0;
      const testRes = await req('POST', '/api/staff/smtp/test', {
        cookie: adminCookie,
        body: { to: 'verify-smtp@ptut.edu.pk' }
      });
      assert.equal(testRes.status, 200);
      assert.equal(sentEmails.length, 1);
      assert.equal(sentEmails[0].to, 'verify-smtp@ptut.edu.pk');
      assert.match(sentEmails[0].subject, /SMTP Configuration Test Successful/);
    });
  });
});
