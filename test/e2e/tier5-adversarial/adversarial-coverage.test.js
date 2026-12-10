const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const AdmZip = require('adm-zip');

const { setupIsolatedDataEnv } = require('../helpers/dataIsolation');
const env = setupIsolatedDataEnv();

const app = require('../../../server');
const providerManager = require('../../../lib/ai/providers');
const fallbackManager = require('../../../lib/ai/fallbackManager');
const knowledgeBase = require('../../../lib/ai/knowledgeBase');
const { createTestServer } = require('../helpers/testServer');
const { ApiClient } = require('../helpers/apiClient');
const {
  generateAbstract,
  generateTitle,
  samplePdfBuffer,
  sampleDocxBuffer,
  sampleSubmissionFields
} = require('../helpers/fixtures');
const { assertStatus } = require('../helpers/assertions');

function buildAdversarialDocx() {
  const zip = new AdmZip();
  zip.addFile('[Content_Types].xml', Buffer.from(
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>' +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
    '<Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/>' +
    '</Types>'
  ));
  zip.addFile('docProps/core.xml', Buffer.from(
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">' +
    '<dc:creator xml:lang="en">Dr. Secret Core Author</dc:creator>' +
    '<cp:lastModifiedBy xml:lang="en">Secret Modifier</cp:lastModifiedBy>' +
    '</cp:coreProperties>'
  ));
  zip.addFile('docProps/app.xml', Buffer.from(
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">' +
    '<Company>Secret University Corp</Company>' +
    '<Manager>Prof. Secret Manager</Manager>' +
    '<HyperlinkBase>https://secret-author.example.com</HyperlinkBase>' +
    '</Properties>'
  ));
  zip.addFile('docProps/custom.xml', Buffer.from(
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">' +
    '<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="Institution"><vt:lpwstr>Secret Custom Org</vt:lpwstr></property>' +
    '</Properties>'
  ));
  zip.addFile('word/comments.xml', Buffer.from(
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:comment w:id="0" w:author="Prof. Secret Commenter" w:initials="SC"><w:p><w:r><w:t>Check Section 2.</w:t></w:r></w:p></w:comment>' +
    '</w:comments>'
  ));
  zip.addFile('word/document.xml', Buffer.from(
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:body><w:p><w:ins w:id="1" w:author="Prof. Secret Editor" w:initials="SE"><w:r><w:t>Double-blind manuscript text.</w:t></w:r></w:ins></w:p></w:body>' +
    '</w:document>'
  ));
  return zip.toBuffer();
}

