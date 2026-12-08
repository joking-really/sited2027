const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const { setupIsolatedDataEnv } = require('../helpers/dataIsolation');
const env = setupIsolatedDataEnv();

const app = require('../../../server');
const { createTestServer } = require('../helpers/testServer');
const { ApiClient } = require('../helpers/apiClient');
const {
  generateAbstract,
  generateTitle,
  samplePdfBuffer,
  sampleSubmissionFields,
  createUniqueAuthor
} = require('../helpers/fixtures');
const { assertStatus, assertSuccess, assertForbidden } = require('../helpers/assertions');

describe('Tier 4: Scenario 3 - Conflict-of-Interest & Duplicate Safeguards', () => {
  let serverEnv;
  let base;
  let anonClient;
  let adminClient;
  let chairAiClient;
  let chairCivilClient;
  let authorClient;

  let coiSubmissionId;
  let standardSubmissionId;

  before(async () => {
    serverEnv = createTestServer(app);
    const started = await serverEnv.start();
    base = started.base;

    anonClient = ApiClient.asAnonymous(base, serverEnv.fetch);
    adminClient = await ApiClient.asAdmin(base, serverEnv.fetch);
    chairAiClient = await ApiClient.asTrackChair(base, 'chair_ai', serverEnv.fetch);
    chairCivilClient = await ApiClient.asTrackChair(base, 'chair_civil', serverEnv.fetch);
    authorClient = await ApiClient.asAuthor(base, 'author1', serverEnv.fetch);

    // Create a paper where reviewer1 (Dr. Muhammad Imran) is listed as a co-author (Conflict of Interest)
    const coiSub = await authorClient.postMultipart(
      '/api/submissions',
      {
        ...sampleSubmissionFields,
        title: 'COI Research on Federated AI ' + generateTitle(4),
        abstract: generateAbstract(220),
        theme: '1. Artificial Intelligence, Computing & Digital Technologies',
        authors: 'Dr. Bilal Ahmed (PTUT Lahore); Dr. Muhammad Imran (PTUT Lahore)',
        contactEmail: 'author1_coi@ptut.edu.pk'
      },
      { abstractFile: [samplePdfBuffer, 'paper.pdf'] }
    );
    assertStatus(coiSub, 201);
    coiSubmissionId = coiSub.body.id;

    // Create a standard paper without COI
    const stdSub = await authorClient.postMultipart(
      '/api/submissions',
      {
        ...sampleSubmissionFields,
        title: 'Standard Independent Study ' + generateTitle(4),
        abstract: generateAbstract(220),
        theme: '1. Artificial Intelligence, Computing & Digital Technologies',
        authors: 'Dr. Bilal Ahmed (PTUT Lahore); Dr. Usman (PTUT Lahore)',
        contactEmail: 'author1_std@ptut.edu.pk'
      },
      { abstractFile: [samplePdfBuffer, 'paper.pdf'] }
    );
    assertStatus(stdSub, 201);
    standardSubmissionId = stdSub.body.id;
  });

  after(async () => {
    await serverEnv.close();
    env.cleanup();
  });

  it('1. Safeguard: Duplicate email registration is strictly rejected with HTTP 400', async () => {
    const res = await anonClient.post('/api/auth/register', {
      name: 'Duplicate Imran',
      username: `mimran_${Date.now()}`,
      email: 'm.imran@ptut.edu.pk', // Matches reviewer1 email
      password: 'password123',
      confirmPassword: 'password123',
      affiliation: 'PTUT',
      role: 'author'
    });
    assertStatus(res, 400);
    assert.ok(String(res.body?.error || '').toLowerCase().includes('already exists'));
  });

  it('2. Safeguard: Duplicate username registration is rejected', async () => {
    const res = await anonClient.post('/api/auth/register', {
      name: 'Duplicate Reviewer1 User',
      username: 'reviewer1',
      email: `other_${Date.now()}@ptut.edu.pk`,
      password: 'password123',
      confirmPassword: 'password123',
      affiliation: 'PTUT',
      role: 'author'
    });
    assertStatus(res, 400);
    assert.ok(
      String(res.body?.error || '').toLowerCase().includes('already exists') ||
      (res.body?.problems || []).some(p => String(p).toLowerCase().includes('already exists'))
    );
  });

  it('3. Safeguard: Cross-track Track Chair cannot assign reviewers to papers outside their track', async () => {
    // chair_civil attempts to assign reviewer1 to an AI track paper
    const res = await chairCivilClient.post(`/api/staff/submissions/${standardSubmissionId}/reviewers`, {
      reviewers: ['reviewer1']
    });
    assertStatus(res, 403);
  });

  it('4. Safeguard: Duplicate reviewer assignment prevention on the same paper', async () => {
    // First assignment
    const res1 = await chairAiClient.post(`/api/staff/submissions/${standardSubmissionId}/reviewers`, {
      reviewers: ['reviewer1']
    });
    assertStatus(res1, 200);

    // Sequential re-assignment must not duplicate
    const resSeq = await chairAiClient.post(`/api/staff/submissions/${standardSubmissionId}/reviewers`, {
      reviewers: ['reviewer1']
    });
    assertStatus(resSeq, 200);
    const countSeq = resSeq.body.reviewers.filter(r => r === 'reviewer1').length;
    assert.equal(countSeq, 1, 'Sequential assignment must not duplicate reviewer in reviewers list');
    const seqAsg = (resSeq.body.reviewerAssignments || []).filter(a => a.reviewerUsername === 'reviewer1').length;
    assert.equal(seqAsg, 1, 'Sequential assignment must not duplicate assignment records');

    // Duplicate array payload handling: verify backend assignment records cannot duplicate
    const res2 = await chairAiClient.post(`/api/staff/submissions/${standardSubmissionId}/reviewers`, {
      reviewers: ['reviewer1', 'reviewer1']
    });
    assertStatus(res2, 200);
    const asgCount = (res2.body.reviewerAssignments || []).filter(a => a.reviewerUsername === 'reviewer1').length;
    assert.equal(asgCount, 1, 'Reviewer assignment records must be strictly deduplicated to 1 record per reviewer');
  });

  it('Duplicate reviewer array payload is deduplicated in reviewers array', async () => {
    const res = await chairAiClient.post(`/api/staff/submissions/${standardSubmissionId}/reviewers`, {
      reviewers: ['reviewer1', 'reviewer1']
    });
    const count = (res.body?.reviewers || []).filter(r => r === 'reviewer1').length;
    assert.equal(count, 1, 'Expected duplicate reviewer assignment to be deduplicated to 1');
  });

  it('5. Safeguard: Reviewer Conflict-of-Interest (COI) prevention contract check [Pending M3: COI Validation]', async () => {
    // Attempting to assign reviewer1 (Dr. Muhammad Imran) to a paper where they are listed as co-author
    const res = await chairAiClient.post(`/api/staff/submissions/${coiSubmissionId}/reviewers`, {
      reviewers: ['reviewer1']
    });
    // Requirement R3: System must prevent Conflict-of-Interest (COI) assignments.
    assert.ok(res.status === 400 || res.status === 409, `Expected COI rejection (400 or 409), got ${res.status}`);
  });

  it('6. Safeguard: Case-insensitive duplicate assignment, bulk pruning, and test-account filtering', async () => {
    // Case-insensitive & email duplicate rejection on /assign-reviewer
    const upperDup = await chairAiClient.post(`/api/staff/submissions/${standardSubmissionId}/assign-reviewer`, {
      reviewerUsername: 'REVIEWER1'
    });
    assertStatus(upperDup, 409);

    const emailDup = await chairAiClient.post(`/api/staff/submissions/${standardSubmissionId}/assign-reviewer`, {
      reviewerUsername: 'm.imran@ptut.edu.pk'
    });
    assertStatus(emailDup, 409);

    // Case-insensitive deduplication & removal pruning in bulk /reviewers
    const bulkDup = await chairAiClient.post(`/api/staff/submissions/${standardSubmissionId}/reviewers`, {
      reviewers: ['reviewer1', 'REVIEWER1']
    });
    assertStatus(bulkDup, 200);
    assert.equal(bulkDup.body.reviewers.length, 1);
    assert.equal(bulkDup.body.reviewerAssignments.length, 1);

    const aiRevExtra = await adminClient.post('/api/staff/users', {
      username: `ai_rev_prune_${Date.now()}`,
      email: `ai_rev_prune_${Date.now()}@ptut.edu.pk`,
      name: 'Dr. AI Prune Reviewer',
      password: 'password123',
      role: 'reviewer',
      tracks: ['1. Artificial Intelligence, Computing & Digital Technologies']
    });
    assertStatus(aiRevExtra, 201);

    const bulkPrune = await chairAiClient.post(`/api/staff/submissions/${standardSubmissionId}/reviewers`, {
      reviewers: [aiRevExtra.body.username]
    });
    assertStatus(bulkPrune, 200);
    assert.deepEqual(bulkPrune.body.reviewers, [aiRevExtra.body.username]);
    assert.equal(bulkPrune.body.reviewerAssignments.some(a => a.reviewerUsername === 'reviewer1'), false);

    // Track Chair cannot assign reviewer2 (from Track 5) to Track 1 paper
    const crossTrackReject = await chairAiClient.post(`/api/staff/submissions/${standardSubmissionId}/reviewers`, {
      reviewers: ['reviewer2']
    });
    assertStatus(crossTrackReject, 403);

    // Reject test accounts in bulk /reviewers & filter GET /api/staff/reviewers
    const testUserRes = await adminClient.post('/api/staff/users', {
      username: `reviewer_1795000000001`,
      email: `reviewer_1795000000001@example.edu.pk`,
      name: 'Test Residual Reviewer',
      password: 'password123',
      role: 'reviewer'
    });
    assertStatus(testUserRes, 201);

    const unapprovedRes = await adminClient.post('/api/staff/users', {
      username: `pending_faculty_${Date.now()}`,
      email: `pending_faculty_${Date.now()}@ptut.edu.pk`,
      name: 'Unapproved Reviewer',
      password: 'password123',
      role: 'reviewer',
      approved: false
    });
    assertStatus(unapprovedRes, 201);
    assert.equal(unapprovedRes.body.approved, false);

    const bulkTestReject = await chairAiClient.post(`/api/staff/submissions/${standardSubmissionId}/reviewers`, {
      reviewers: ['reviewer_1795000000001']
    });
    assertStatus(bulkTestReject, 400);

    const poolRes = await chairAiClient.get('/api/staff/reviewers');
    assertStatus(poolRes, 200);
    assert.ok(poolRes.body.some(r => r.username === 'reviewer1'), 'reviewer1 preserved');
    assert.equal(poolRes.body.some(r => r.username === 'reviewer2'), false, 'reviewer2 from another track excluded for Track Chair');
    assert.equal(poolRes.body.some(r => /^reviewer_\d+$/i.test(r.username)), false, 'reviewer_<digits> filtered');
    assert.equal(poolRes.body.some(r => r.username === unapprovedRes.body.username), false, 'unapproved reviewer filtered');

    const adminPoolRes = await adminClient.get('/api/staff/reviewers');
    assertStatus(adminPoolRes, 200);
    assert.ok(adminPoolRes.body.some(r => r.username === 'reviewer1'), 'admin sees reviewer1');
    assert.ok(adminPoolRes.body.some(r => r.username === 'reviewer2'), 'admin sees reviewer2');
  });

  it('7. Safeguard: Compound and dotless honorifics are normalized in COI checks', async () => {
    const revA = await adminClient.post('/api/staff/users', {
      username: `coi_prof_${Date.now()}`,
      email: `coi_prof_${Date.now()}@ptut.edu.pk`,
      name: 'Prof. Dr. Tariq Qureshi',
      password: 'password123',
      role: 'reviewer',
      tracks: ['1. Artificial Intelligence, Computing & Digital Technologies']
    });
    assertStatus(revA, 201);

    const revB = await adminClient.post('/api/staff/users', {
      username: `coi_nodot_${Date.now()}`,
      email: `coi_nodot_${Date.now()}@ptut.edu.pk`,
      name: 'Dr Ali Raza',
      password: 'password123',
      role: 'reviewer',
      tracks: ['1. Artificial Intelligence, Computing & Digital Technologies']
    });
    assertStatus(revB, 201);

    const revC = await adminClient.post('/api/staff/users', {
      username: `coi_plain_${Date.now()}`,
      email: `coi_plain_${Date.now()}@ptut.edu.pk`,
      name: 'Zainab Malik',
      password: 'password123',
      role: 'reviewer',
      tracks: ['1. Artificial Intelligence, Computing & Digital Technologies']
    });
    assertStatus(revC, 201);

    const paperRes = await authorClient.postMultipart(
      '/api/submissions',
      {
        ...sampleSubmissionFields,
        title: 'Honorific COI Study ' + generateTitle(4),
        abstract: generateAbstract(220),
        theme: '1. Artificial Intelligence, Computing & Digital Technologies',
        authors: 'Tariq Qureshi; Ali Raza',
        contactName: 'Dr. Zainab Malik',
        contactEmail: `zainab_${Date.now()}@ptut.edu.pk`
      },
      { abstractFile: [samplePdfBuffer, 'paper.pdf'] }
    );
    assertStatus(paperRes, 201);
    const subId = paperRes.body.id;

    for (const rUser of [revA.body.username, revB.body.username, revC.body.username]) {
      const res = await chairAiClient.post(`/api/staff/submissions/${subId}/assign-reviewer`, {
        reviewerUsername: rUser
      });
      assertStatus(res, 409);
    }
  });

  it('8. Safeguard: Academic honorifics, credentials, punctuation, no-space dots & name-order variants trigger COI 409 on /assign-reviewer and /reviewers', async () => {
    const ts = Date.now();
    const cases = [
      { revName: 'Assc. Prof. Bilal Ahmed', target: 'authors', value: 'Bilal Ahmed (PTUT)' },
      { revName: 'Dr.Tariq Mahmood', target: 'contactName', value: 'Assc. Prof. Tariq Mahmood' },
      { revName: 'Associate Professor Kamran Ali', target: 'authors', value: 'Dr. X; Kamran Ali' },
      { revName: 'Engr.Salman Khan', target: 'authors', value: 'Engr. Salman Khan' },
      { revName: 'Dr. A. B. Qureshi', target: 'contactName', value: 'A.B. Qureshi' },
      { revName: 'Dr. Nadia Farooq.', target: 'authors', value: 'Nadia Farooq (PTUT)' },
      { revName: 'Dr. Hamid Raza', target: 'authors', value: 'Raza, Hamid; Ali, Sara' },
      { revName: 'Dr. Farah Naz, PhD', target: 'authors', value: 'Farah Naz' },
      { revName: 'Usman Ghani', target: 'presenterName', value: 'Assc. Prof. Usman Ghani' }
    ];

    for (let i = 0; i < cases.length; i++) {
      const c = cases[i];
      const uname = `coi_var_${ts}_${i}`;
      const revRes = await adminClient.post('/api/staff/users', {
        username: uname,
        email: `${uname}@ptut.edu.pk`,
        name: c.revName,
        password: 'password123',
        role: 'reviewer',
        tracks: ['1. Artificial Intelligence, Computing & Digital Technologies']
      });
      assertStatus(revRes, 201);

      const fields = {
        ...sampleSubmissionFields,
        title: `COI Variant ${i} ` + generateTitle(4),
        abstract: generateAbstract(220),
        theme: '1. Artificial Intelligence, Computing & Digital Technologies',
        authors: 'Independent Author (PTUT)',
        contactName: 'Independent Contact',
        contactEmail: `indep_${ts}_${i}@ptut.edu.pk`,
        presenterDifferent: 'no'
      };
      if (c.target === 'authors') fields.authors = c.value;
      if (c.target === 'contactName') fields.contactName = c.value;
      if (c.target === 'presenterName') {
        fields.presenterDifferent = 'yes';
        fields.presenterName = c.value;
        fields.presenterEmail = `pres_${ts}_${i}@ptut.edu.pk`;
      }

      const paperRes = await authorClient.postMultipart('/api/submissions', fields, {
        abstractFile: [samplePdfBuffer, 'paper.pdf']
      });
      assertStatus(paperRes, 201);
      const subId = paperRes.body.id;

      const singleRes = await chairAiClient.post(`/api/staff/submissions/${subId}/assign-reviewer`, {
        reviewerUsername: uname
      });
      assert.equal(singleRes.status, 409, `Expected single assign 409 for "${c.revName}" vs "${c.value}"`);

      const bulkRes = await chairAiClient.post(`/api/staff/submissions/${subId}/reviewers`, {
        reviewers: [uname]
      });
      assert.equal(bulkRes.status, 409, `Expected bulk assign 409 for "${c.revName}" vs "${c.value}"`);
    }

    // False-positive guard: "Drew Smith" must not match "Smith, Ew" / "Dr. Smith"
    const drewUname = `non_coi_drew_${ts}`;
    const drewRes = await adminClient.post('/api/staff/users', {
      username: drewUname,
      email: `${drewUname}@ptut.edu.pk`,
      name: 'Drew Smith',
      password: 'password123',
      role: 'reviewer',
      tracks: ['1. Artificial Intelligence, Computing & Digital Technologies']
    });
    assertStatus(drewRes, 201);
    const nonCoiPaper = await authorClient.postMultipart(
      '/api/submissions',
      {
        ...sampleSubmissionFields,
        title: 'Non COI Drew Study ' + generateTitle(4),
        abstract: generateAbstract(220),
        theme: '1. Artificial Intelligence, Computing & Digital Technologies',
        authors: 'Ali Raza; Sara Khan',
        contactName: 'Ew Smith',
        contactEmail: `ew_${ts}@ptut.edu.pk`
      },
      { abstractFile: [samplePdfBuffer, 'paper.pdf'] }
    );
    assertStatus(nonCoiPaper, 201);
    const okAssign = await chairAiClient.post(`/api/staff/submissions/${nonCoiPaper.body.id}/assign-reviewer`, {
      reviewerUsername: drewUname
    });
    assertStatus(okAssign, 200);
  });
});
