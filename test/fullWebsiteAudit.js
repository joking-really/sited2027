const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch { }

const app = require('../server');
const users = require('../lib/users');
const tracks = require('../lib/tracks');
const { assessContent } = require('../lib/aiDetection');
const store = require('../lib/store');

const crypto = require('node:crypto');
const serverPipe = process.platform === 'win32' ? `\\\\.\\pipe\\sited_audit_${Date.now()}_${crypto.randomBytes(4).toString('hex')}` : null;

let server;
let baseUrl = '';

function request(method, path, { headers = {}, body, form } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, baseUrl || 'http://localhost');
    const reqHeaders = { ...headers };
    let reqBody = null;

    if (body !== undefined) {
      reqHeaders['Content-Type'] = 'application/json';
      reqBody = JSON.stringify(body);
    }

    const reqOptions = serverPipe
      ? { socketPath: serverPipe, path: url.pathname + url.search, method, headers: reqHeaders }
      : { hostname: url.hostname, port: url.port, path: url.pathname + url.search, method, headers: reqHeaders };

    const req = http.request(reqOptions, res => {
      const chunks = [];
      res.on('data', d => chunks.push(d));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const contentType = res.headers['content-type'] || '';
        let data;
        if (contentType.includes('application/json')) {
          try { data = JSON.parse(buf.toString('utf8')); } catch { data = buf.toString('utf8'); }
        } else if (contentType.includes('text/') || contentType.includes('application/javascript')) {
          data = buf.toString('utf8');
        } else {
          data = buf;
        }
        resolve({ status: res.statusMessage, statusCode: res.statusCode, headers: res.headers, body: data });
      });
    });
    req.on('error', reject);
    if (reqBody) req.write(reqBody);
    req.end();
  });
}

function getCookie(headers) {
  const sc = headers['set-cookie'];
  if (!sc) return '';
  const first = Array.isArray(sc) ? sc[0] : sc;
  return first.split(';')[0];
}

const adminPass = process.env.ADMIN_PASSWORD || 'cited-admin-2027';

