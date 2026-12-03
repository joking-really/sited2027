const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch { }

const app = require('../server');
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
    body: method !== 'GET' && method !== 'HEAD' ? body : undefined,
    redirect: 'manual'
  });

  const contentType = res.headers.get('content-type') || '';
  let data;
  if (contentType.includes('application/json')) {
    data = await res.json();
  } else {
    data = await res.text();
  }

  return { status: res.status, headers: res.headers, body: data };
}

function getCookie(headers) {
  const setCookie = headers.get('set-cookie');
  if (!setCookie) return null;
  return setCookie.split(';')[0];
}

async function runTests() {
  const started = await testEnv.start();
  baseUrl = started.base;
  const adminPass = process.env.ADMIN_PASSWORD || 'secret-admin-pass-27';

  try {
    console.log('====================================================');
    console.log('SITED 2027 Auth & Submission Flow Verification Suite');
    console.log('====================================================\n');

    // Test 1: Simplified /login Sign In Form
    console.log('--- Test 1: Simplified /login Sign In Form ---');
    const loginHtmlRes = await request('GET', '/login');
    assert.equal(loginHtmlRes.status, 200, '/login returns 200 OK');
    
    // Check that the 4 role chips are completely removed from sign in tab
    assert.doesNotMatch(loginHtmlRes.body, /Author Login/i, 'Sign in tab must NOT have "Author Login" chip');
    assert.doesNotMatch(loginHtmlRes.body, /Track Chair Login/i, 'Sign in tab must NOT have "Track Chair Login" chip');
    assert.doesNotMatch(loginHtmlRes.body, /Reviewer Login/i, 'Sign in tab must NOT have "Reviewer Login" chip');
    assert.doesNotMatch(loginHtmlRes.body, /Admin Login/i, 'Sign in tab must NOT have "Admin Login" chip');
    console.log('[PASS] Role selector chips removed from /login Sign In tab');

    // Test unified login without specifying any role in the request body
    const accountsToTest = [
      { username: 'author1', pass: 'author-pass-27', expectedRole: 'author' },
      { username: 'reviewer1', pass: 'review-one-27', expectedRole: 'reviewer' },
      { username: 'chair_ai', pass: 'chair-pass-27', expectedRole: 'track_chair' },
      { username: 'admin', pass: adminPass, expectedRole: 'admin' }
    ];

    for (const acc of accountsToTest) {
      const loginRes = await request('POST', '/api/auth/login', {
        body: { username: acc.username, password: acc.pass } // NO role specified!
      });
      assert.equal(loginRes.status, 200, `Login for ${acc.username} without role parameter succeeds`);
      assert.equal(loginRes.body.role, acc.expectedRole, `Backend correctly detected role as ${acc.expectedRole}`);
      const cookie = getCookie(loginRes.headers);
      assert.ok(cookie, `Session cookie issued for ${acc.username}`);

      const meRes = await request('GET', '/api/auth/me', { headers: { Cookie: cookie } });
      assert.equal(meRes.body.role, acc.expectedRole);
      console.log(`[PASS] Unified login works for ${acc.username} -> auto-detected role: ${acc.expectedRole}`);
    }

    // Test 2: Restrict Sign Up to 3 Public Roles (Admin removed)
    console.log('\n--- Test 2: Restrict Sign Up Role Options to 3 Roles ---');
    assert.match(loginHtmlRes.body, /data-role="author"/i, 'Signup has Author option');
    assert.match(loginHtmlRes.body, /data-role="reviewer"/i, 'Signup has Reviewer option');
    assert.match(loginHtmlRes.body, /data-role="track_chair"/i, 'Signup has Track Chair option');
    assert.doesNotMatch(loginHtmlRes.body, /data-role="admin"/i, 'Signup must NOT have Administrator option');
    console.log('[PASS] Public signup options only include Author, Reviewer, Track Chair (Admin removed)');

    // Test that attempting public registration with role 'admin' fails with 403
    const badAdminReg = await request('POST', '/api/auth/register', {
      body: {
        name: 'Hacker Admin',
        email: `fakeadmin_${Date.now()}@test.edu.pk`,
        role: 'admin',
        affiliation: 'Malicious Org',
        country: 'Pakistan',
        password: 'password123',
        confirmPassword: 'password123'
      }
    });
    assert.equal(badAdminReg.status, 403, 'Public registration with admin role is rejected with HTTP 403');
    assert.match(badAdminReg.body.error, /Administrator accounts cannot be created via public registration/i);
    console.log('[PASS] Backend registration rejects public admin registration with HTTP 403');

    // Test public registration: author succeeds, reviewer and track_chair rejected with 403
    const pubAuthorRes = await request('POST', '/api/auth/register', {
      body: {
        name: 'Test Public Author',
        email: `public_author_${Date.now()}@test.edu.pk`,
        role: 'author',
        affiliation: 'PTUT Lahore',
        country: 'Pakistan',
        password: 'password123',
        confirmPassword: 'password123'
      }
    });
    assert.equal(pubAuthorRes.status, 201, 'Public registration as author returns 201');
    assert.equal(pubAuthorRes.body.user.role, 'author', 'User role set to author');
    console.log('[PASS] Public registration for author succeeds');

    for (const r of ['reviewer', 'track_chair']) {
      const regRes = await request('POST', '/api/auth/register', {
        body: {
          name: `Test Public ${r}`,
          email: `public_${r}_${Date.now()}@test.edu.pk`,
          role: r,
          affiliation: 'PTUT Lahore',
          country: 'Pakistan',
          password: 'password123',
          confirmPassword: 'password123',
          track: '1. Artificial Intelligence, Computing & Digital Technologies'
        }
      });
      assert.equal(regRes.status, 403, `Public registration as ${r} rejected with 403`);
      assert.equal(regRes.body.error, 'Registration for track_chair and reviewer roles requires administrator authorization.');
      console.log(`[PASS] Public registration for ${r} correctly rejected with HTTP 403`);
    }

    // Authenticated admin can register staff
    const adminLoginRes = await request('POST', '/api/auth/login', {
      body: { username: 'admin', password: adminPass }
    });
    const staffAdminCookie = getCookie(adminLoginRes.headers);

    for (const r of ['reviewer', 'track_chair']) {
      const staffRegRes = await request('POST', '/api/auth/register', {
        headers: { Cookie: staffAdminCookie },
        body: {
          name: `Admin Registered ${r}`,
          email: `admin_${r}_${Date.now()}@test.edu.pk`,
          role: r,
          affiliation: 'PTUT Lahore',
          country: 'Pakistan',
          password: 'password123',
          confirmPassword: 'password123',
          track: '1. Artificial Intelligence, Computing & Digital Technologies'
        }
      });
      assert.equal(staffRegRes.status, 201, `Admin registration as ${r} returns 201`);
      assert.equal(staffRegRes.body.user.role, r, `User role set to ${r}`);
      console.log(`[PASS] Admin registration for ${r} succeeds`);
    }

    // Test 3: Dedicated /admin Route
    console.log('\n--- Test 3: Dedicated /admin Route ---');
    // Unauthenticated visitor
    const unauthAdmin = await request('GET', '/admin');
    assert.equal(unauthAdmin.status, 302, 'Unauthenticated /admin redirects');
    assert.match(unauthAdmin.headers.get('location') || '', /\/login\?admin=1/, 'Redirects to /login?admin=1');
    console.log('[PASS] /admin redirects unauthenticated visitor to /login?admin=1');

    // Authenticated Admin visitor
    const adminLogin = await request('POST', '/api/auth/login', {
      body: { username: 'admin', password: adminPass }
    });
    const adminCookie = getCookie(adminLogin.headers);
    const authedAdmin = await request('GET', '/admin', { headers: { Cookie: adminCookie } });
    assert.equal(authedAdmin.status, 302, 'Authenticated admin visiting /admin redirects');
    assert.equal(authedAdmin.headers.get('location'), '/dashboard', 'Redirects directly to /dashboard');
    console.log('[PASS] /admin redirects authenticated admin directly to /dashboard');

    // Check /login?admin=1 HTML
    const adminLoginPage = await request('GET', '/login?admin=1');
    assert.equal(adminLoginPage.status, 200);
    console.log('[PASS] /login?admin=1 renders successfully');

    // Test 4: Sign Up / Login Popup on /submit
    console.log('\n--- Test 4: Sign Up / Login Popup on /submit ---');
    const submitPage = await request('GET', '/submit');
    assert.equal(submitPage.status, 200, '/submit returns 200');

    // Check that the modal markup exists in /submit HTML
    assert.match(submitPage.body, /id="submitAuthModal"/, '/submit contains submitAuthModal dialog');
    assert.match(submitPage.body, /id="modalSignupForm"/, '/submit modal contains signup form');
    assert.match(submitPage.body, /id="modalSigninForm"/, '/submit modal contains signin form');
    assert.match(submitPage.body, /Author Account Required/i, '/submit modal contains "Author Account Required"');
    assert.match(submitPage.body, /id="modalAuthorAffiliation"/, '/submit modal contains affiliation field');
    console.log('[PASS] /submit contains Author Account Required modal with Sign Up and Sign In tabs');

    // Test registration and session from author signup
    const newAuthorEmail = `author_modal_${Date.now()}@test.edu.pk`;
    const modalAuthorReg = await request('POST', '/api/auth/register', {
      body: {
        name: 'Dr. Modal Author',
        email: newAuthorEmail,
        role: 'author',
        affiliation: 'PTUT Software Engineering',
        country: 'Pakistan',
        password: 'password123',
        confirmPassword: 'password123'
      }
    });
    assert.equal(modalAuthorReg.status, 201);
    const newAuthorCookie = getCookie(modalAuthorReg.headers);
    assert.ok(newAuthorCookie, 'Session cookie issued upon author registration');

    const authorMeRes = await request('GET', '/api/auth/me', { headers: { Cookie: newAuthorCookie } });
    assert.equal(authorMeRes.status, 200);
    assert.equal(authorMeRes.body.name, 'Dr. Modal Author');
    assert.equal(authorMeRes.body.email, newAuthorEmail);
    assert.equal(authorMeRes.body.affiliation, 'PTUT Software Engineering');
    console.log('[PASS] Author registration from modal creates account, issues session, and provides profile details for pre-filling');

    console.log('\n====================================================');
    console.log('All Auth & Submission Flow Tests Passed Successfully!');
    console.log('====================================================\n');
  } finally {
    testEnv.close();
  }
}

runTests().catch(err => {
  console.error('Test failed:', err);
  process.exit(1);
});
