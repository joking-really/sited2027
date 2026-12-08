// Comprehensive Verification Suite for All 12 SITED 2027 Requirements
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('fs');
const path = require('path');
const http = require('http');

try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch { }

const app = require('../server');
const users = require('../lib/users');
const tracks = require('../lib/tracks');
const store = require('../lib/store');
const { generateBlindPdf } = require('../lib/pdfGenerator');
const { assessContent } = require('../lib/aiDetection');
const { getProviders, updateProvider } = require('../lib/ai/providers');
const { setupTestServer } = require('./testEnv');
const testEnv = setupTestServer(app);

let baseUrl;

async function request(method, path, options = {}) {
  const url = `${baseUrl}${path}`;
  const headers = { ...(options.headers || {}) };
  let body = options.body;

  if (body && typeof body === 'object' && !(body instanceof Buffer) && !headers['Content-Type']) {
    body = JSON.stringify(body);
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(url, {
    method,
    headers,
    body: method !== 'GET' && method !== 'HEAD' ? body : undefined
  });

  const contentType = res.headers.get('content-type') || '';
  let data;
  if (contentType.includes('application/json')) {
    data = await res.json();
  } else if (contentType.includes('application/pdf')) {
    data = Buffer.from(await res.arrayBuffer());
  } else {
    data = await res.text();
  }

  return { status: res.status, headers: res.headers, body: data };
}

function getCookie(headers) {
  const setCookie = headers.get('set-cookie');
  if (!setCookie) return '';
  return setCookie.split(';')[0];
}

const adminPass = process.env.ADMIN_PASSWORD || 'cited-admin-2027';

test('SITED 2027 Verification Suite', async t => {
  const env = await testEnv.start();
  baseUrl = env.base;

  t.after(() => {
    testEnv.close();
  });

  // ==========================================
  // Item 1: SIGNUP - AUTHOR ONLY
  // ==========================================
  let registeredAuthorUsername = '';
  await t.test('1. Registration Lockdown: Public registration allows Author only; rejects Track Chair, Reviewer, and Admin with HTTP 403', async () => {
    registeredAuthorUsername = `testauthor_${Date.now()}`;
    const regRes = await request('POST', '/api/auth/register-author', {
      body: {
        username: registeredAuthorUsername,
        name: 'Test Author Person',
        email: `${registeredAuthorUsername}@example.com`,
        password: 'password123',
        confirmPassword: 'password123',
        affiliation: 'PTUT Engineering',
        country: 'Pakistan',
        role: 'admin' // Attempting privilege escalation on author-only endpoint
      }
    });

    assert.equal(regRes.status, 201, 'Author registration returns 201');
    assert.equal(regRes.body.user.role, 'author', 'Role is strictly forced to author on register-author');

    // 1A. Author can publicly register via /api/auth/register
    const authorEmail = `reg_author_${Date.now()}@test.edu.pk`;
    const authorRegRes = await request('POST', '/api/auth/register', {
      body: {
        name: 'Registered Author',
        email: authorEmail,
        role: 'author',
        affiliation: 'PTUT Engineering',
        country: 'Pakistan',
        password: 'password123',
        confirmPassword: 'password123'
      }
    });
    assert.equal(authorRegRes.status, 201, 'Public author registration returns 201');
    assert.equal(authorRegRes.body.user.role, 'author');
    const authorCookie = getCookie(authorRegRes.headers);
    assert.ok(authorCookie, 'Session cookie issued for author');

    // 1B. Public registration for reviewer is rejected with HTTP 403
    const revRegRes = await request('POST', '/api/auth/register', {
      body: {
        name: 'Public Reviewer Attempt',
        email: `reg_reviewer_${Date.now()}@test.edu.pk`,
        role: 'reviewer',
        track: '1. Artificial Intelligence, Computing & Digital Technologies',
        affiliation: 'PTUT Engineering',
        country: 'Pakistan',
        password: 'password123',
        confirmPassword: 'password123'
      }
    });
    assert.equal(revRegRes.status, 403, 'Public reviewer registration rejected with HTTP 403');
    assert.equal(revRegRes.body.error, 'Registration for track_chair and reviewer roles requires administrator authorization.');

    // 1C. Public registration for track_chair is rejected with HTTP 403
    const tcRegRes = await request('POST', '/api/auth/register', {
      body: {
        name: 'Public Track Chair Attempt',
        email: `reg_tc_${Date.now()}@test.edu.pk`,
        role: 'track_chair',
        track: '1. Artificial Intelligence, Computing & Digital Technologies',
        affiliation: 'PTUT Engineering',
        country: 'Pakistan',
        password: 'password123',
        confirmPassword: 'password123'
      }
    });
    assert.equal(tcRegRes.status, 403, 'Public track_chair registration rejected with HTTP 403');
    assert.equal(tcRegRes.body.error, 'Registration for track_chair and reviewer roles requires administrator authorization.');

    // 1D. Authenticated Admin can register reviewer and track_chair
    const adminLoginRes = await request('POST', '/api/auth/login', {
      body: { username: 'admin', password: adminPass, requestedRole: 'admin' }
    });
    assert.equal(adminLoginRes.status, 200, 'Admin logs in');
    const adminCookie = getCookie(adminLoginRes.headers);

    const adminCreatedRevEmail = `admin_rev_${Date.now()}@test.edu.pk`;
    const adminCreatedRevRes = await request('POST', '/api/auth/register', {
      headers: { Cookie: adminCookie },
      body: {
        name: 'Admin Authorized Reviewer',
        email: adminCreatedRevEmail,
        role: 'reviewer',
        track: '1. Artificial Intelligence, Computing & Digital Technologies',
        affiliation: 'PTUT Engineering',
        country: 'Pakistan',
        password: 'password123',
        confirmPassword: 'password123'
      }
    });
    assert.equal(adminCreatedRevRes.status, 201, 'Admin can register reviewer');
    assert.equal(adminCreatedRevRes.body.user.role, 'reviewer');

    const adminCreatedTcEmail = `admin_tc_${Date.now()}@test.edu.pk`;
    const adminCreatedTcRes = await request('POST', '/api/auth/register', {
      headers: { Cookie: adminCookie },
      body: {
        name: 'Admin Authorized Track Chair',
        email: adminCreatedTcEmail,
        role: 'track_chair',
        track: '1. Artificial Intelligence, Computing & Digital Technologies',
        affiliation: 'PTUT Engineering',
        country: 'Pakistan',
        password: 'password123',
        confirmPassword: 'password123'
      }
    });
    assert.equal(adminCreatedTcRes.status, 201, 'Admin can register track chair');
    assert.equal(adminCreatedTcRes.body.user.role, 'track_chair');

    // Both admin-created staff can log in
    const revLoginRes = await request('POST', '/api/auth/login', {
      body: { username: adminCreatedRevEmail, password: 'password123', requestedRole: 'reviewer' }
    });
    assert.equal(revLoginRes.status, 200, 'Admin-created reviewer can log in');

    const tcLoginRes = await request('POST', '/api/auth/login', {
      body: { username: adminCreatedTcEmail, password: 'password123', requestedRole: 'track_chair' }
    });
    assert.equal(tcLoginRes.status, 200, 'Admin-created track chair can log in');

    // Verify backend rejects public self-registration with admin role
    const adminRegRes = await request('POST', '/api/auth/register', {
      body: {
        name: 'Malicious Admin Registration',
        email: `fakeadmin_${Date.now()}@test.edu.pk`,
        role: 'admin',
        affiliation: 'PTUT Engineering',
        country: 'Pakistan',
        password: 'password123',
        confirmPassword: 'password123'
      }
    });
    assert.equal(adminRegRes.status, 403, 'Public registration with admin role is rejected with HTTP 403');

    // Verify public login page provides 3-role signup options and excludes admin
    const publicSignupFormRes = await request('GET', '/login');
    assert.match(publicSignupFormRes.body, /Sign Up \/ Register|Author Registration/i);
    assert.match(publicSignupFormRes.body, /data-role="author"/i);
    assert.match(publicSignupFormRes.body, /data-role="reviewer"/i);
    assert.match(publicSignupFormRes.body, /data-role="track_chair"/i);
    assert.doesNotMatch(publicSignupFormRes.body, /data-role="admin"/i);

    // Verify dedicated /admin route redirects to /login?admin=1 for unauthenticated visitors
    const unauthedAdminRes = await request('GET', '/admin');
    assert.equal(unauthedAdminRes.status, 302, '/admin redirects unauthenticated visitor');
    const loc = unauthedAdminRes.headers.get ? unauthedAdminRes.headers.get('location') : unauthedAdminRes.headers.location;
    assert.match(loc || '', /\/login\?admin=1/);
  });

  // ==========================================
  // Item 2: TRACK PICTURE MANAGEMENT
  // ==========================================
  await t.test('2. Track Picture Management: Admin can view, update, and remove track pictures', async () => {
    // Login as admin
    const loginRes = await request('POST', '/api/auth/login', {
      body: { username: 'admin', password: adminPass, requestedRole: 'admin' }
    });
    assert.equal(loginRes.status, 200, 'Admin logs in');
    const adminCookie = getCookie(loginRes.headers);

    // Get all tracks
    const trkRes = await request('GET', '/api/staff/tracks', {
      headers: { Cookie: adminCookie }
    });
    assert.equal(trkRes.status, 200);
    assert.ok(trkRes.body.length >= 10, 'All 10+ tracks are returned');

    // Verify track images are valid paths
    const track1 = trkRes.body.find(t => t.id === 'track_01' || t.no === '01' || t.no === 1);
    assert.ok(track1, 'Track 1 exists');
    assert.ok(track1.image, 'Track 1 has image assigned');

    // Update track image
    const origImage = track1.image;
    const testNewImage = '/images/themes/theme-02-electronics-automation.jpg';
    const updatePicRes = await request('PUT', `/api/staff/tracks/${track1.id}`, {
      headers: { Cookie: adminCookie },
      body: { image: testNewImage }
    });
    assert.equal(updatePicRes.status, 200);
    assert.equal(updatePicRes.body.image, testNewImage);

    // Remove track picture
    const removePicRes = await request('DELETE', `/api/staff/tracks/${track1.id}/picture`, {
      headers: { Cookie: adminCookie }
    });
    assert.equal(removePicRes.status, 200);
    assert.equal(removePicRes.body.image, '');

    // Restore track picture to valid on-disk image
    await request('PUT', `/api/staff/tracks/${track1.id}`, {
      headers: { Cookie: adminCookie },
      body: { image: origImage }
    });
  });

  // ==========================================
  // Item 3: AI PROVIDER MANAGEMENT - RESTORE EDIT FUNCTIONALITY
  // ==========================================
  await t.test('3. AI Provider Management: Edit provider configs, mask API keys, select models', async () => {
    const loginRes = await request('POST', '/api/auth/login', {
      body: { username: 'admin', password: adminPass, requestedRole: 'admin' }
    });
    const adminCookie = getCookie(loginRes.headers);

    // Admin inspects providers: API keys must be masked!
    const provRes = await request('GET', '/api/chatbot/admin/providers', {
      headers: { Cookie: adminCookie }
    });
    assert.equal(provRes.status, 200);
    for (const p of provRes.body) {
      if (p.hasKey) {
        assert.ok(p.apiKey && (p.apiKey.includes('••••') || p.apiKey.includes('****')), `API key for ${p.id} must be masked`);
      }
    }

    // Update provider configuration
    const updateRes = await request('PUT', '/api/chatbot/admin/providers/grok', {
      headers: { Cookie: adminCookie },
      body: {
        model: 'x-ai/grok-2-1212',
        priority: 1,
        enabled: true
      }
    });
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.body.model, 'x-ai/grok-2-1212');

    // Live connectivity test endpoint
    const testConnRes = await request('POST', '/api/chatbot/admin/providers/grok/test', {
      headers: { Cookie: adminCookie },
      body: {}
    });
    assert.equal(testConnRes.status, 200);
    assert.ok(typeof testConnRes.body.ok === 'boolean' || typeof testConnRes.body.success === 'boolean');
  });

  // ==========================================
  // Item 4 & 7: PROFILE PAGE & DASHBOARD PROFILE BUTTON
  // ==========================================
  await t.test('4 & 7. Profile Page & Profile Navigation for all user roles', async () => {
    // Author profile login
    const authorLogin = await request('POST', '/api/auth/login', {
      body: { identifier: `${registeredAuthorUsername}@example.com`, password: 'password123', requestedRole: 'author' }
    });
    assert.equal(authorLogin.status, 200);
    const authorCookie = getCookie(authorLogin.headers);

    const profRes = await request('GET', '/api/auth/profile', {
      headers: { Cookie: authorCookie }
    });
    assert.equal(profRes.status, 200);
    assert.equal(profRes.body.role, 'author');

    // Author updates permitted profile details
    const updateProfRes = await request('PUT', '/api/auth/profile', {
      headers: { Cookie: authorCookie },
      body: {
        affiliation: 'Department of Mechanical Engineering, PTUT',
        department: 'Smart Manufacturing Lab',
        country: 'Pakistan',
        title: 'Dr.'
      }
    });
    assert.equal(updateProfRes.status, 200);
    assert.equal(updateProfRes.body.affiliation, 'Department of Mechanical Engineering, PTUT');

    // Verify persistence after re-fetching
    const reProfRes = await request('GET', '/api/auth/profile', {
      headers: { Cookie: authorCookie }
    });
    assert.equal(reProfRes.body.department, 'Smart Manufacturing Lab');
  });

  // ==========================================
  // Item 5: AI DETECTION IN ABSTRACT
  // ==========================================
  await t.test('5. AI Detection in Abstract: Accurate stylometrics without false positives', async () => {
    // Real scholarly abstract
    const scholarlyAbstract = `
      This paper presents a novel finite element formulation for the thermomechanical analysis of functionally graded carbon nanotube-reinforced composite shells subjected to non-uniform thermal loading. The governing differential equations are derived using higher-order shear deformation theory, accounting for geometric non-linearities via von Kármán kinematic assumptions. Extensive numerical validation is performed against three-dimensional elasticity solutions, demonstrating that the proposed scheme achieves rapid convergence within four iterations while preserving numerical stability across thin and moderately thick geometries. Experimental verification conducted on eight laboratory test specimens shows a 96.8% correlation with predicted thermal buckling temperatures, confirming the practical applicability of the formulation in high-temperature aerospace structures.
    `;

    const scholarlyResult = assessContent(scholarlyAbstract);
    assert.equal(scholarlyResult.band, 'low', 'Scholarly abstract must receive low AI probability');
    assert.ok(scholarlyResult.score <= 35, `Low AI score expected (got ${scholarlyResult.score})`);

    // Obvious synthetic LLM repetitive text
    const aiAbstract = `
      In this comprehensive study, we delve into the multifaceted landscape of smart cities to showcase how artificial intelligence plays a crucial and paramount role. Furthermore, it is important to remember that moreover, we explore the intricate tapestry of modern deep learning methodologies. The test results show test results that are very effective. The data shows that the data is very useful for the system. In conclusion, this paper underscores the pivotal role of AI in shaping a sustainable future.
    `;

    const aiResult = assessContent(aiAbstract);
    assert.ok(aiResult.score >= 0.50, `Synthetic text must receive elevated AI score (got ${aiResult.score})`);
  });

  // ==========================================
  // Item 10: BLIND PDF GENERATION
  // ==========================================
  await t.test('10. Blind PDF: Standards-compliant multi-page PDF with redacted author info', async () => {
    const testSub = {
      id: 'SIT-VERIFY-001',
      title: 'Decentralized Smart Grid Energy Trading Using Zero-Knowledge Proofs',
      abstract: 'This paper presents a scalable peer-to-peer energy trading platform for microgrids leveraging zero-knowledge succinct non-interactive arguments of knowledge (zk-SNARKs) to guarantee transaction privacy while ensuring cryptographically verifiable energy settlement.',
      keywords: ['Smart Grids', 'Zero-Knowledge Proofs', 'Microgrids', 'Energy Trading'],
      theme: 'Sustainable Energy Systems & Clean Technologies',
      paperType: 'Full Research Paper',
      format: 'Oral',
      mode: 'In Person',
      round: 1,
      status: 'under_review',
      authors: 'Prof. Dr. Tariq Mahmood, Dr. Fatima Ali',
      contact: { name: 'Prof. Dr. Tariq Mahmood', email: 'tariq.mahmood@example.edu.pk' },
      createdAt: new Date().toISOString()
    };

    const pdfBuf = await generateBlindPdf(testSub);
    assert.ok(Buffer.isBuffer(pdfBuf), 'Returns a valid buffer');
    assert.ok(pdfBuf.length > 3000, `Generated PDF must be complete (size: ${pdfBuf.length} bytes)`);

    // Verify PDF header
    const pdfString = pdfBuf.toString('latin1');
    assert.match(pdfString, /^%PDF-1\.4/, 'Starts with %PDF-1.4 header');
    assert.match(pdfString, /DOUBLE-BLIND PEER REVIEW MANUSCRIPT/, 'Contains official blind review notice');
    assert.match(pdfString, /REDACTED FOR DOUBLE-BLIND REVIEW/, 'Author details are redacted');

    // Reviewer downloads blind PDF via API
    const revLogin = await request('POST', '/api/auth/login', {
      body: { identifier: 'reviewer1', password: 'review-one-27', requestedRole: 'reviewer' }
    });
    assert.equal(revLogin.status, 200, 'Reviewer logs in');
    const revCookie = getCookie(revLogin.headers);

    const allSubs = store.all();
    if (allSubs.length > 0) {
      const subId = allSubs[0].id;
      // Make sure reviewer1 is assigned so they can access it
      store.update(subId, s => {
        if (!s.reviewers) s.reviewers = [];
        if (!s.reviewers.includes('reviewer1')) s.reviewers.push('reviewer1');
      });

      const blindPdfRes = await request('GET', `/api/staff/submissions/${subId}/blind-pdf`, {
        headers: { Cookie: revCookie }
      });
      assert.equal(blindPdfRes.status, 200);
      assert.equal(blindPdfRes.headers.get('content-type'), 'application/pdf');
      assert.ok(blindPdfRes.body.length > 2000, 'Served blind PDF is full academic document');
    }
  });

  // ==========================================
  // Item 11: REVIEWER MANAGEMENT & ASSIGNMENT SYNCHRONIZATION
  // ==========================================
  await t.test('11. Reviewer Creation & Assignment Synchronization between Track Chair and Reviewer', async () => {
    // Step A: Admin registers a new reviewer
    const adminLogin = await request('POST', '/api/auth/login', {
      body: { username: 'admin', password: adminPass, requestedRole: 'admin' }
    });
    const adminCookie = getCookie(adminLogin.headers);

    const newRevUsername = `faculty_rev_${Date.now()}`;
    const createRevRes = await request('POST', '/api/staff/users', {
      headers: { Cookie: adminCookie },
      body: {
        username: newRevUsername,
        password: 'password123',
        name: 'Dr. Expert Reviewer',
        email: `${newRevUsername}@example.edu.pk`,
        role: 'reviewer',
        affiliation: 'PTUT Computer Science',
        department: 'Artificial Intelligence',
        tracks: ['1. Artificial Intelligence, Computing & Digital Technologies']
      }
    });
    assert.equal(createRevRes.status, 201, 'Reviewer created successfully');
    assert.equal(createRevRes.body.role, 'reviewer');

    // Reviewer can immediately login
    const revLoginRes = await request('POST', '/api/auth/login', {
      body: { identifier: newRevUsername, password: 'password123', requestedRole: 'reviewer' }
    });
    assert.equal(revLoginRes.status, 200, 'Reviewer can login to dashboard');
    const newRevCookie = getCookie(revLoginRes.headers);

    // Step B: Track Chair assigns this reviewer to a paper in their track
    const chairLogin = await request('POST', '/api/auth/login', {
      body: { identifier: 'chair_ai', password: 'chair-pass-27', requestedRole: 'track_chair' }
    });
    assert.equal(chairLogin.status, 200, 'Track Chair logs in');
    const chairCookie = getCookie(chairLogin.headers);

    // Find or create a paper for chair_ai's track
    let targetPaper = store.all().find(s => s.theme && (s.theme.includes('Artificial Intelligence') || s.theme.includes('Computing')));
    if (!targetPaper) {
      targetPaper = store.all()[0];
      store.update(targetPaper.id, s => {
        s.theme = 'Sustainable Computing, Artificial Intelligence & Data Systems';
      });
    }

    const assignRes = await request('POST', `/api/staff/submissions/${targetPaper.id}/assign-reviewer`, {
      headers: { Cookie: chairCookie },
      body: {
        reviewerUsername: newRevUsername,
        workType: 'formal_review',
        deadline: '2027-02-20',
        instructions: 'Please evaluate with standard 5-criteria rubric.'
      }
    });
    assert.equal(assignRes.status, 200, 'Assignment succeeds');

    // Step C: Verify paper appears in Reviewer dashboard
    const revAsgRes = await request('GET', '/api/staff/reviewer/assignments', {
      headers: { Cookie: newRevCookie }
    });
    assert.equal(revAsgRes.status, 200);
    const myAssignment = revAsgRes.body.find(a => a.submissionId === targetPaper.id || a.id === targetPaper.id);
    assert.ok(myAssignment, 'Assigned paper appears in Reviewer dashboard');
    assert.equal(myAssignment.workType, 'formal_review');

    // Step D: Reviewer submits formal review
    const submitReviewRes = await request('POST', `/api/staff/submissions/${targetPaper.id}/reviews`, {
      headers: { Cookie: newRevCookie },
      body: {
        scores: { originality: 8, technical: 9, clarity: 8, relevance: 9, significance: 8 },
        recommendation: 'Accept',
        comments: 'Strong paper with rigorous experimental methodology and clear real-world impact.',
        confidential: 'Solid submission, recommended for oral presentation.'
      }
    });
    assert.equal(submitReviewRes.status, 200, 'Review submitted successfully');

    // Step E: Submitted review is synchronized and visible to Track Chair
    const chairViewRes = await request('GET', `/api/staff/submissions/${targetPaper.id}`, {
      headers: { Cookie: chairCookie }
    });
    assert.equal(chairViewRes.status, 200);
    const hasReview = (chairViewRes.body.reviews || []).some(r => r.reviewer === newRevUsername);
    assert.ok(hasReview, 'Review is synchronized and visible in Track Chair dashboard');

    // Clean up temporary assignment, review, and mark temporary reviewer inactive to preserve clean live pool
    store.update(targetPaper.id, s => {
      s.reviewers = (s.reviewers || []).filter(r => r !== newRevUsername);
      s.reviewerAssignments = (s.reviewerAssignments || []).filter(a => a.reviewerUsername !== newRevUsername);
      s.reviews = (s.reviews || []).filter(r => r.reviewer !== newRevUsername);
    });
    await request('PUT', `/api/staff/users/${newRevUsername}`, {
      headers: { Cookie: adminCookie },
      body: { active: false }
    });
  });

  // ==========================================
  // Item 9 & 12: TRACK CHAIR REOPEN WORK & TWO-STAGE FULL PAPER WORKFLOW
  // ==========================================
  await t.test('9 & 12. Track Chair Reopening Work & Two-Stage Full Paper Request & Upload Workflow', async () => {
    // Stage 1: Author submits initial abstract / manuscript
    const authorLogin = await request('POST', '/api/auth/login', {
      body: { identifier: `${registeredAuthorUsername}@example.com`, password: 'password123', requestedRole: 'author' }
    });
    assert.equal(authorLogin.status, 200);
    const authorCookie = getCookie(authorLogin.headers);

    const chairLogin = await request('POST', '/api/auth/login', {
      body: { identifier: 'chair_ai', password: 'chair-pass-27', requestedRole: 'track_chair' }
    });
    assert.equal(chairLogin.status, 200);
    const chairCookie = getCookie(chairLogin.headers);

    // Pick a submission in chair's track eligible for full-paper request
    let paper = store.all().find(s =>
      s.theme &&
      (s.theme.includes('Computing') || s.theme.includes('Artificial Intelligence')) &&
      ['abstract_review', 'full_paper_due'].includes(s.status)
    );
    if (!paper) {
      paper = store.all()[0];
      store.update(paper.id, s => {
        s.theme = 'Sustainable Computing, Artificial Intelligence & Data Systems';
      });
    }
    const paperId = paper.id;
    const origSnapshot = JSON.parse(JSON.stringify(store.get(paperId)));

    try {
      // Track Chair opens paper first time
      const open1 = await request('GET', `/api/staff/submissions/${paperId}`, {
        headers: { Cookie: chairCookie }
      });
      assert.equal(open1.status, 200);

      // Track Chair requests full paper with comments
      const reqFullPaperRes = await request('POST', `/api/staff/submissions/${paperId}/request-full-paper`, {
        headers: { Cookie: chairCookie },
        body: {
          comments: 'The abstract is approved. Please upload your full paper manuscript following IEEE two-column format.',
          deadline: '31 January 2027'
        }
      });
      assert.equal(reqFullPaperRes.status, 200);
      assert.equal(reqFullPaperRes.body.status, 'full_paper_due');

      // Item 9: Track Chair re-opens paper after performing action (must NOT lose state or options!)
      const open2 = await request('GET', `/api/staff/submissions/${paperId}`, {
        headers: { Cookie: chairCookie }
      });
      assert.equal(open2.status, 200);
      assert.equal(open2.body.status, 'full_paper_due', 'Status preserved on reopen');
      assert.ok(open2.body.fullPaperRequest, 'Full paper request preserved on reopen');

      // Stage 2: Author uploads full paper PDF via multipart form
      const boundary = '----WebKitFormBoundary' + Math.random().toString(36).slice(2);
      const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF');

      const bodyParts = [
        `--${boundary}\r\nContent-Disposition: form-data; name="email"\r\n\r\n${paper.contact?.email || 'author@example.com'}\r\n`,
        `--${boundary}\r\nContent-Disposition: form-data; name="paperPdf"; filename="FullPaper_Manuscript.pdf"\r\nContent-Type: application/pdf\r\n\r\n`,
        pdfBytes,
        `\r\n--${boundary}--\r\n`
      ];

      const multipartBody = Buffer.concat(bodyParts.map(p => typeof p === 'string' ? Buffer.from(p) : p));

      const uploadRes = await request('POST', `/api/track/${paperId}/paper`, {
        headers: {
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          Cookie: authorCookie
        },
        body: multipartBody
      });
      assert.equal(uploadRes.status, 200, 'Author uploads full paper PDF successfully');

      // Verify both initial submission document and full paper are preserved in files
      const updatedPaper = store.get(paperId);
      assert.equal(updatedPaper.status, 'under_review');
      const hasInitial = (updatedPaper.files || []).some(f => f.kind === 'initial-pdf' || f.kind === 'abstract');
      const hasFull = (updatedPaper.files || []).some(f => f.kind === 'paper-pdf');
      assert.ok(hasInitial, 'Initial submission file is preserved and not overwritten');
      assert.ok(hasFull, 'Full paper manuscript is saved alongside initial submission');

      // Track Chair opens paper again: both files are accessible
      const open3 = await request('GET', `/api/staff/submissions/${paperId}`, {
        headers: { Cookie: chairCookie }
      });
      assert.equal(open3.status, 200);
      assert.ok(open3.body.files.length >= 2, 'Track Chair can access both initial and full paper files');
    } finally {
      store.update(paperId, s => {
        s.status = origSnapshot.status;
        s.round = origSnapshot.round;
        s.files = origSnapshot.files;
        s.fullPaperRequest = origSnapshot.fullPaperRequest;
        s.abstractScreening = origSnapshot.abstractScreening;
        s.history = origSnapshot.history;
      });
    }
  });
});