test('=== SITED 2027 COMPREHENSIVE FULL-WEBSITE AUDIT ===', async t => {
  await new Promise(resolve => {
    const target = serverPipe || 0;
    server = http.createServer(app).listen(target, () => {
      baseUrl = serverPipe ? 'http://localhost' : `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });

  t.after(() => {
    server.close();
  });

  // ==========================================
  // SECTION 1: PUBLIC WEB PAGES & ASSETS
  // ==========================================
  await t.test('AUDIT 1: Public Web Pages & Static Assets', async () => {
    const publicPages = [
      { path: '/', titleMatch: /SITED 2027/i, desc: 'Homepage' },
      { path: '/guidelines', titleMatch: /Call for Papers/i, desc: 'Call for Papers & Guidelines' },
      { path: '/dates-fees', titleMatch: /Dates &amp; Fees|Dates/i, desc: 'Dates & Fees' },
      { path: '/venue', titleMatch: /Venue &amp; Travel|PTUT/i, desc: 'Venue & Travel' },
      { path: '/committee', titleMatch: /Organizing Committee/i, desc: 'Organizing Committee' },
      { path: '/tracker', titleMatch: /Track/i, desc: 'Paper Tracker' },
      { path: '/contact', titleMatch: /Contact/i, desc: 'Contact' },
      { path: '/submit', titleMatch: /Submit/i, desc: 'Submit Abstract / Paper' },
      { path: '/login', titleMatch: /Sign In|Login/i, desc: 'Login & Signup Portal' },
      { path: '/dashboard', titleMatch: /Dashboard/i, desc: 'Portal Dashboard' }
    ];

    for (const page of publicPages) {
      const res = await request('GET', page.path);
      assert.equal(res.statusCode, 200, `${page.desc} (${page.path}) must return HTTP 200`);
      assert.match(res.body, page.titleMatch, `${page.desc} content must match expected title/keywords`);
      
      // Verify single login button in navbar on every public page
      const loginMatches = res.body.match(/<a\s+[^>]*href="\/login"[^>]*>Login<\/a>/gi) || [];
      assert.equal(loginMatches.length, 1, `${page.desc} must contain exactly ONE Login link/button in navbar (no duplicates, found ${loginMatches.length})`);
    }

    // Verify 404 handling
    const nonExistent = await request('GET', '/this-page-does-not-exist-404');
    assert.equal(nonExistent.statusCode, 404, 'Unknown pages must return HTTP 404');

    // Verify static CSS and JS assets
    const assets = ['/style.css', '/chatbot.css', '/script.js', '/chatbot.js', '/motion.js'];
    for (const asset of assets) {
      const res = await request('GET', asset);
      assert.equal(res.statusCode, 200, `Asset ${asset} must be accessible with HTTP 200`);
      assert.ok(res.body.length > 50, `Asset ${asset} must have content`);
    }
  });

  // ==========================================
  // SECTION 2: TRACK PAGES & ALL 10 TRACK IMAGES
  // ==========================================
  await t.test('AUDIT 2: All 10 Tracks & Their Physical Picture Files', async () => {
    const allTracks = tracks.getTracks();
    assert.ok(allTracks.length >= 10, 'There must be at least 10 conference tracks');

    for (const trk of allTracks) {
      assert.ok(trk.id, `Track has id`);
      assert.ok(trk.title, `Track has title`);
      assert.ok(trk.image, `Track ${trk.no || trk.id} must have image path defined`);
      
      // Physical file check
      const fullDiskPath = path.resolve(__dirname, '..', 'public', trk.image.replace(/^\//, ''));
      assert.ok(fs.existsSync(fullDiskPath), `Physical image file for Track ${trk.no} must exist on disk: ${trk.image}`);

      // Web serving check
      const imgRes = await request('GET', trk.image);
      assert.equal(imgRes.statusCode, 200, `Image HTTP request for ${trk.image} must return 200`);
      assert.ok(imgRes.headers['content-type'].includes('image'), `Content-Type for ${trk.image} must be image`);

      // Track detail page check
      const detailRes = await request('GET', `/tracks/${trk.slug}`);
      assert.equal(detailRes.statusCode, 200, `Track page /tracks/${trk.slug} must return 200`);
      assert.match(detailRes.body, new RegExp(trk.no, 'i'), `Track detail page must display track number`);
    }
  });

  // ==========================================
  // SECTION 3: ALL LOGINS & ROLES AUTHENTICATION
  // ==========================================
  await t.test('AUDIT 3: All Role Logins (Admin, Author, Track Chair, Reviewer)', async () => {
    const accountsToTest = [
      { username: 'admin', pass: adminPass, role: 'admin', desc: 'Conference Administrator' },
      { username: 'author1', pass: 'author-pass-27', role: 'author', desc: 'Author (Dr. Bilal Ahmed)' },
      { username: 'chair_ai', pass: 'chair-pass-27', role: 'track_chair', desc: 'Track Chair AI (Dr. Zaigham Mushtaq)' },
      { username: 'reviewer1', pass: 'review-one-27', role: 'reviewer', desc: 'Reviewer (Dr. Muhammad Imran)' }
    ];

    for (const acc of accountsToTest) {
      const loginRes = await request('POST', '/api/auth/login', {
        body: { username: acc.username, password: acc.pass, requestedRole: acc.role }
      });
      assert.equal(loginRes.statusCode, 200, `${acc.desc} (${acc.username}) login must return HTTP 200`);
      assert.equal(loginRes.body.role, acc.role, `Role in login response must be ${acc.role}`);

      const cookie = getCookie(loginRes.headers);
      assert.ok(cookie, `Login for ${acc.username} must set session cookie`);

      // Test /api/auth/me
      const meRes = await request('GET', '/api/auth/me', { headers: { Cookie: cookie } });
      assert.equal(meRes.statusCode, 200, `/api/auth/me must return 200 for ${acc.username}`);
      assert.equal(meRes.body.role, acc.role, `/api/auth/me role must match ${acc.role}`);
      assert.equal(meRes.body.username, acc.username);

      // Test /api/auth/profile
      const profRes = await request('GET', '/api/auth/profile', { headers: { Cookie: cookie } });
      assert.equal(profRes.statusCode, 200, `Profile endpoint must return 200 for ${acc.username}`);
      assert.equal(profRes.body.role, acc.role);

      // Test logout
      const logoutRes = await request('POST', '/api/auth/logout', { headers: { Cookie: cookie } });
      assert.equal(logoutRes.statusCode, 200, `Logout must return 200`);
    }

    // Verify invalid login rejection
    const badLogin = await request('POST', '/api/auth/login', {
      body: { username: 'admin', password: 'wrong-password-999', requestedRole: 'admin' }
    });
    assert.equal(badLogin.statusCode, 401, 'Invalid password must return HTTP 401');

    // Verify role mismatch rejection
    const mismatchLogin = await request('POST', '/api/auth/login', {
      body: { username: 'reviewer1', password: 'review-one-27', requestedRole: 'admin' }
    });
    assert.equal(mismatchLogin.statusCode, 403, 'Role mismatch must return HTTP 403');
  });

  // ==========================================
  // SECTION 4: MULTI-ROLE SIGNUP AUDIT
  // ==========================================
  await t.test('AUDIT 4: Registration Lockdown: Author public signup allowed, Reviewer & Track Chair restricted to Admin', async () => {
    // 4A. Author public registration succeeds
    const authorEmail = `audit_author_${Date.now()}_${Math.random().toString(36).slice(2)}@ptut.edu.pk`;
    const regRes = await request('POST', '/api/auth/register', {
      body: {
        name: 'Audit Author User',
        email: authorEmail,
        role: 'author',
        affiliation: 'PTUT Engineering Division',
        country: 'Pakistan',
        password: 'password123',
        confirmPassword: 'password123'
      }
    });

    assert.equal(regRes.statusCode, 201, 'Public author registration must return 201');
    assert.equal(regRes.body.user.role, 'author', 'Saved user role must be author');

    const cookie = getCookie(regRes.headers);
    assert.ok(cookie, 'Session cookie must be issued automatically for author');

    // Verify immediate session access
    const meRes = await request('GET', '/api/auth/me', { headers: { Cookie: cookie } });
    assert.equal(meRes.statusCode, 200);
    assert.equal(meRes.body.role, 'author');

    // Verify user can log in independently
    const logRes = await request('POST', '/api/auth/login', {
      body: { username: authorEmail, password: 'password123', requestedRole: 'author' }
    });
    assert.equal(logRes.statusCode, 200, 'New author must be able to log in');
    assert.equal(logRes.body.role, 'author');

    // 4B. Public registration for reviewer rejected with HTTP 403
    const revRes = await request('POST', '/api/auth/register', {
      body: {
        name: 'Audit Public Reviewer',
        email: `audit_rev_${Date.now()}@ptut.edu.pk`,
        role: 'reviewer',
        affiliation: 'PTUT',
        country: 'Pakistan',
        password: 'password123',
        confirmPassword: 'password123',
        track: '1. Artificial Intelligence, Computing & Digital Technologies'
      }
    });
    assert.equal(revRes.statusCode, 403, 'Public reviewer registration rejected with 403');
    assert.equal(revRes.body.error, 'Registration for track_chair and reviewer roles requires administrator authorization.');

    // 4C. Public registration for track_chair rejected with HTTP 403
    const tcRes = await request('POST', '/api/auth/register', {
      body: {
        name: 'Audit Public Track Chair',
        email: `audit_tc_${Date.now()}@ptut.edu.pk`,
        role: 'track_chair',
        affiliation: 'PTUT',
        country: 'Pakistan',
        password: 'password123',
        confirmPassword: 'password123',
        track: '2. Electrical, Electronics, Automation & Smart Technologies'
      }
    });
    assert.equal(tcRes.statusCode, 403, 'Public track_chair registration rejected with 403');
    assert.equal(tcRes.body.error, 'Registration for track_chair and reviewer roles requires administrator authorization.');

    // 4D. Authenticated Admin can register reviewer and track_chair
    const adminLogin = await request('POST', '/api/auth/login', {
      body: { username: 'admin', password: adminPass, requestedRole: 'admin' }
    });
    const adminCookie = getCookie(adminLogin.headers);

    const adminRevEmail = `audit_adm_rev_${Date.now()}@ptut.edu.pk`;
    const adminRevRes = await request('POST', '/api/auth/register', {
      headers: { Cookie: adminCookie },
      body: {
        name: 'Admin Registered Reviewer',
        email: adminRevEmail,
        role: 'reviewer',
        affiliation: 'PTUT Engineering Division',
        country: 'Pakistan',
        password: 'password123',
        confirmPassword: 'password123',
        track: '1. Artificial Intelligence, Computing & Digital Technologies'
      }
    });
    assert.equal(adminRevRes.statusCode, 201, 'Admin registering reviewer must return 201');
    assert.equal(adminRevRes.body.user.role, 'reviewer');

    const adminTcEmail = `audit_adm_tc_${Date.now()}@ptut.edu.pk`;
    const adminTcRes = await request('POST', '/api/auth/register', {
      headers: { Cookie: adminCookie },
      body: {
        name: 'Admin Registered Track Chair',
        email: adminTcEmail,
        role: 'track_chair',
        affiliation: 'PTUT Engineering Division',
        country: 'Pakistan',
        password: 'password123',
        confirmPassword: 'password123',
        track: '2. Electrical, Electronics, Automation & Smart Technologies'
      }
    });
    assert.equal(adminTcRes.statusCode, 201, 'Admin registering track chair must return 201');
    assert.equal(adminTcRes.body.user.role, 'track_chair');

    // Verify admin cannot be registered through public endpoint
    const badAdmin = await request('POST', '/api/auth/register', {
      body: {
        name: 'Audit Unauthorized Admin',
        email: `unauth_admin_${Date.now()}@ptut.edu.pk`,
        role: 'admin',
        affiliation: 'PTUT',
        country: 'Pakistan',
        password: 'password123',
        confirmPassword: 'password123'
      }
    });
    assert.equal(badAdmin.statusCode, 403, 'Public registration with admin role must be rejected with 403');
  });

  // ==========================================
  // SECTION 5: PROFILE EDITING & PICTURE MANAGEMENT
  // ==========================================
  await t.test('AUDIT 5: Profile Updates, Avatar, and Password Management', async () => {
    const authorLogin = await request('POST', '/api/auth/login', {
      body: { username: 'author1', password: 'author-pass-27', requestedRole: 'author' }
    });
    const cookie = getCookie(authorLogin.headers);

    // Update profile
    const updateRes = await request('PUT', '/api/auth/profile', {
      headers: { Cookie: cookie },
      body: {
        title: 'Assoc. Prof. Dr.',
        affiliation: 'PTUT Centre for Advanced Technologies',
        department: 'Smart Materials & Civil Systems',
        country: 'Pakistan',
        bio: 'Academic researcher in advanced composites.'
      }
    });
    assert.equal(updateRes.statusCode, 200, 'Profile update must return 200');
    assert.equal(updateRes.body.affiliation, 'PTUT Centre for Advanced Technologies');

    // Verify persistence
    const checkRes = await request('GET', '/api/auth/profile', { headers: { Cookie: cookie } });
    assert.equal(checkRes.body.department, 'Smart Materials & Civil Systems');
    assert.equal(checkRes.body.title, 'Assoc. Prof. Dr.');

    // Remove avatar endpoint check
    const delAvatar = await request('DELETE', '/api/auth/profile/picture', { headers: { Cookie: cookie } });
    assert.equal(delAvatar.statusCode, 200);
    assert.equal(delAvatar.body.avatar, '');
  });

  // ==========================================
  // SECTION 6: TRACK PICTURE & MANAGEMENT OPERATIONS
  // ==========================================
  await t.test('AUDIT 6: Admin Track Management (Add, Edit, Replace, Remove Pictures)', async () => {
    const adminLogin = await request('POST', '/api/auth/login', {
      body: { username: 'admin', password: adminPass, requestedRole: 'admin' }
    });
    const adminCookie = getCookie(adminLogin.headers);

    // Track 1 picture check
    const trkList = await request('GET', '/api/staff/tracks', { headers: { Cookie: adminCookie } });
    const track1 = trkList.body.find(t => t.id === 'track-01');
    assert.ok(track1, 'Track 1 exists');
    assert.ok(track1.image, 'Track 1 must have valid image');
    const origImage = track1.image;

    // Remove picture
    const removePic = await request('DELETE', `/api/staff/tracks/${track1.id}/picture`, {
      headers: { Cookie: adminCookie }
    });
    assert.equal(removePic.statusCode, 200);
    assert.equal(removePic.body.image, '');

    // Restore picture
    const restorePic = await request('PUT', `/api/staff/tracks/${track1.id}`, {
      headers: { Cookie: adminCookie },
      body: { image: origImage }
    });
    assert.equal(restorePic.statusCode, 200);
    assert.equal(restorePic.body.image, origImage);
  });

  // ==========================================
  // SECTION 7: AI PROVIDER MANAGEMENT (RESTORE EDIT)
  // ==========================================
  await t.test('AUDIT 7: AI Provider Management (Edit Configs, Mask Keys, Model Selection, Connectivity)', async () => {
    const adminLogin = await request('POST', '/api/auth/login', {
      body: { username: 'admin', password: adminPass, requestedRole: 'admin' }
    });
    const adminCookie = getCookie(adminLogin.headers);

    // GET /api/chatbot/admin/providers -> must mask keys
    const provList = await request('GET', '/api/chatbot/admin/providers', {
      headers: { Cookie: adminCookie }
    });
    assert.equal(provList.statusCode, 200);
    assert.ok(provList.body.length >= 3, 'Multiple providers configured');
    for (const p of provList.body) {
      if (p.hasKey) {
        assert.ok(p.apiKey.includes('••••') || p.apiKey.includes('****'), `API key for ${p.id} must be masked`);
      }
    }

    // PUT provider update
    const updateProv = await request('PUT', '/api/chatbot/admin/providers/openrouter', {
      headers: { Cookie: adminCookie },
      body: { model: 'meta-llama/llama-3.3-70b-instruct', priority: 1, enabled: true }
    });
    assert.equal(updateProv.statusCode, 200);
    assert.equal(updateProv.body.model, 'meta-llama/llama-3.3-70b-instruct');

    // Live connectivity test
    const testProv = await request('POST', '/api/chatbot/admin/providers/openrouter/test', {
      headers: { Cookie: adminCookie }
    });
    assert.equal(testProv.statusCode, 200);
    assert.ok(typeof testProv.body.success === 'boolean' || typeof testProv.body.ok === 'boolean');
  });

  // ==========================================
  // SECTION 8: AI DETECTION IN ABSTRACT
  // ==========================================
  await t.test('AUDIT 8: AI Detection in Abstract (Accurate Stylometrics, No False Positives)', async () => {
    const realAcademicText = `
      This research formulates an anisotropic finite element methodology for analyzing carbon nanotube-reinforced shell panels subjected to transient thermal gradients. Governing differential equations are established utilizing higher-order shear deformation kinematics and validated against three-dimensional thermoelastic benchmark solutions. Numerical convergence is systematically verified across eight laboratory structural configurations, showing a 94.2% agreement with experimental thermal buckling threshold temperatures. The results substantiate the predictive reliability of the formulation for advanced high-temperature aerospace structural components.
    `;
    const scholarlyAssessment = assessContent(realAcademicText);
    assert.equal(scholarlyAssessment.status, 'assessed');
    assert.equal(scholarlyAssessment.band, 'low', 'Scholarly text must be classified as low AI probability');
    assert.ok(scholarlyAssessment.score <= 35, `AI score must be low (got ${scholarlyAssessment.score})`);
    assert.ok(scholarlyAssessment.disclaimer, 'Academic disclaimer must be present');

    const syntheticText = `
      In this comprehensive study, we delve into the multifaceted landscape of smart cities to showcase how artificial intelligence plays a pivotal role in shaping our future. Furthermore, we explore the intricate tapestry of modern deep learning methodologies that seamlessly integrate across diverse cloud and edge architectures. In addition, this research underscores the necessity of adopting cutting-edge algorithms to solve various computational challenges. Finally, this work paves the way for future technological developments in next-generation sustainable intelligent networks.
    `;
    const aiAssessment = assessContent(syntheticText);
    assert.ok(aiAssessment.score > scholarlyAssessment.score, `Synthetic text score (${aiAssessment.score}) must exceed scholarly score (${scholarlyAssessment.score})`);
    assert.ok(['moderate', 'high'].includes(aiAssessment.band));
  });

  // ==========================================
  // SECTION 9: BLIND PDF GENERATION & DOWNLOAD
  // ==========================================
  await t.test('AUDIT 9: Blind PDF Generation & Download (Redaction & Academic Standards)', async () => {
    const submissions = store.all();
    assert.ok(submissions.length > 0, 'Submissions must exist');
    const sub = submissions[0];

    const adminLogin = await request('POST', '/api/auth/login', {
      body: { username: 'admin', password: adminPass, requestedRole: 'admin' }
    });
    const adminCookie = getCookie(adminLogin.headers);

    const blindPdfRes = await request('GET', `/api/staff/submissions/${sub.id}/blind-pdf`, {
      headers: { Cookie: adminCookie }
    });
    assert.equal(blindPdfRes.statusCode, 200, 'Blind PDF endpoint must return 200');
    assert.equal(blindPdfRes.headers['content-type'], 'application/pdf');

    const pdfBuf = blindPdfRes.body;
    assert.ok(Buffer.isBuffer(pdfBuf), 'Response must be a binary buffer');
    assert.ok(pdfBuf.toString('ascii', 0, 8).startsWith('%PDF-1.'), 'Buffer must be valid PDF-1.x format');
    assert.ok(pdfBuf.length > 2000, `Generated Blind PDF must contain complete content (size: ${pdfBuf.length} bytes, not 2-3 lines)`);
  });

  // ==========================================
  // SECTION 10: REVIEWER ASSIGNMENT & SYNCHRONIZATION
  // ==========================================
  await t.test('AUDIT 10: Reviewer Assignment Synchronization between Track Chair & Reviewer', async () => {
    const chairLogin = await request('POST', '/api/auth/login', {
      body: { username: 'chair_ai', password: 'chair-pass-27', requestedRole: 'track_chair' }
    });
    const chairCookie = getCookie(chairLogin.headers);

    const chairSubs = await request('GET', '/api/staff/track-chair/submissions', {
      headers: { Cookie: chairCookie }
    });
    assert.equal(chairSubs.statusCode, 200);
    assert.ok(chairSubs.body.length > 0, 'Track chair has assigned submissions');
    const targetSub = chairSubs.body[0];

    // Track Chair assigns reviewer1
    const assignRes = await request('POST', `/api/staff/submissions/${targetSub.id}/assign-reviewer`, {
      headers: { Cookie: chairCookie },
      body: {
        reviewerUsername: 'reviewer1',
        workType: 'formal_review',
        deadline: '2027-02-15',
        instructions: 'Please evaluate methodology and originality thoroughly.'
      }
    });
    assert.equal(assignRes.statusCode, 200, 'Assignment returns 200');

    // Reviewer logs in and verifies assignment appears
    const revLogin = await request('POST', '/api/auth/login', {
      body: { username: 'reviewer1', password: 'review-one-27', requestedRole: 'reviewer' }
    });
    const revCookie = getCookie(revLogin.headers);

    const revAssignments = await request('GET', '/api/staff/reviewer/assignments', {
      headers: { Cookie: revCookie }
    });
    assert.equal(revAssignments.statusCode, 200);
    const assignedItem = revAssignments.body.find(s => s.submissionId === targetSub.id || s.id === targetSub.id);
    assert.ok(assignedItem, `Assigned paper ${targetSub.id} must be visible in reviewer1 dashboard`);

    // Reviewer submits review
    const submitReviewRes = await request('POST', `/api/staff/submissions/${targetSub.id}/reviews`, {
      headers: { Cookie: revCookie },
      body: {
        scores: { originality: 5, technicalQuality: 4, clarity: 5, relevance: 5, methodology: 4 },
        recommendation: 'accept',
        comments: 'Excellent methodology, robust numerical results, and clear contribution.',
        confidential: 'Recommended for best paper consideration.'
      }
    });
    assert.equal(submitReviewRes.statusCode, 200, 'Review submission returns 200');

    // Track Chair re-opens paper and verifies review is visible
    const chairReopen = await request('GET', `/api/staff/submissions/${targetSub.id}`, {
      headers: { Cookie: chairCookie }
    });
    assert.equal(chairReopen.statusCode, 200);
    assert.ok(chairReopen.body.reviews && chairReopen.body.reviews.length > 0, 'Submitted review must be reflected in Track Chair view');
    const submittedReview = chairReopen.body.reviews.find(r => r.reviewer === 'reviewer1' || r.reviewerUsername === 'reviewer1');
    assert.ok(submittedReview, 'Reviewer1 review is present');
    assert.equal(submittedReview.recommendation.toLowerCase(), 'accept');

    // Clean up test assignment and review to maintain idempotency across repeated audit runs
    store.update(targetSub.id, s => {
      s.reviewers = (s.reviewers || []).filter(r => r !== 'reviewer1');
      s.reviewerAssignments = (s.reviewerAssignments || []).filter(a => a.reviewerUsername !== 'reviewer1');
      s.reviews = (s.reviews || []).filter(r => r.reviewer !== 'reviewer1' && r.reviewerUsername !== 'reviewer1');
    });
  });

  // ==========================================
  // SECTION 11: TWO-STAGE FULL PAPER WORKFLOW
  // ==========================================
  await t.test('AUDIT 11: Two-Stage Full Paper Request & Upload Workflow', async () => {
    const chairLogin = await request('POST', '/api/auth/login', {
      body: { username: 'chair_ai', password: 'chair-pass-27', requestedRole: 'track_chair' }
    });
    const chairCookie = getCookie(chairLogin.headers);

    const chairSubs = await request('GET', '/api/staff/track-chair/submissions', {
      headers: { Cookie: chairCookie }
    });
    const targetSub = chairSubs.body.find(s => ['abstract_review', 'full_paper_due'].includes(s.status)) || chairSubs.body[0];
    const origSnapshot = JSON.parse(JSON.stringify(store.get(targetSub.id)));

    try {
      // Track Chair requests full paper
      const reqFullRes = await request('POST', `/api/staff/submissions/${targetSub.id}/request-full-paper`, {
        headers: { Cookie: chairCookie },
        body: {
          comments: 'Abstract screened successfully. Please submit full manuscript (6-8 pages IEEE/Springer format).',
          deadline: '2027-01-30'
        }
      });
      assert.equal(reqFullRes.statusCode, 200, 'Full paper request returns 200');
      assert.equal(reqFullRes.body.status, 'full_paper_due');

      // Author checks submissions
      const authorLogin = await request('POST', '/api/auth/login', {
        body: { username: 'admin', password: adminPass, requestedRole: 'admin' }
      });
      const adminCookie = getCookie(authorLogin.headers);

      const authorSubs = await request('GET', '/api/staff/my-submissions', {
        headers: { Cookie: adminCookie }
      });
      assert.equal(authorSubs.statusCode, 200);
      const subInAuthorView = authorSubs.body.find(s => s.id === targetSub.id);
      assert.ok(subInAuthorView, 'Paper visible in author view');
      assert.equal(subInAuthorView.status, 'full_paper_due');
      assert.ok(subInAuthorView.fullPaperRequest, 'Full paper request instructions present');
    } finally {
      // Restore submission state to maintain idempotency across repeated audit runs
      store.update(targetSub.id, s => {
        s.status = origSnapshot.status;
        s.fullPaperRequest = origSnapshot.fullPaperRequest;
        s.abstractScreening = origSnapshot.abstractScreening;
        s.history = origSnapshot.history;
      });
    }
  });
});
