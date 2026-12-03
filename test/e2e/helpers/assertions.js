const assert = require('node:assert/strict');

function assertStatus(res, expectedStatus, message = '') {
  const actual = res ? res.status : null;
  const errorDetails = res && res.body ? (typeof res.body === 'object' ? JSON.stringify(res.body) : res.body) : '';
  assert.equal(
    actual,
    expectedStatus,
    `${message ? message + ' - ' : ''}Expected HTTP ${expectedStatus}, received ${actual}. Details: ${errorDetails}`
  );
}

function assertSuccess(res, message = '') {
  const actual = res ? res.status : null;
  const ok = actual >= 200 && actual < 300;
  const errorDetails = res && res.body ? (typeof res.body === 'object' ? JSON.stringify(res.body) : res.body) : '';
  assert.ok(
    ok,
    `${message ? message + ' - ' : ''}Expected 2xx success status, received ${actual}. Details: ${errorDetails}`
  );
}

function assertProblemsContain(res, expectedSubstring) {
  assert.equal(res.status, 400, `Expected HTTP 400 Bad Request, got ${res.status}`);
  const problems = res.body?.problems || [];
  const found = problems.some(p => String(p).toLowerCase().includes(expectedSubstring.toLowerCase()));
  assert.ok(
    found,
    `Expected problems array to contain "${expectedSubstring}", but got: ${JSON.stringify(problems)}`
  );
}

function assertForbidden(res, message = '') {
  const actual = res ? res.status : null;
  assert.ok(
    actual === 401 || actual === 403,
    `${message ? message + ' - ' : ''}Expected HTTP 401 or 403, got ${actual}`
  );
}

module.exports = {
  assertStatus,
  assertSuccess,
  assertProblemsContain,
  assertForbidden
};
