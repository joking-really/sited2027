const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setupIsolatedDataEnv } = require('../helpers/dataIsolation');
const env = setupIsolatedDataEnv();
const app = require('../../../server');
const { createTestServer } = require('../helpers/testServer');
const { ApiClient } = require('../helpers/apiClient');
const { assertStatus } = require('../helpers/assertions');

describe('Tier 1: Feature F15 - Standardized Contextual Error Handling & Stack Sanitization', () => {
  let serverEnv, base, anonClient, adminClient;

  before(async () => {
    serverEnv = createTestServer(app);
    const started = await serverEnv.start();
    base = started.base;
    anonClient = ApiClient.asAnonymous(base, serverEnv.fetch);
    adminClient = await ApiClient.asAdmin(base, serverEnv.fetch);
  });

  after(async () => {
    await serverEnv.close();
    env.cleanup();
  });

  it('1. Form validation error returns HTTP 400 with structured problems array without stack traces', async () => {
    const res = await anonClient.postMultipart('/api/submissions', { title: '' }, {});
    assertStatus(res, 400);
    assert.ok(Array.isArray(res.body?.problems), 'Response must contain problems array');
    assert.ok(res.body.problems.length > 0, 'Problems array must contain specific validation errors');
    assert.equal(res.body?.stack, undefined, 'Stack trace must not be exposed');
    assert.ok(!JSON.stringify(res.body).includes('node_modules'), 'Internal path names must not be leaked');
  });

  it('2. Malformed JSON payload returns clean HTTP 400 without stack dump', async () => {
    const res = await serverEnv.fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"username": "admin", invalid_json}'
    });
    const data = await res.json();
    assert.equal(res.status, 400);
    assert.equal(data?.error, 'The request was not valid JSON.');
    assert.equal(data?.stack, undefined, 'Stack trace must not be exposed');
    assert.ok(!JSON.stringify(data).includes('SyntaxError: Unexpected token'), 'Raw parser exception must not be dumped');
  });

  it('3. Missing resource returns HTTP 404 with clean JSON error object', async () => {
    const res = await adminClient.get('/api/staff/submissions/NON_EXISTENT_SUBMISSION_ID_12345');
    assertStatus(res, 404);
    assert.ok(res.body?.error, 'Error message must be present in 404 response');
    assert.equal(res.body?.stack, undefined, 'Stack trace must not be exposed on 404');
    assert.ok(!JSON.stringify(res.body).includes('node_modules'), 'Filesystem path must not be leaked');
  });

  it('4. Field-level auth errors provide actionable, user-friendly guidance', async () => {
    const res = await anonClient.post('/api/auth/login', { username: '', password: '' });
    assertStatus(res, 400);
    assert.ok(res.body?.error, 'Error message must be present');
    assert.ok(
      String(res.body.error).toLowerCase().includes('please enter both'),
      `Expected helpful error message, got: ${res.body.error}`
    );
    assert.equal(res.body?.stack, undefined, 'Stack trace must not be exposed');
  });

  it('5. Registration validation errors provide contextual field guidance', async () => {
    const res = await anonClient.post('/api/auth/register', {
      name: 'A', // Too short
      username: 'validuser',
      email: 'not-an-email',
      password: '123', // Too short
      confirmPassword: '456', // Mismatch
      affiliation: ''
    });
    assertStatus(res, 400);
    assert.ok(res.body?.error, 'Error message must be present');
    assert.ok(typeof res.body.error === 'string', 'Error must be a user-friendly string');
    assert.equal(res.body?.stack, undefined, 'Stack trace must not be exposed');
    assert.ok(!JSON.stringify(res.body).includes('node_modules'), 'Internal filesystem paths must not be leaked');
  });

  it('6. Route not found (404) returns standardized error response without server stack', async () => {
    const res = await anonClient.get('/api/non-existent-endpoint-route-check');
    assertStatus(res, 404);
    assert.equal(res.body?.stack, undefined, 'Stack trace must not be exposed on unknown route');
    assert.ok(!JSON.stringify(res.body).includes('node_modules'), 'Internal path names must not be leaked');
  });
});
