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
  sampleSubmissionFields
} = require('../helpers/fixtures');
const { assertStatus } = require('../helpers/assertions');

describe('Tier 3: Pairwise Combinatorial Submission Matrix', () => {
  let serverEnv;
  let base;
  let anonClient;
  let adminClient;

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

  const matrixCases = [
    {
      label: 'Combo 1: Original Research | Oral | In person | local | non-student',
      paperType: 'Original Research',
      format: 'Oral',
      mode: 'In person',
      region: 'local',
      student: 'no',
      expectedFee: 'local-author'
    },
    {
      label: 'Combo 2: Review | Poster | Online | local | student',
      paperType: 'Review',
      format: 'Poster',
      mode: 'Online',
      region: 'local',
      student: 'yes',
      expectedFee: 'local-student'
    },
    {
      label: 'Combo 3: Original Research | Oral | Online | international | non-student',
      paperType: 'Original Research',
      format: 'Oral',
      mode: 'Online',
      region: 'international',
      student: 'no',
      expectedFee: 'international-author'
    },
    {
      label: 'Combo 4: Review | Poster | In person | international | student',
      paperType: 'Review',
      format: 'Poster',
      mode: 'In person',
      region: 'international',
      student: 'yes',
      expectedFee: 'international-student'
    },
    {
      label: 'Combo 5: Review | Oral | In person | international | non-student',
      paperType: 'Review',
      format: 'Oral',
      mode: 'In person',
      region: 'international',
      student: 'no',
      expectedFee: 'international-author'
    },
    {
      label: 'Combo 6: Original Research | Poster | Online | local | student',
      paperType: 'Original Research',
      format: 'Poster',
      mode: 'Online',
      region: 'local',
      student: 'yes',
      expectedFee: 'local-student'
    },
    {
      label: 'Combo 7: Review | Oral | Online | local | non-student',
      paperType: 'Review',
      format: 'Oral',
      mode: 'Online',
      region: 'local',
      student: 'no',
      expectedFee: 'local-author'
    },
    {
      label: 'Combo 8: Original Research | Poster | In person | international | student',
      paperType: 'Original Research',
      format: 'Poster',
      mode: 'In person',
      region: 'international',
      student: 'yes',
      expectedFee: 'international-student'
    }
  ];

  for (let i = 0; i < matrixCases.length; i++) {
    const c = matrixCases[i];
    it(`${i + 1}. ${c.label}`, async () => {
      const email = `matrix_combo_${i}_${Date.now()}@ptut.edu.pk`;
      const fields = {
        ...sampleSubmissionFields,
        title: `Matrix Paper ${i + 1} ` + generateTitle(4),
        abstract: generateAbstract(220),
        paperType: c.paperType,
        format: c.format,
        mode: c.mode,
        region: c.region,
        student: c.student,
        contactEmail: email,
        presenterEmail: email
      };
      const files = { abstractFile: [samplePdfBuffer, 'paper.pdf'] };

      const res = await anonClient.postMultipart('/api/submissions', fields, files);
      assertStatus(res, 201);
      assert.ok(res.body?.id);

      // Verify that the submission recorded the attributes and fee category correctly
      const subRes = await adminClient.get(`/api/staff/submissions/${res.body.id}`);
      assertStatus(subRes, 200);
      assert.equal(subRes.body.paperType, c.paperType);
      assert.equal(subRes.body.format, c.format);
      assert.equal(subRes.body.mode, c.mode);
      assert.equal(subRes.body.fee?.category, c.expectedFee);
    });
  }
});
