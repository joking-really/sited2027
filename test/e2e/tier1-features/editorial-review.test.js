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
const { assertStatus, assertSuccess, assertForbidden } = require('../helpers/assertions');

describe('Tier 1: Editorial Review & Decision Gate', () => {
  let serverEnv;
  let base;
  let anonClient;
  let adminClient;
  let chairAiClient;
  let chairCivilClient;
  let reviewer1Client;
  let authorClient;

  let aiSubmissionId;
  let civilSubmissionId;

  before(async () => {
    serverEnv = createTestServer(app);
    const started = await serverEnv.start();
    base = started.base;
    anonClient = ApiClient.asAnonymous(base, serverEnv.fetch);
    adminClient = await ApiClient.asAdmin(base, serverEnv.fetch);
    chairAiClient = await ApiClient.asTrackChair(base, 'chair_ai', serverEnv.fetch);
    chairCivilClient = await ApiClient.asTrackChair(base, 'chair_civil', serverEnv.fetch);
    reviewer1Client = await ApiClient.asReviewer(base, 'reviewer1', serverEnv.fetch);
    authorClient = await ApiClient.asAuthor(base, 'author1', serverEnv.fetch);

    // Create an AI track submission
    const aiSub = await authorClient.postMultipart(
      '/api/submissions',
      {
        ...sampleSubmissionFields,
        title: 'Editorial AI Track ' + generateTitle(5),
        abstract: generateAbstract(220),
        theme: '1. Artificial Intelligence, Computing & Digital Technologies',
        contactEmail: 'author_editorial_ai@ptut.edu.pk'
      },
      { abstractFile: [samplePdfBuffer, 'paper.pdf'] }
    );
    assertStatus(aiSub, 201);
    aiSubmissionId = aiSub.body.id;

    // Create a Civil track submission
    const civilSub = await authorClient.postMultipart(
      '/api/submissions',
      {
        ...sampleSubmissionFields,
        title: 'Editorial Civil Track ' + generateTitle(5),
        abstract: generateAbstract(215),
        theme: '5. Civil Engineering, Construction & Infrastructure Technologies',
        contactEmail: 'author_editorial_civil@ptut.edu.pk'
      },
      { abstractFile: [samplePdfBuffer, 'paper.pdf'] }
    );
    assertStatus(civilSub, 201);
    civilSubmissionId = civilSub.body.id;
  });

  after(async () => {
    await serverEnv.close();
    env.cleanup();
  });

  it('1. Track Chair screens abstract with "approve", advancing status to full_paper_due', async () => {
    const res = await chairAiClient.post(`/api/staff/submissions/${aiSubmissionId}/screen-abstract`, {
      action: 'approve',
      comments: 'Strong theoretical alignment with track topics. Full paper invited.'
    });
    assertStatus(res, 200);
    assert.equal(res.body.status, 'full_paper_due');
  });

  it('2. Track Chair screening rejects actions outside assigned track with HTTP 403', async () => {
    // chair_civil attempts to screen AI paper
    const res = await chairCivilClient.post(`/api/staff/submissions/${aiSubmissionId}/screen-abstract`, {
      action: 'approve',
      comments: 'Cross track screening attempt'
    });
    assertStatus(res, 403);
    assert.ok(String(res.body?.error || '').toLowerCase().includes('outside your assignment') ||
              String(res.body?.error || '').toLowerCase().includes('permission'));
  });

  it('3. Track Chair screens civil paper with "reject", setting status to abstract_declined', async () => {
    const res = await chairCivilClient.post(`/api/staff/submissions/${civilSubmissionId}/screen-abstract`, {
      action: 'reject',
      comments: 'Out of scope for this conference track.'
    });
    assertStatus(res, 200);
    assert.equal(res.body.status, 'abstract_declined');
  });

  it('4. Track Chair remarks moderation & versioning contract check', async () => {
    // Author uploads full paper for aiSubmissionId
    await authorClient.postMultipart(
      `/api/track/${aiSubmissionId}/paper`,
      {},
      { paperPdf: [samplePdfBuffer, 'fullpaper.pdf'] }
    );

    // Assign reviewer1
    await chairAiClient.post(`/api/staff/submissions/${aiSubmissionId}/reviewers`, {
      reviewers: ['reviewer1']
    });

    // Reviewer submits formal review
    await reviewer1Client.post(`/api/staff/submissions/${aiSubmissionId}/reviews`, {
      recommendation: 'Accept',
      scores: { originality: 8, quality: 8, clarity: 8, relevance: 8, significance: 8 },
      comments: 'Initial reviewer feedback for author consideration.'
    });

    // Admin decision must be blocked with HTTP 409 while remarks are unmoderated
    const blockedRes = await adminClient.post(`/api/staff/submissions/${aiSubmissionId}/decision`, {
      decision: 'accept'
    });
    assertStatus(blockedRes, 409);

    // Track Chair moderates remarks via M3 contract endpoint:
    // POST /api/staff/submissions/:id/reviews/:reviewId/remarks
    const remarksPayload = {
      comments: 'Moderated and refined reviewer remarks by Track Chair.',
      strengths: 'Solid methodology and empirical backing.',
      weaknesses: 'Consider adding more comparison with recent 2026 baselines.',
      approved: true
    };

    const res = await chairAiClient.post(
      `/api/staff/submissions/${aiSubmissionId}/reviews/reviewer1/remarks`,
      remarksPayload
    );

    assertStatus(res, 200);
    assert.ok(res.body.originalRemarks, 'Original remarks must be preserved');
    assert.ok(res.body.editedRemarks, 'Edited remarks must be preserved');
    assert.equal(res.body.moderatedBy, 'chair_ai');
  });

  it('5. Non-admin (Track Chair / Reviewer / Author) is forbidden from publishing editorial decision', async () => {
    const resChair = await chairAiClient.post(`/api/staff/submissions/${aiSubmissionId}/decision`, {
      decision: 'accept',
      note: 'Unauthorized chair decision'
    });
    assertStatus(resChair, 403);

    const resRev = await reviewer1Client.post(`/api/staff/submissions/${aiSubmissionId}/decision`, {
      decision: 'accept'
    });
    assertStatus(resRev, 403);

    const resAuth = await authorClient.post(`/api/staff/submissions/${aiSubmissionId}/decision`, {
      decision: 'accept'
    });
    assertStatus(resAuth, 403);
  });

  it('6. Admin successfully publishes editorial decision (accept), advancing status to accepted', async () => {
    const res = await adminClient.post(`/api/staff/submissions/${aiSubmissionId}/decision`, {
      decision: 'accept',
      note: 'Paper accepted for oral presentation in SITED 2027.',
      releaseReviews: true
    });
    assertStatus(res, 200);
    assert.equal(res.body.status, 'accepted');
  });

  it('7. Author can view released feedback after editorial decision', async () => {
    const res = await authorClient.get(`/api/staff/submissions/${aiSubmissionId}/author-feedback`);
    assertStatus(res, 200);
    assert.equal(res.body.id, aiSubmissionId);
    assert.equal(res.body.status, 'accepted');
    assert.ok(Array.isArray(res.body.feedback));
  });

  it('8. Author my-submissions sanitizes aiAssessment, reviewers, reviewerAssignments, confidential notes & unapproved remarks', async () => {
    const myRes = await authorClient.get('/api/staff/my-submissions');
    assertStatus(myRes, 200);
    const sub = myRes.body.find(s => s.id === aiSubmissionId);
    assert.ok(sub, 'Author submission should be present');
    assert.equal(sub.aiAssessment, undefined);
    assert.equal(sub.reviewerAssignments, undefined);
    assert.equal(sub.reviewers, undefined);
    for (const r of (sub.reviews || [])) {
      assert.equal(r.reviewer, undefined);
      assert.equal(r.confidential, undefined);
      assert.equal(r.originalRemarks, undefined);
    }
  });

  it('9. Unmoderated review remarks block decision even with Track Chair recommendation, redact adminView/author views, and draft does not lock originalRemarks', async () => {
    const subRes = await authorClient.postMultipart(
      '/api/submissions',
      {
        ...sampleSubmissionFields,
        title: 'Moderation Gate & Draft Snapshot ' + generateTitle(4),
        abstract: generateAbstract(220),
        theme: '1. Artificial Intelligence, Computing & Digital Technologies',
        contactEmail: 'author_mod_gate@ptut.edu.pk'
      },
      { abstractFile: [samplePdfBuffer, 'paper.pdf'] }
    );
    assertStatus(subRes, 201);
    const modSubId = subRes.body.id;

    await chairAiClient.post(`/api/staff/submissions/${modSubId}/screen-abstract`, { action: 'approve' });
    await authorClient.postMultipart(`/api/track/${modSubId}/paper`, {}, { paperPdf: [samplePdfBuffer, 'full.pdf'] });
    const asgRes = await chairAiClient.post(`/api/staff/submissions/${modSubId}/assign-reviewer`, {
      reviewerUsername: 'reviewer1',
      workType: 'formal_review'
    });
    assertStatus(asgRes, 200);
    const asgId = asgRes.body.reviewerAssignments[0].id;

    // Save draft first
    const draftRes = await reviewer1Client.post(`/api/staff/assignments/${asgId}/review`, {
      scores: { originality: 6, quality: 6, clarity: 6, relevance: 6, significance: 6 },
      recommendation: 'Minor revision',
      comments: 'WIP draft note that must not become originalRemarks.',
      draft: true
    });
    assertStatus(draftRes, 200);

    // Submit formal review
    const finalRevRes = await reviewer1Client.post(`/api/staff/assignments/${asgId}/review`, {
      scores: { originality: 8, quality: 8, clarity: 8, relevance: 8, significance: 8 },
      recommendation: 'Accept',
      comments: 'Final submitted reviewer remarks with thorough technical evaluation.',
      strengths: 'Strong evaluation.',
      weaknesses: 'Minor typos.',
      confidential: 'Secret committee note'
    });
    assertStatus(finalRevRes, 200);

    // Admin view before Track Chair approval must mask unmoderated remarks
    const adminPre = await adminClient.get(`/api/staff/submissions/${modSubId}`);
    assertStatus(adminPre, 200);
    assert.equal(adminPre.body.reviews[0].comments, '[Pending Track Chair moderation]');
    assert.equal(adminPre.body.reviews[0].originalRemarks, undefined);

    // Track Chair submits recommendation WITHOUT approving reviewer remarks
    await chairAiClient.post(`/api/staff/submissions/${modSubId}/track-chair-recommendation`, {
      recommendation: 'Accept',
      internalComments: 'Chair recommends accept'
    });

    // Admin decision without force MUST still return 409 because peer review remarks are unapproved
    const blockedWithRec = await adminClient.post(`/api/staff/submissions/${modSubId}/decision`, {
      decision: 'accept'
    });
    assertStatus(blockedWithRec, 409);

    // Explicit force: true overrides gate, but unapproved remarks MUST NOT leak to author views
    const forcedRes = await adminClient.post(`/api/staff/submissions/${modSubId}/decision`, {
      decision: 'accept',
      force: true
    });
    assertStatus(forcedRes, 200);

    const fbRes = await authorClient.get(`/api/staff/submissions/${modSubId}/author-feedback`);
    assertStatus(fbRes, 200);
    assert.equal(
      fbRes.body.feedback.some(f => f.stage === 'Peer Review'),
      false,
      'Unapproved peer review remarks must not leak via author-feedback'
    );

    const trackRes = await authorClient.post('/api/track', {
      id: modSubId,
      email: 'author_mod_gate@ptut.edu.pk'
    });
    assertStatus(trackRes, 200);
    assert.equal(trackRes.body.reviews.length, 0, 'Unapproved reviews must not appear in public tracker');

    // Now Track Chair moderates remarks: originalRemarks must reflect final formal review, NOT draft
    const modRes = await chairAiClient.post(`/api/staff/submissions/${modSubId}/reviews/reviewer1/remarks`, {
      comments: 'Chair-edited approved remarks.',
      approved: true
    });
    assertStatus(modRes, 200);
    assert.equal(modRes.body.originalRemarks.comments, 'Final submitted reviewer remarks with thorough technical evaluation.');
    assert.equal(modRes.body.editedRemarks.comments, 'Chair-edited approved remarks.');
  });

  it('10. Decision gate blocks draft-only & revision-stage unapproved reviews, preserves originalRemarks across draft/multi-round, scopes moderation 404, suppresses draft notifications, and sanitizes my-submissions history/chair comments', async () => {
    const reviewer2Client = await ApiClient.asReviewer(base, 'reviewer2', serverEnv.fetch);
    const subRes = await authorClient.postMultipart(
      '/api/submissions',
      {
        ...sampleSubmissionFields,
        title: 'Multi Round & Privacy Hardening ' + generateTitle(4),
        abstract: generateAbstract(220),
        theme: '1. Artificial Intelligence, Computing & Digital Technologies',
        contactEmail: 'author_it3@ptut.edu.pk'
      },
      { abstractFile: [samplePdfBuffer, 'paper.pdf'] }
    );
    assertStatus(subRes, 201);
    const subId = subRes.body.id;

    await chairAiClient.post(`/api/staff/submissions/${subId}/screen-abstract`, { action: 'approve' });
    await authorClient.postMultipart(`/api/track/${subId}/paper`, {}, { paperPdf: [samplePdfBuffer, 'full_r1.pdf'] });
    const asgRes = await chairAiClient.post(`/api/staff/submissions/${subId}/assign-reviewer`, {
      reviewerUsername: 'reviewer1',
      workType: 'formal_review'
    });
    assertStatus(asgRes, 200);
    const asgId = asgRes.body.reviewerAssignments[0].id;

    // 1. Draft notification suppression & draft-only decision gate
    const preChairNotifs = (await chairAiClient.get('/api/auth/notifications')).body.length;
    const preLogs = (await adminClient.get('/api/staff/activity-logs')).body.filter(
      l => l.targetId === subId && l.action === 'submit_formal_review'
    ).length;

    const draftOnly = await reviewer1Client.post(`/api/staff/submissions/${subId}/reviews`, {
      scores: { originality: 6, quality: 6, clarity: 6, relevance: 6, significance: 6 },
      recommendation: 'Accept',
      comments: 'Draft only remarks not yet submitted.',
      draft: true
    });
    assertStatus(draftOnly, 200);

    const postChairNotifs = (await chairAiClient.get('/api/auth/notifications')).body.length;
    const postLogs = (await adminClient.get('/api/staff/activity-logs')).body.filter(
      l => l.targetId === subId && l.action === 'submit_formal_review'
    ).length;
    assert.equal(postChairNotifs, preChairNotifs, 'Draft save must not emit Track Chair notifications');
    assert.equal(postLogs, preLogs, 'Draft save must not log submit_formal_review');

    const draftGate = await adminClient.post(`/api/staff/submissions/${subId}/decision`, { decision: 'accept' });
    assertStatus(draftGate, 409);

    // 2. Submit R1, moderate R1, save draft after submission, resubmit R1 -> originalRemarks must remain INITIAL
    const r1Submit = await reviewer1Client.post(`/api/staff/assignments/${asgId}/review`, {
      scores: { originality: 7, quality: 7, clarity: 7, relevance: 7, significance: 7 },
      recommendation: 'Minor revision',
      comments: 'INITIAL_IMMUTABLE_CRITIQUE: Needs minor fixes in abstract and table 1.'
    });
    assertStatus(r1Submit, 200);

    // Unknown reviewId must return 404 (not fall back to item.reviews[0])
    const notFoundMod = await chairAiClient.post(`/api/staff/submissions/${subId}/reviews/nonexistent_reviewer/remarks`, {
      approved: true
    });
    assertStatus(notFoundMod, 404);

    const r1Mod = await chairAiClient.post(`/api/staff/submissions/${subId}/reviews/reviewer1/remarks`, {
      comments: 'R1_CHAIR_EDITED',
      approved: true
    });
    assertStatus(r1Mod, 200);

    // Draft save after submitted review must not erase originalRemarks
    const postSubmitDraft = await reviewer1Client.post(`/api/staff/assignments/${asgId}/review`, {
      scores: { originality: 9, quality: 9, clarity: 9, relevance: 9, significance: 9 },
      recommendation: 'Accept',
      comments: 'WIP draft trying to overwrite originalRemarks.',
      draft: true
    });
    assertStatus(postSubmitDraft, 200);

    const r1Resubmit = await reviewer1Client.post(`/api/staff/assignments/${asgId}/review`, {
      scores: { originality: 9, quality: 9, clarity: 9, relevance: 9, significance: 9 },
      recommendation: 'Accept',
      comments: 'REWRITTEN_CRITIQUE: Everything looks great after all, strong accept!'
    });
    assertStatus(r1Resubmit, 200);
    assert.equal(
      r1Resubmit.body.myReview.originalRemarks.comments,
      'INITIAL_IMMUTABLE_CRITIQUE: Needs minor fixes in abstract and table 1.'
    );

    // Re-moderate R1 and issue minor_revision
    await chairAiClient.post(`/api/staff/submissions/${subId}/reviews/reviewer1/remarks`, {
      comments: 'R1_FINAL_MODERATED',
      approved: true
    });

    // Track chair submits confidential internalComments
    await chairAiClient.post(`/api/staff/submissions/${subId}/track-chair-recommendation`, {
      recommendation: 'Minor revision',
      internalComments: 'SECRET_CHAIR_RATIONALE_DO_NOT_LEAK'
    });

    const r1Decision = await adminClient.post(`/api/staff/submissions/${subId}/decision`, {
      decision: 'minor',
      note: 'Please revise.'
    });
    assertStatus(r1Decision, 200);
    assert.equal(r1Decision.body.status, 'minor_revision');

    // Unapproved review in minor_revision must block decision (Admin assigns cross-track reviewer2)
    const r2Asg = await adminClient.post(`/api/staff/submissions/${subId}/assign-reviewer`, {
      reviewerUsername: 'reviewer2',
      workType: 'formal_review'
    });
    assertStatus(r2Asg, 200);
    await reviewer2Client.post(`/api/staff/submissions/${subId}/reviews`, {
      scores: { originality: 3, quality: 3, clarity: 3, relevance: 3, significance: 3 },
      recommendation: 'Reject',
      comments: 'Unapproved rejection during minor_revision status.'
    });
    const minorRevGate = await adminClient.post(`/api/staff/submissions/${subId}/decision`, { decision: 'accept' });
    assertStatus(minorRevGate, 409);

    // Author my-submissions must anonymize reviewer names in history & strip trackChairRecommendation(s)
    const myRes = await authorClient.get('/api/staff/my-submissions');
    assertStatus(myRes, 200);
    const mySub = myRes.body.find(s => s.id === subId);
    assert.ok(mySub);
    assert.equal(mySub.trackChairRecommendation, undefined);
    assert.equal(mySub.trackChairRecommendations, undefined);
    assert.doesNotMatch(JSON.stringify(mySub), /SECRET_CHAIR_RATIONALE_DO_NOT_LEAK/);
    assert.doesNotMatch(JSON.stringify(mySub.history || []), /Muhammad Imran|reviewer1|reviewer2/i);

    // 3. Round 2 isolation: Round 2 submission must NOT inherit R1 originalRemarks; moderating R1 must NOT clobber R2 formalReview
    const revUpload = await authorClient.postMultipart(
      `/api/track/${subId}/paper`,
      {},
      { paperPdf: [samplePdfBuffer, 'full_r2.pdf'], response: [samplePdfBuffer, 'resp.pdf'] }
    );
    assertStatus(revUpload, 200);
    assert.equal(revUpload.body.round, 2);

    const r2Submit = await reviewer1Client.post(`/api/staff/assignments/${asgId}/review`, {
      scores: { originality: 8, quality: 8, clarity: 8, relevance: 8, significance: 8 },
      recommendation: 'Accept',
      comments: 'ROUND_2_ORIGINAL_COMMENTS: Revisions are satisfactory and complete.'
    });
    assertStatus(r2Submit, 200);

    // Retroactively moderate Round 1
    const retroModR1 = await chairAiClient.post(`/api/staff/submissions/${subId}/reviews/reviewer1/remarks`, {
      round: 1,
      comments: 'ROUND_1_EDITED_AGAIN',
      approved: true
    });
    assertStatus(retroModR1, 200);

    const adminAfter = await adminClient.get(`/api/staff/submissions/${subId}`);
    assertStatus(adminAfter, 200);
    const asg1 = adminAfter.body.reviewerAssignments.find(a => a.reviewerUsername === 'reviewer1');
    assert.equal(asg1.formalReview.round, 2);
    assert.equal(asg1.formalReview.approved, false, 'Moderating Round 1 must not approve Round 2 formalReview');
    assert.equal(asg1.formalReview.comments, '[Pending Track Chair moderation]');

    const tcAfter = await chairAiClient.get(`/api/staff/submissions/${subId}`);
    const tcAsg1 = tcAfter.body.reviewerAssignments.find(a => a.reviewerUsername === 'reviewer1');
    assert.equal(
      tcAsg1.formalReview.originalRemarks.comments,
      'ROUND_2_ORIGINAL_COMMENTS: Revisions are satisfactory and complete.'
    );
  });
});
