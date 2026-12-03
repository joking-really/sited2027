const assert = require('node:assert/strict');
const fallbackManager = require('../lib/ai/fallbackManager');

async function runVerification() {
  console.log('====================================================');
  console.log('ConferAI Chatbot Verification Test Suite');
  console.log('====================================================\n');

  let passedTests = 0;
  let totalTests = 0;

  function record(title, pass, details) {
    totalTests++;
    if (pass) {
      passedTests++;
      console.log(`[PASS] ${title}`);
    } else {
      console.error(`[FAIL] ${title}`);
      if (details) console.error(`       Details: ${details}`);
    }
  }

  // 1. Tracks and Chairs Query
  console.log('--- Test 1: Tracks and Chairs Inquiry ---');
  const trackQuery = 'What are the 10 conference tracks and their chairs?';
  const trackRes = await fallbackManager.answerQuery(trackQuery);
  console.log(`Query: "${trackQuery}"`);
  console.log(`Reply Preview:\n${trackRes.reply.slice(0, 300)}...\n`);

  const requiredChairs = [
    { track: '01', name: 'Dr. Zaigham Mushtaq' },
    { track: '02', name: 'Dr. Hafiz Muhammad Obaid' },
    { track: '03', name: 'Prof. Dr. Tipu Sultan' },
    { track: '04', name: 'Engr. Muhammad Noman' },
    { track: '05', name: 'Prof. Dr. Muhammad Usman Rashid' },
    { track: '06', name: 'Dr. Nijah Akram' },
    { track: '07', name: 'Dr. Hafiz Abdul Muqeet' },
    { track: '08', name: 'Engr. M. Junaid Saleem' },
    { track: '09', name: 'Dr. Usman Ahmed' },
    { track: '10', name: 'Dr. Ali Tabraiz' }
  ];

  for (const { track, name } of requiredChairs) {
    const hasTrack = trackRes.reply.includes(`Track ${track}`) || trackRes.reply.includes(`Track ${parseInt(track, 10)}`);
    const hasChair = trackRes.reply.includes(name);
    record(`Track ${track} present with designated chair ${name}`, hasTrack && hasChair, `Found track: ${hasTrack}, Found chair: ${hasChair}`);
  }

  // 2. Submission Deadlines Query
  console.log('\n--- Test 2: Submission Deadlines Inquiry ---');
  const deadlineQuery = 'What are the submission deadlines?';
  const deadlineRes = await fallbackManager.answerQuery(deadlineQuery);
  console.log(`Query: "${deadlineQuery}"`);
  console.log(`Reply:\n${deadlineRes.reply}\n`);

  record('Abstract Submission Deadline Dec 31, 2026', /December 31, 2026|Dec 31, 2026/i.test(deadlineRes.reply));
  record('Abstract Decisions Jan 7, 2027', /January 7, 2027|Jan 7, 2027/i.test(deadlineRes.reply));
  record('Full Paper Submission Deadline Jan 31, 2027', /January 31, 2027|Jan 31, 2027/i.test(deadlineRes.reply));
  record('Early-Bird Registration Feb 10, 2027', /February 10, 2027|Feb 10, 2027/i.test(deadlineRes.reply));
  record('Paper Decisions Feb 14, 2027', /February 14, 2027|Feb 14, 2027/i.test(deadlineRes.reply));
  record('Camera-Ready Submission Feb 27, 2027', /February 27, 2027|Feb 27, 2027/i.test(deadlineRes.reply));
  record('Conference Dates April 8-9, 2027', /April 8[–-]9, 2027/i.test(deadlineRes.reply));

  // 3. Registration Fees Query
  console.log('\n--- Test 3: Registration Fees Inquiry ---');
  const feeQuery = 'What are the registration fees?';
  const feeRes = await fallbackManager.answerQuery(feeQuery);
  console.log(`Query: "${feeQuery}"`);
  console.log(`Reply:\n${feeRes.reply}\n`);

  record('Local Author PKR 5,000', /PKR\s*5,000/i.test(feeRes.reply));
  record('Local Student PKR 2,000', /PKR\s*2,000/i.test(feeRes.reply));
  record('International Author $150', /\$?150/i.test(feeRes.reply));
  record('International Student $100', /\$?100/i.test(feeRes.reply));

  // 4. Paper Formatting Guidelines Query
  console.log('\n--- Test 4: Paper Formatting Guidelines Inquiry ---');
  const formatQuery = 'What are the paper formatting guidelines?';
  const formatRes = await fallbackManager.answerQuery(formatQuery);
  console.log(`Query: "${formatQuery}"`);
  console.log(`Reply:\n${formatRes.reply}\n`);

  record('Abstract word limit (200-300 words)', /200\s*(?:to|[–-])\s*300\s*words/i.test(formatRes.reply));
  record('Abstract format (.docx)', /\.docx/i.test(formatRes.reply));
  record('Abstract keywords (4-6)', /4\s*(?:to|[–-])\s*6\s*keywords/i.test(formatRes.reply));
  record('Full paper page limit (6 pages)', /6\s*pages/i.test(formatRes.reply));
  record('Full paper formats (.docx and .pdf)', /\.docx/i.test(formatRes.reply) && /\.pdf/i.test(formatRes.reply));
  record('Typography and layout (A4, Times New Roman 11)', /A4/i.test(formatRes.reply) && /Times New Roman/i.test(formatRes.reply));
  record('Turnitin similarity requirement (18%, single source <= 5%)', /18%/i.test(formatRes.reply) && /5%/i.test(formatRes.reply));

  // 5. Paper Tracking Intent & Redirection
  console.log('\n--- Test 5: Paper Tracking Inquiry ---');
  const trackQuery1 = 'How can I track my paper?';
  const trackRes1 = await fallbackManager.answerQuery(trackQuery1);
  console.log(`Query: "${trackQuery1}"`);
  console.log(`Reply:\n${trackRes1.reply}\n`);

  record('Paper tracking redirects to /tracker', trackRes1.reply.includes('/tracker'));
  record('Mentions Submission ID and corresponding author email', /Submission ID/i.test(trackRes1.reply) && /email/i.test(trackRes1.reply));
  record('Protects confidentiality/privacy', /confidentiality|privacy|secure/i.test(trackRes1.reply));

  const trackQuery2 = 'Can you check status of paper SITED27-0042?';
  const trackRes2 = await fallbackManager.answerQuery(trackQuery2);
  record('Specific paper ID query also redirects to /tracker safely', trackRes2.reply.includes('/tracker') && trackRes2.reply.includes('SITED27-0042'));

  // 6. Identity Inquiries
  console.log('\n--- Test 6: Identity Inquiries ---');
  const identityQueries = ['Who are you?', 'What is your name?'];
  for (const idQ of identityQueries) {
    const idRes = await fallbackManager.answerQuery(idQ);
    console.log(`Query: "${idQ}" -> Reply:\n${idRes.reply}\n`);
    record(`Identity query "${idQ}" identifies as ConferAI`, idRes.reply.includes('ConferAI') && !idRes.reply.includes('ConferAI ASTC'));
  }

  // 7. Secretariat Contact & Official Email Inquiries
  console.log('\n--- Test 7: Secretariat Contact & Official Email Inquiries ---');
  const contactQuery1 = 'what is the mail id of sited?';
  const contactRes1 = await fallbackManager.answerQuery(contactQuery1);
  console.log(`Query: "${contactQuery1}"\nReply:\n${contactRes1.reply}\n`);
  record('Query "what is the mail id of sited?" returns official email sited@ptut.edu.pk', contactRes1.reply.includes('sited@ptut.edu.pk'));
  record('Query "what is the mail id of sited?" returns secretariat phone +92 42 9933 2438 (Ext. 304)', contactRes1.reply.includes('+92 42 9933 2438 (Ext. 304)'));

  const contactQuery2 = 'how can I contact the conference secretariat?';
  const contactRes2 = await fallbackManager.answerQuery(contactQuery2);
  record('Secretariat contact inquiry returns sited@ptut.edu.pk', contactRes2.reply.includes('sited@ptut.edu.pk'));

  console.log('\n====================================================');
  console.log(`Verification Summary: ${passedTests} / ${totalTests} tests passed`);
  console.log('====================================================');

  if (passedTests !== totalTests) {
    process.exit(1);
  }
}

runVerification().catch(err => {
  console.error('Verification failed with uncaught exception:', err);
  process.exit(1);
});