describe('Tier 5: Adversarial Security, State-Machine, Date Sync & Anonymization Coverage', () => {
  let serverEnv;
  let base;
  let adminClient;
  let chairClient;
  let reviewer1Client;
  let reviewer2Client;
  let authorClient;

  before(async () => {
    serverEnv = createTestServer(app);
    const started = await serverEnv.start();
    base = started.base;
    adminClient = await ApiClient.asAdmin(base, serverEnv.fetch);
    chairClient = await ApiClient.asTrackChair(base, 'chair_ai', serverEnv.fetch);
    reviewer1Client = await ApiClient.asReviewer(base, 'reviewer1', serverEnv.fetch);
    reviewer2Client = await ApiClient.asReviewer(base, 'reviewer2', serverEnv.fetch);
    authorClient = await ApiClient.asAuthor(base, 'author1', serverEnv.fetch);
  });

  after(async () => {
    await serverEnv.close();
    env.cleanup();
  });

  async function createSubmission(contactEmail = null) {
    const rand = crypto.randomBytes(3).toString('hex');
    const email = contactEmail || `t5_${rand}@ptut.edu.pk`;
    const res = await authorClient.postMultipart(
      '/api/submissions',
      {
        ...sampleSubmissionFields,
        title: `Tier5 Adversarial Paper ${rand} ` + generateTitle(4),
        abstract: generateAbstract(220),
        theme: '1. Artificial Intelligence, Computing & Digital Technologies',
        contactEmail: email,
        presenterEmail: email
      },
      { abstractFile: [samplePdfBuffer, 'abstract.pdf'] }
    );
    assertStatus(res, 201);
    return res.body.id;
  }

  it('1. Cross-author IDOR: author named "Lahore" receives 0 unauthorized papers via /my-submissions and 403 on /author-feedback', async () => {
    const rand = crypto.randomBytes(3).toString('hex');
    const attackerEmail = `lahore_attacker_${rand}@example.com`;
    const regRes = await ApiClient.asAnonymous(base, serverEnv.fetch).post('/api/auth/register', {
      name: 'Lahore',
      email: attackerEmail,
      password: 'Password123!',
      confirmPassword: 'Password123!',
      role: 'author'
    });
    assertStatus(regRes, 201);

    const attackerClient = await ApiClient.createForRole(
      base,
      'author',
      { username: attackerEmail, password: 'Password123!', role: 'author' },
      serverEnv.fetch
    );

    const mySubsRes = await attackerClient.get('/api/staff/my-submissions');
    assertStatus(mySubsRes, 200);
    assert.equal(mySubsRes.body.length, 0, 'Author named "Lahore" must not receive unrelated submissions');

    // Also attempt direct IDOR on another author's submission
    const victimId = await createSubmission(`victim_${rand}@ptut.edu.pk`);
    const fbRes = await attackerClient.get(`/api/staff/submissions/${victimId}/author-feedback`);
    assertStatus(fbRes, 403);
  });

  it('2. Formal review guards: 409 on abstract_review & accepted, 409 on declined assignment, 409 on screening_only assignment', async () => {
    // (a) Paper in abstract_review -> assign reviewer -> review must return 409
    const absSubId = await createSubmission();
    const absAssign = await chairClient.post(`/api/staff/submissions/${absSubId}/assign-reviewer`, {
      reviewerUsername: 'reviewer1',
      workType: 'formal_review'
    });
    assertStatus(absAssign, 200);
    const absAsgId = absAssign.body.reviewerAssignments.find(a => a.reviewerUsername === 'reviewer1').id;

    const reviewPayload = {
      scores: { originality: 8, quality: 8, clarity: 8, relevance: 8, significance: 8 },
      recommendation: 'Accept',
      comments: 'Attempting formal review while submission is still in abstract_review.'
    };
    const revOnAbs1 = await reviewer1Client.post(`/api/staff/assignments/${absAsgId}/review`, reviewPayload);
    assertStatus(revOnAbs1, 409);
    const revOnAbs2 = await reviewer1Client.post(`/api/staff/submissions/${absSubId}/reviews`, reviewPayload);
    assertStatus(revOnAbs2, 409);

    // (b) Screening-only assignment -> review must return 409
    await chairClient.post(`/api/staff/submissions/${absSubId}/screen-abstract`, { action: 'approve' });
    await authorClient.postMultipart(`/api/track/${absSubId}/paper`, {}, { paperPdf: [samplePdfBuffer, 'full.pdf'] });

    const screenAssign = await chairClient.post(`/api/staff/submissions/${absSubId}/assign-reviewer`, {
      reviewerUsername: 'reviewer2',
      workType: 'screening_only'
    });
    assertStatus(screenAssign, 200);
    const screenAsgId = screenAssign.body.reviewerAssignments.find(a => a.reviewerUsername === 'reviewer2').id;

    const revOnScreen1 = await reviewer2Client.post(`/api/staff/assignments/${screenAsgId}/review`, reviewPayload);
    assertStatus(revOnScreen1, 409);
    const revOnScreen2 = await reviewer2Client.post(`/api/staff/submissions/${absSubId}/reviews`, reviewPayload);
    assertStatus(revOnScreen2, 409);

    // (c) Declined assignment -> review must return 409
    const declineRes = await reviewer1Client.post(`/api/staff/assignments/${absAsgId}/status`, {
      status: 'declined'
    });
    assertStatus(declineRes, 200);
    const revOnDeclined1 = await reviewer1Client.post(`/api/staff/assignments/${absAsgId}/review`, reviewPayload);
    assertStatus(revOnDeclined1, 409);
    const revOnDeclined2 = await reviewer1Client.post(`/api/staff/submissions/${absSubId}/reviews`, reviewPayload);
    assertStatus(revOnDeclined2, 409);

    // (d) Paper already accepted -> assigning/submitting formal review must return 409
    const accSubId = await createSubmission();
    await chairClient.post(`/api/staff/submissions/${accSubId}/screen-abstract`, { action: 'approve' });
    await authorClient.postMultipart(`/api/track/${accSubId}/paper`, {}, { paperPdf: [samplePdfBuffer, 'full.pdf'] });
    const accAssign = await chairClient.post(`/api/staff/submissions/${accSubId}/assign-reviewer`, {
      reviewerUsername: 'reviewer1',
      workType: 'formal_review'
    });
    assertStatus(accAssign, 200);
    const accAsgId = accAssign.body.reviewerAssignments.find(a => a.reviewerUsername === 'reviewer1').id;
    assertStatus(await reviewer1Client.post(`/api/staff/assignments/${accAsgId}/review`, reviewPayload), 200);
    assertStatus(await chairClient.post(`/api/staff/submissions/${accSubId}/reviews/reviewer1/remarks`, { approved: true }), 200);
    assertStatus(await adminClient.post(`/api/staff/submissions/${accSubId}/decision`, { decision: 'accept' }), 200);

    const revOnAccepted1 = await reviewer1Client.post(`/api/staff/assignments/${accAsgId}/review`, reviewPayload);
    assertStatus(revOnAccepted1, 409);
    const revOnAccepted2 = await reviewer1Client.post(`/api/staff/submissions/${accSubId}/reviews`, reviewPayload);
    assertStatus(revOnAccepted2, 409);
  });

  it('3. Decision gate: 409 on abstract_review paper; 409 on Round 2 when only Round 1 chair rec exists', async () => {
    const subId = await createSubmission();

    // Calling /decision directly on abstract_review must return 409
    const decOnAbs = await adminClient.post(`/api/staff/submissions/${subId}/decision`, {
      decision: 'accept'
    });
    assertStatus(decOnAbs, 409);

    // Advance through Round 1 -> minor_revision with a Round 1 Track Chair recommendation
    await chairClient.post(`/api/staff/submissions/${subId}/screen-abstract`, { action: 'approve' });
    await authorClient.postMultipart(`/api/track/${subId}/paper`, {}, { paperPdf: [samplePdfBuffer, 'r1.pdf'] });
    await chairClient.post(`/api/staff/submissions/${subId}/track-chair-recommendation`, {
      recommendation: 'Minor revision',
      internalComments: 'Round 1 chair recommendation'
    });
    const r1Dec = await adminClient.post(`/api/staff/submissions/${subId}/decision`, {
      decision: 'minor',
      note: 'Revise for Round 2'
    });
    assertStatus(r1Dec, 200);
    assert.equal(r1Dec.body.status, 'minor_revision');

    // Author uploads Round 2 revision -> round becomes 2, status becomes under_review
    const r2Upload = await authorClient.postMultipart(
      `/api/track/${subId}/paper`,
      {},
      { paperPdf: [samplePdfBuffer, 'r2.pdf'], response: [samplePdfBuffer, 'resp.pdf'] }
    );
    assertStatus(r2Upload, 200);
    assert.equal(r2Upload.body.round, 2);

    // Without Round 2 reviews or a Round 2 chair recommendation, /decision must return 409
    const r2BlockedDec = await adminClient.post(`/api/staff/submissions/${subId}/decision`, {
      decision: 'accept'
    });
    assertStatus(r2BlockedDec, 409);
  });

  it('4. Track Chair screening overwrite & closed-state protection: 409 on accepted and abstract_declined papers', async () => {
    // (a) Declined paper cannot be resurrected via /screen-abstract or /request-full-paper
    const decSubId = await createSubmission();
    const declineRes = await chairClient.post(`/api/staff/submissions/${decSubId}/screen-abstract`, {
      action: 'reject',
      comments: 'Out of scope.'
    });
    assertStatus(declineRes, 200);
    assert.equal(declineRes.body.status, 'abstract_declined');

    const resurrectRes = await chairClient.post(`/api/staff/submissions/${decSubId}/screen-abstract`, {
      action: 'approve',
      comments: 'Resurrection attempt'
    });
    assertStatus(resurrectRes, 409);

    const reqFullOnDeclined = await chairClient.post(`/api/staff/submissions/${decSubId}/request-full-paper`, {
      comments: 'Resurrection via full paper request'
    });
    assertStatus(reqFullOnDeclined, 409);

    // (b) Accepted paper cannot be overwritten via /screen-abstract or /request-full-paper
    const accSubId = await createSubmission();
    await chairClient.post(`/api/staff/submissions/${accSubId}/screen-abstract`, { action: 'approve' });
    await authorClient.postMultipart(`/api/track/${accSubId}/paper`, {}, { paperPdf: [samplePdfBuffer, 'full.pdf'] });
    await chairClient.post(`/api/staff/submissions/${accSubId}/assign-reviewer`, {
      reviewerUsername: 'reviewer1',
      workType: 'formal_review'
    });
    await reviewer1Client.post(`/api/staff/submissions/${accSubId}/reviews`, {
      scores: { originality: 9, quality: 9, clarity: 9, relevance: 9, significance: 9 },
      recommendation: 'Accept',
      comments: 'Very strong contribution and experimental evaluation.'
    });
    await chairClient.post(`/api/staff/submissions/${accSubId}/reviews/reviewer1/remarks`, { approved: true });
    assertStatus(await adminClient.post(`/api/staff/submissions/${accSubId}/decision`, { decision: 'accept' }), 200);

    const overwriteAccepted = await chairClient.post(`/api/staff/submissions/${accSubId}/screen-abstract`, {
      action: 'reject',
      comments: 'Overwrite attempt'
    });
    assertStatus(overwriteAccepted, 409);

    const reqFullOnAccepted = await chairClient.post(`/api/staff/submissions/${accSubId}/request-full-paper`, {
      comments: 'Overwrite attempt'
    });
    assertStatus(reqFullOnAccepted, 409);
  });

  it('5. Reviewer non-blind file access: assigned reviewer receives 403 on copyright and final-pdf', async () => {
    const subId = await createSubmission();
    await chairClient.post(`/api/staff/submissions/${subId}/screen-abstract`, { action: 'approve' });
    await authorClient.postMultipart(`/api/track/${subId}/paper`, {}, { paperPdf: [samplePdfBuffer, 'full.pdf'] });
    await chairClient.post(`/api/staff/submissions/${subId}/assign-reviewer`, {
      reviewerUsername: 'reviewer1',
      workType: 'formal_review'
    });
    await reviewer1Client.post(`/api/staff/submissions/${subId}/reviews`, {
      scores: { originality: 8, quality: 8, clarity: 8, relevance: 8, significance: 8 },
      recommendation: 'Accept',
      comments: 'Solid methodology and evaluation suitable for publication.'
    });
    await chairClient.post(`/api/staff/submissions/${subId}/reviews/reviewer1/remarks`, { approved: true });
    await adminClient.post(`/api/staff/submissions/${subId}/decision`, { decision: 'accept' });

    await authorClient.postMultipart(`/api/track/${subId}/camera-ready`, {}, {
      finalPdf: [samplePdfBuffer, 'final.pdf'],
      finalDocx: [sampleDocxBuffer, 'final.docx'],
      response: [samplePdfBuffer, 'resp.pdf'],
      copyright: [samplePdfBuffer, 'copyright.pdf'],
      feeProof: [samplePdfBuffer, 'fee.pdf']
    });

    const adminSub = await adminClient.get(`/api/staff/submissions/${subId}`);
    assertStatus(adminSub, 200);
    const copyrightFile = adminSub.body.files.find(f => f.kind === 'copyright');
    const finalPdfFile = adminSub.body.files.find(f => f.kind === 'final-pdf');
    assert.ok(copyrightFile && finalPdfFile);

    const resCopy = await reviewer1Client.get(`/api/staff/submissions/${subId}/files/${copyrightFile.storedName}`);
    assertStatus(resCopy, 403);
    assert.match(String(resCopy.body?.error || ''), /camera-ready or author identity/i);

    const resFinalPdf = await reviewer1Client.get(`/api/staff/submissions/${subId}/files/${finalPdfFile.storedName}`);
    assertStatus(resFinalPdf, 403);
    assert.match(String(resFinalPdf.body?.error || ''), /camera-ready or author identity/i);
  });

  it('6. AI context date sync: updating settings to 2028 updates chatbot RAG responses, liveFactSheet, and systemPrompt with 0 stale 2027 dates', async () => {
    const updRes = await adminClient.put('/api/staff/conference/settings', {
      conferenceName: 'SITED 2028',
      dates: {
        abstractDeadline: '2028-05-15',
        abstractDecisions: '2028-05-25',
        fullPaperDeadline: '2028-06-15',
        earlyBird: '2028-06-25',
        paperDecisions: '2028-07-05',
        cameraReadyDeadline: '2028-07-20',
        onsiteRegistration: '2028-09-10',
        conferenceStart: '2028-09-10',
        conferenceEnd: '2028-09-12'
      }
    });
    assertStatus(updRes, 200);

    // Intercept external LLM call to capture exact systemPrompt & liveFactSheet and fall back deterministically to RAG
    const origCallProvider = providerManager.callProvider;
    const capturedPrompts = [];
    providerManager.callProvider = async (_provider, messages) => {
      capturedPrompts.push(messages);
      const err = new Error('Simulated offline provider for deterministic RAG test');
      err.status = 401;
      throw err;
    };

    try {
      const chatRes = await ApiClient.asAnonymous(base, serverEnv.fetch).post('/api/chatbot/message', {
        message: 'When is SITED held in Lahore?'
      });
      assertStatus(chatRes, 200);
      assert.match(chatRes.body.reply, /2028/);
      assert.doesNotMatch(chatRes.body.reply, /April 8[–-]9, 2027|December 31, 2026|2027/);

      const feesChatRes = await ApiClient.asAnonymous(base, serverEnv.fetch).post('/api/chatbot/message', {
        message: 'What are the proof of payment and registration instructions?'
      });
      assertStatus(feesChatRes, 200);
      assert.match(feesChatRes.body.reply, /25 June 2028|2028/);
      assert.doesNotMatch(feesChatRes.body.reply, /February 10, 2027|10 February 2027/);

      // Verify noSplit: true is preserved for sited-tracks-summary after reindexCorePages
      const tracksSummaryChunks = require('../../../lib/ai/vectorStore').chunks.filter(c => c.docId === 'sited-tracks-summary');
      assert.equal(tracksSummaryChunks.length, 1, 'sited-tracks-summary must remain a single unsplit chunk after reindexCorePages');

      if (capturedPrompts.length > 0) {
        const serialized = JSON.stringify(capturedPrompts[0]);
        assert.match(serialized, /10[–-]12 September 2028/);
        assert.match(serialized, /15 May 2028/);
        assert.doesNotMatch(serialized, /April 8[–-]9, 2027|December 31, 2026|January 31, 2027|February 10, 2027|February 14, 2027|February 27, 2027/);
      }
    } finally {
      providerManager.callProvider = origCallProvider;
    }
  });

  it('7. HTML template dynamic date test: /venue and /tracks/:slug reflect updated 2028 dates with 0 stale 2026/2027 dates and 0 unreplaced %%...%% tokens', async () => {
    const routesToCheck = [
      '/',
      '/guidelines',
      '/dates-fees',
      '/venue',
      '/contact',
      '/submit',
      '/tracker',
      '/login',
      '/dashboard',
      '/tracks/ai-computing-digital-technologies'
    ];

    for (const route of routesToCheck) {
      const res = await ApiClient.asAnonymous(base, serverEnv.fetch).get(route);
      assertStatus(res, 200, `GET ${route}`);
      const html = String(res.body || '');

      const unreplaced = html.match(/%%[A-Z0-9_]+%%/g) || [];
      assert.deepEqual(unreplaced, [], `Unreplaced template tokens on ${route}: ${unreplaced.join(', ')}`);

      assert.doesNotMatch(html, /31 December 2026|31 January 2027|8&ndash;9 April 2027|8–9 April 2027|8&ndash;9 April|2027-02-14/, `Stale date found on ${route}`);
    }

    const venueRes = await ApiClient.asAnonymous(base, serverEnv.fetch).get('/venue');
    assert.match(venueRes.body, /10&ndash;12 September 2028/);

    const trackRes = await ApiClient.asAnonymous(base, serverEnv.fetch).get('/tracks/ai-computing-digital-technologies');
    assert.match(trackRes.body, /15 May 2028/);
    assert.match(trackRes.body, /15 June 2028/);
    assert.match(trackRes.body, /10&ndash;12 September 2028/);
  });

  it('8. Docx deep anonymization: strips core.xml (with attributes), app.xml, custom.xml, comments.xml, and document.xml author metadata', async () => {
    const subId = await createSubmission();
    await chairClient.post(`/api/staff/submissions/${subId}/screen-abstract`, { action: 'approve' });

    const adversarialDocx = buildAdversarialDocx();
    const upRes = await authorClient.postMultipart(
      `/api/track/${subId}/paper`,
      {},
      { paperDocx: [adversarialDocx, 'secret_author_manuscript.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'] }
    );
    assertStatus(upRes, 200);

    await chairClient.post(`/api/staff/submissions/${subId}/assign-reviewer`, {
      reviewerUsername: 'reviewer1',
      workType: 'formal_review'
    });

    const chairSub = await chairClient.get(`/api/staff/submissions/${subId}`);
    const docxFile = chairSub.body.files.find(f => f.kind === 'paper-docx');
    assert.ok(docxFile);

    const dlRes = await reviewer1Client.get(`/api/staff/submissions/${subId}/files/${docxFile.storedName}`, { raw: true });
    assert.equal(dlRes.status, 200);
    const buf = Buffer.from(await dlRes.arrayBuffer());
    const zip = new AdmZip(buf);

    assert.equal(zip.getEntry('docProps/custom.xml'), null, 'docProps/custom.xml must be removed');

    const forbiddenStrings = [
      'Dr. Secret Core Author',
      'Secret Modifier',
      'Secret University Corp',
      'Prof. Secret Manager',
      'secret-author.example.com',
      'Secret Custom Org',
      'Prof. Secret Commenter',
      'Prof. Secret Editor'
    ];

    for (const entry of zip.getEntries()) {
      const xml = entry.getData().toString('utf8');
      for (const secret of forbiddenStrings) {
        assert.equal(xml.includes(secret), false, `Secret "${secret}" leaked in ${entry.entryName}`);
      }
    }
  });

  it('9. Chatbot admin & public error sanitization: non-string baseUrl/apiKey return clean 400 and 500s never leak paths or JS internals', async () => {
    const badBaseUrl = await adminClient.put('/api/chatbot/admin/providers/openrouter', {
      baseUrl: 12345
    });
    assertStatus(badBaseUrl, 400);
    assert.doesNotMatch(JSON.stringify(badBaseUrl.body), /TypeError|\.replace|is not a function|updates\./);

    const badApiKey = await adminClient.put('/api/chatbot/admin/providers/openrouter', {
      apiKey: { nested: 'object' }
    });
    assertStatus(badApiKey, 400);
    assert.doesNotMatch(JSON.stringify(badApiKey.body), /TypeError|\.includes|is not a function|updates\./);

    // Verify 400/404 paths sanitize errors and never leak raw TypeError/paths
    const missingChunks = await adminClient.get('/api/chatbot/admin/documents/nonexistent_doc_probe/chunks');
    assertStatus(missingChunks, 404);
    assert.equal(missingChunks.body.error, 'Document not found');

    const origUpdateDoc = knowledgeBase.updateDocument;
    knowledgeBase.updateDocument = () => {
      throw new TypeError("Cannot read properties of null (reading 'enabled') at C:/secret/path/kb.js");
    };
    try {
      const patchErr = await adminClient.request('PATCH', '/api/chatbot/admin/documents/sited-overview', { body: { enabled: true } });
      assertStatus(patchErr, 400);
      assert.doesNotMatch(JSON.stringify(patchErr.body), /Cannot read properties|C:\/secret|TypeError/);
    } finally {
      knowledgeBase.updateDocument = origUpdateDoc;
    }

    const origIngestFile = knowledgeBase.ingestFile;
    knowledgeBase.ingestFile = async () => {
      throw new TypeError("Cannot read properties of undefined (reading 'C:/projects/sited/secret_dir/data.pdf')");
    };
    try {
      const fd = new FormData();
      fd.append('file', new Blob(['hello'], { type: 'text/plain' }), 'notes.txt');
      const uploadErrRes = await adminClient.post('/api/chatbot/admin/documents/upload', fd);
      assertStatus(uploadErrRes, 500);
      assert.doesNotMatch(JSON.stringify(uploadErrRes.body), /C:\/|projects|secret_dir|Cannot read properties|TypeError/);
    } finally {
      knowledgeBase.ingestFile = origIngestFile;
    }

    const origAnswerQuery = fallbackManager.answerQuery;
    fallbackManager.answerQuery = async () => {
      throw new Error('ENOENT: no such file C:\\Users\\secret\\data\\vector_store.json');
    };
    try {
      const chatErrRes = await ApiClient.asAnonymous(base, serverEnv.fetch).post('/api/chatbot/message', {
        message: 'Hello'
      });
      assertStatus(chatErrRes, 500);
      assert.equal(chatErrRes.body.details, undefined);
      assert.doesNotMatch(JSON.stringify(chatErrRes.body), /ENOENT|C:\\Users|vector_store/);
    } finally {
      fallbackManager.answerQuery = origAnswerQuery;
    }
  });
});
