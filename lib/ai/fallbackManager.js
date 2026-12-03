const providerManager = require('./providers');
const vectorStore = require('./vectorStore');
const conferenceSettings = require('../conferenceSettings');

// Clean and extract citations from retrieved chunks
function buildCitations(chunks) {
  const seenUrls = new Set();
  const citations = [];

  for (const chunk of chunks) {
    const key = `${chunk.title}-${chunk.section}-${chunk.url}`;
    if (!seenUrls.has(key)) {
      seenUrls.add(key);
      citations.push({
        title: chunk.title,
        section: chunk.section,
        category: chunk.category,
        url: chunk.url || null,
        relevanceScore: chunk.score
      });
    }
  }

  return citations.slice(0, 3);
}

// Check for submission tracking inquiry
function checkPaperTrackingIntent(query) {
  const lower = query.toLowerCase();
  // Exclude conference years 2026 and 2027 from being treated as paper submission IDs
  const idMatch = query.match(/(?:SITED|CITED)(?:27)?[- ]?(?!202[67]\b)\d{4}\b/i) ||
    query.match(/(?:SITED|CITED)27-\d{4}\b/i);
  const asksStatus = /track|status|my paper|my submission|decision on paper|acceptance status|where is my paper/i.test(lower);
  const asksReview = /review comments|reviewer score|who is reviewing|why rejected|reviewer feedback/i.test(lower);

  if (idMatch || (asksStatus && /paper|submission/i.test(lower)) || asksReview) {
    return {
      isTrackingQuery: true,
      paperId: idMatch ? idMatch[0].toUpperCase().replace(/\s+/, '-') : null
    };
  }
  return { isTrackingQuery: false };
}

// Check for greeting, conversational pleasantry, or bot identity inquiry
function isGreetingOrIdentity(query) {
  if (!query) return false;
  const clean = query.trim().toLowerCase().replace(/[^a-z0-9\s]/g, '');

  // If the query contains substantive conference questions, it is not a pure greeting/identity query
  const conferenceTerms = [
    'track', 'tracks', 'theme', 'themes', 'chair', 'chairs', 'deadline', 'deadlines',
    'date', 'dates', 'fee', 'fees', 'cost', 'costs', 'pricing', 'guideline', 'guidelines',
    'format', 'formatting', 'template', 'templates', 'word limit', 'page limit',
    'similarity', 'turnitin', 'submit', 'submission', 'abstract', 'paper', 'manuscript',
    'venue', 'travel', 'hotel', 'visa', 'register', 'registration', 'author', 'reviewer',
    'schedule', 'program', 'secretariat', 'location', 'ptut', 'email', 'mail', 'contact', 'phone'
  ];
  if (conferenceTerms.some(term => new RegExp(`\\b${term}\\b`, 'i').test(clean))) {
    return false;
  }

  const identityPatterns = [
    'who are you', 'what are you', 'what is your name', 'tell me your name', 'your name',
    'who is this', 'who are u', 'what is ur name', 'introduce yourself', 'who made you',
    'who created you', 'what is the name of this assistant', 'what is the name of this chatbot',
    'what is the chatbot name', 'whats your name', 'who built you', 'conferai'
  ];
  if (identityPatterns.some(k => clean.includes(k))) return true;

  const exactGreetings = new Set([
    'hi', 'hello', 'hey', 'hiya', 'howdy', 'greetings', 'salam', 'assalam o alaikum',
    'asalam o alaikum', 'assalam alaikum', 'aoa',
    'good morning', 'good afternoon', 'good evening', 'good day',
    'help', 'help me', 'can you help me', 'thanks', 'thank you', 'ok', 'okay', 'nice'
  ]);
  if (exactGreetings.has(clean)) return true;
  return /^(hi|hello|hey|greetings|salam|aoa)\b/i.test(query.trim()) && query.trim().split(/\s+/).length <= 5;
}

// Dynamic SITED 2027 Live Conference Track Overview & Fees from Admin Panel Store
function getLiveTracksOverview() {
  try {
    const { getActiveTracks } = require('../tracks');
    const liveTracks = getActiveTracks();
    if (liveTracks && liveTracks.length) {
      return liveTracks.map(t => ({
        no: String(t.no || '').padStart(2, '0'),
        title: (t.title || '').replace(/^track\s*\d+[\.\:\-]?\s*/i, '').replace(/^\d+[\.\:\-]?\s*/, '').trim(),
        chair: t.chair || 'Designated Track Chair',
        focus: t.summary || (Array.isArray(t.topics) ? t.topics.slice(0, 6).join(', ') : t.overview || '')
      }));
    }
  } catch (err) {
    console.warn('Could not load live tracks for chatbot:', err.message);
  }
  return [
    { no: '01', title: 'Artificial Intelligence, Computing & Digital Technologies', chair: 'Dr. Zaigham Mushtaq', focus: 'Generative AI, LLMs, machine learning, data science, cybersecurity, cloud/edge computing, IoT, digital twins, and software engineering' },
    { no: '02', title: 'Electrical, Electronics, Automation & Smart Technologies', chair: 'Dr. Hafiz Muhammad Obaid', focus: 'Power systems, renewable energy integration, smart grids, control engineering, automation, embedded systems, instrumentation, and industrial robotics' },
    { no: '03', title: 'Mechanical, Manufacturing & Industrial Technologies', chair: 'Prof. Dr. Tipu Sultan', focus: 'Smart and additive manufacturing (3D printing), Industry 4.0/5.0, mechatronics, advanced materials, product design, and robotics' },
    { no: '04', title: 'Automotive, Mobility & Transportation Technologies', chair: 'Engr. Muhammad Noman', focus: 'Electric vehicles (EV/HEV), battery management systems, autonomous vehicles, intelligent transportation systems (ITS), and sustainable mobility' },
    { no: '05', title: 'Civil Engineering, Construction & Infrastructure Technologies', chair: 'Prof. Dr. Muhammad Usman Rashid', focus: 'Structural & geotechnical engineering, transportation infrastructure, hydrology, water resources, surveying, GIS, sustainable materials, and BIM' },
    { no: '06', title: 'Architecture, Built Environment & Sustainable Design', chair: 'Dr. Nijah Akram', focus: 'Sustainable architectural design, green buildings, urban planning, heritage conservation, vernacular architecture, and building energy modeling' },
    { no: '07', title: 'Energy, Environment & Sustainable Development', chair: 'Dr. Hafiz Abdul Muqeet', focus: 'Solar, wind, hydro & bioenergy systems, hydrogen fuels, energy storage, carbon capture (CCUS), environmental monitoring, and wastewater treatment' },
    { no: '08', title: 'Fashion Design & Textile Technology', chair: 'Engr. M. Junaid Saleem', focus: 'Smart and functional textiles, wearable electronics, sustainable apparel, circular fashion, digital fashion, and advanced fiber processing' },
    { no: '09', title: 'Textile Engineering, Innovation, Industrial R&D', chair: 'Dr. Usman Ahmed', focus: 'Advanced textile materials, technical & smart e-textiles, functional fabrics, nanotechnology in textiles, wearable tech, and sustainable industrial R&D' },
    { no: '10', title: 'Mathematics & Applied Sciences', chair: 'Dr. Ali Tabraiz', focus: 'Pure and applied mathematics, mathematical modeling, computational sciences, physics, chemistry, biology, data science, and emerging technologies' }
  ];
}

function buildTracksResponse() {
  const confName = conferenceSettings.getSettings().conferenceName || 'SITED 2027';
  const tracks = getLiveTracksOverview();
  const trackLines = tracks.map(t => {
    const padNo = String(t.no || '').padStart(2, '0');
    const cleanTitle = (t.title || '').replace(/^track\s*\d+[\.\:\-]?\s*/i, '').replace(/^\d+[\.\:\-]?\s*/, '').trim();
    return `**Track ${padNo}: ${cleanTitle}**\n` +
      `- **Track Chair:** ${t.chair}\n` +
      `- **Key Scope:** ${t.focus}.`;
  }).join('\n\n');

  return `${confName} features ${tracks.length} official conference tracks and designated track chairs:\n\n${trackLines}\n\n` +
    `You can submit your paper or abstract via the **[Submission Portal](/submit)** or explore detailed scopes on the **[Conference Website](/#themes)**.`;
}

function getLiveFeesSchedule() {
  try {
    const { FEES } = require('../conference');
    if (FEES) {
      return [
        `- **${FEES['local-author']?.label || 'Local Author (Faculty / Industry / General)'}:** ${FEES['local-author']?.amount || 'PKR 5,000'} per paper`,
        `- **${FEES['local-student']?.label || 'Local Student'}:** ${FEES['local-student']?.amount || 'PKR 2,000'} per paper (verified student ID required)`,
        `- **${FEES['international-author']?.label || 'International Author'}:** ${FEES['international-author']?.amount || 'US $150'} per paper`,
        `- **${FEES['international-student']?.label || 'International Student'}:** ${FEES['international-student']?.amount || 'US $100'} per paper (verified student ID required)`
      ].join('\n');
    }
  } catch (err) {
    console.warn('Could not load live fees for chatbot:', err.message);
  }
  return `- **Local Author (Faculty / Industry / General):** PKR 5,000 per paper\n- **Local Student:** PKR 2,000 per paper\n- **International Author:** US $150 per paper\n- **International Student:** US $100 per paper`;
}

function buildDeadlinesResponse() {
  const cs = conferenceSettings;
  const confSettings = cs.getSettings();
  const d = confSettings.dates || {};
  const confName = confSettings.conferenceName || 'SITED 2027';
  return `Here are the official important dates and submission deadlines for **${confName}** (all deadlines close at 23:59 PKT, UTC+5):\n\n` +
    `- **Abstract Submission Deadline:** ${cs.formatHumanDate(d.abstractDeadline || '2026-12-31')}\n` +
    `- **Abstract Decisions:** ${cs.formatHumanDate(d.abstractDecisions || '2027-01-07')}\n` +
    `- **Full Paper Submission Deadline:** ${cs.formatHumanDate(d.fullPaperDeadline || '2027-01-31')}\n` +
    `- **Early-Bird Registration Deadline:** ${cs.formatHumanDate(d.earlyBird || '2027-02-10')}\n` +
    `- **Paper Decisions:** ${cs.formatHumanDate(d.paperDecisions || '2027-02-14')}\n` +
    `- **Camera-Ready Submission Deadline:** ${cs.formatHumanDate(d.cameraReadyDeadline || '2027-02-27')}\n` +
    `- **Conference Dates:** ${cs.formatDateRange(d.conferenceStart || '2027-04-08', d.conferenceEnd || '2027-04-09')} (Held at Punjab Tianjin University of Technology, Lahore, Pakistan in hybrid format)\n\n` +
    `For more information, please visit the **[Dates & Fees](/dates-fees)** page.`;
}

function buildFeesResponse() {
  const cs = conferenceSettings;
  const confSettings = cs.getSettings();
  const d = confSettings.dates || {};
  const confName = confSettings.conferenceName || 'SITED 2027';
  const feesBody = getLiveFeesSchedule();
  return `The official registration fee schedule for **${confName}** is as follows (fee per paper):\n\n` +
    `${feesBody}\n\n` +
    `**Registration Notes:**\n` +
    `- Early-bird registration deadline is **${cs.formatHumanDate(d.earlyBird || '2027-02-10')}**.\n` +
    `- At least one author per accepted paper must complete registration to be included in the proceedings.\n` +
    `- Official bank payment details are provided upon paper acceptance.\n\n` +
    `For complete details, please visit the **[Dates & Fees](/dates-fees)** page.`;
}

function buildFormattingResponse() {
  const cs = conferenceSettings;
  const confSettings = cs.getSettings();
  const d = confSettings.dates || {};
  const confName = confSettings.conferenceName || 'SITED 2027';
  return `Here are the official paper formatting and submission guidelines for **${confName}**:\n\n` +
    `### 1. Abstract Guidelines (Stage 1 — Deadline: ${cs.formatShortDate(d.abstractDeadline || '2026-12-31')})\n` +
    `- **Word Limit:** Strictly **200 to 300 words**, formatted as a single coherent paragraph.\n` +
    `- **Title:** Up to 20 words maximum, concise and without abbreviations.\n` +
    `- **Keywords:** 4 to 6 keywords separated by semicolons.\n` +
    `- **Format:** Microsoft Word format (**\.docx**) using official template.\n` +
    `- **Restrictions:** No references, no figures, no tables, and no equations in the abstract.\n\n` +
    `### 2. Full Paper Guidelines (Stage 2 — Deadline: ${cs.formatShortDate(d.fullPaperDeadline || '2027-01-31')})\n` +
    `- **Page Limit:** Exactly up to **6 pages** including all figures, tables, and references.\n` +
    `- **File Formats:** Both Microsoft Word (**\.docx**) AND PDF (**\.pdf**) versions must be submitted.\n` +
    `- **Layout & Typography:** A4 single column; margins: top/bottom 2.5 cm, left/right 2.0 cm. Times New Roman 11 pt for body text; paper title 16 pt bold.\n` +
    `- **Style:** IEEE numbered citation style (APA 7th edition allowed for management/design tracks).\n` +
    `- **Review Process:** Double-blind peer review (remove all author names, emails, and institutional affiliations from the review copy).\n\n` +
    `### 3. Turnitin Similarity Requirements\n` +
    `- Overall Turnitin similarity score must be **18% or less**.\n` +
    `- Similarity from any single individual source must not exceed **5%**.\n\n` +
    `### 4. Camera-Ready Submission (Stage 3 — Deadline: ${cs.formatShortDate(d.cameraReadyDeadline || '2027-02-27')})\n` +
    `- Requires final .docx, final .pdf, response to reviewer comments, signed copyright agreement, and fee payment receipt.\n\n` +
    `Please refer to the full **[Author Guidelines](/guidelines)** for templates and detailed instructions.`;
}

function isTracksOrChairsQuery(query) {
  if (!query) return false;
  const q = query.toLowerCase();
  const asksTracks = /\b(tracks?|themes?|thematic areas?|research scopes?|research areas?)\b/i.test(q);
  const asksChairs = /\b(chairs?|track chairs?|tpc chairs?)\b/i.test(q);
  const mentionsAll = /\b(10|ten|12|twelve|all|list|what are|available|names|who are)\b/i.test(q);

  // If asking for a single specific track without asking for all (e.g. "chair for track 1"), allow standard retrieval
  const isSingleTrackOnly = /\btrack\s*(0?[1-9]|1[0-2])\b/i.test(q) && !mentionsAll;
  if (isSingleTrackOnly) return false;

  return (asksTracks || asksChairs);
}

function isDeadlinesQuery(query) {
  if (!query) return false;
  const q = query.toLowerCase();
  const mentionsDeadlines = /\b(deadlines?|dates?|timeline|schedule|due date|submission date|when is the deadline|when to submit)\b/i.test(q);
  const mentionsFees = /\b(fee|fees|registration fee|payment)\b/i.test(q);
  return mentionsDeadlines && !mentionsFees;
}

function isFeesQuery(query) {
  if (!query) return false;
  const q = query.toLowerCase();
  return /\b(fees?|registration fee|registration fees|cost|pricing|how much.*register|payment.*policy)\b/i.test(q);
}

function isFormattingQuery(query) {
  if (!query) return false;
  const q = query.toLowerCase();
  return /\b(formatting|formatting guidelines|template|word limit|page limit|similarity|turnitin|guidelines|abstract format|full paper format|ieee style)\b/i.test(q) &&
    !/\b(fee|fees|dates?|deadline)\b/i.test(q);
}

function isContactOrSecretariatQuery(query) {
  if (!query) return false;
  const q = query.toLowerCase();
  return /\b(email|emails|mail|mail id|mailid|mail address|email address|e-mail|contact|contacts|contact us|contact info|contact details|secretariat|phone|telephone|extension|ext 304|ext\. 304|reach out|get in touch)\b/i.test(q);
}

function buildContactResponse() {
  return `You can reach the official **SITED 2027 Conference Secretariat** through the following contact channels:\n\n` +
    `- **Official Email:** sited@ptut.edu.pk\n` +
    `- **Secretariat Phone:** +92 42 9933 2438 (Ext. 304) (PTUT Lahore)\n` +
    `- **Alternative Extension:** Ext. 104\n` +
    `- **Location:** Punjab Tianjin University of Technology (PTUT), Civil Defence Road, Block 1, Sector C-II, Township, Lahore 54770, Pakistan\n` +
    `- **Working Hours:** Monday to Friday, 09:00 to 17:00 PKT\n` +
    `- **Focal Persons for Submissions & Portal:** Mr. Hafiz Muhammad Ateeq Ur Rehman (ateeq.rehman@ptut.edu.pk) and Engr. M. Junaid Saleem (junaid.saleem@ptut.edu.pk)\n\n` +
    `*Note: For inquiries regarding paper submissions, please always include your Submission ID (e.g., SITED27-0001) in your message.*`;
}

// Built-in intelligent RAG synthesis engine
// Formats an exact, verified response from the retrieved knowledge chunks
function synthesizeFromRagContext(query, chunks, settings) {
  // Contact & Secretariat / Official Email Inquiry
  if (isContactOrSecretariatQuery(query)) {
    return {
      text: buildContactResponse(),
      sources: [{
        title: 'Organizing Committee & Conference Secretariat Contacts',
        section: 'Conference Secretariat & Contact Information',
        category: 'Organizing Committee',
        url: '/contact',
        relevanceScore: 1.0
      }]
    };
  }

  if (isGreetingOrIdentity(query)) {
    return {
      text: "Hello! I am **ConferAI**, the official AI conference assistant for **SITED 2027** at Punjab Tianjin University of Technology (PTUT), Lahore.\n\nI can help you with conference tracks, paper formatting rules, submission deadlines, registration fees, venue details, and author instructions. How can I help you today?",
      sources: []
    };
  }

  // Conference Tracks and Chairs Inquiry
  if (isTracksOrChairsQuery(query)) {
    const trackCount = getLiveTracksOverview().length;
    return {
      text: buildTracksResponse(),
      sources: [{
        title: `The ${trackCount} SITED 2027 Conference Tracks & Research Scopes`,
        section: 'Conference Tracks and Track Chairs',
        category: 'Conference Tracks',
        url: '/#themes',
        relevanceScore: 1.0
      }]
    };
  }

  // Submission Deadlines Inquiry
  if (isDeadlinesQuery(query)) {
    return {
      text: buildDeadlinesResponse(),
      sources: [{
        title: 'Important Dates & Deadlines for SITED 2027',
        section: 'Timeline & Key Dates',
        category: 'Important Dates',
        url: '/dates-fees',
        relevanceScore: 1.0
      }]
    };
  }

  // Registration Fees Inquiry
  if (isFeesQuery(query)) {
    return {
      text: buildFeesResponse(),
      sources: [{
        title: 'Registration Fees & Payment Guidelines',
        section: 'Fee Schedule & Instructions',
        category: 'Registration & Fees',
        url: '/dates-fees',
        relevanceScore: 1.0
      }]
    };
  }

  // Paper Formatting & Similarity Inquiry
  if (isFormattingQuery(query)) {
    return {
      text: buildFormattingResponse(),
      sources: [{
        title: 'Call for Papers & Three-Stage Submission Workflow',
        section: 'Author Guidelines & Formatting',
        category: 'Author Guidelines',
        url: '/guidelines',
        relevanceScore: 1.0
      }]
    };
  }

  if (!chunks || chunks.length === 0) {
    return {
      text: "I could not locate verified official information regarding your query in the SITED 2027 conference records. For specific requests, please visit the [SITED 2027 Website](/) or contact the conference secretariat at Punjab Tianjin University of Technology (PTUT), Lahore at **sited@ptut.edu.pk** or **+92 42 9933 2438 (Ext. 304)**.",
      sources: []
    };
  }

  // Synthesize response paragraphs from the top chunks
  const paragraphs = [];
  const primaryChunk = chunks[0];

  // Title / Section highlight
  if (primaryChunk.section && primaryChunk.section !== 'General') {
    paragraphs.push(`**Regarding ${primaryChunk.section} (${primaryChunk.title}):**\n`);
  }

  // Clean the chunk text
  const cleanText = primaryChunk.text
    .split('\n')
    .filter(line => line.trim().length > 0)
    .join('\n\n');
  paragraphs.push(cleanText);

  // If there's a strong secondary chunk with different content, include its salient points
  if (chunks.length > 1 && chunks[1].score >= 0.25) {
    const sec = chunks[1];
    if (sec.section !== primaryChunk.section || sec.title !== primaryChunk.title) {
      paragraphs.push(`\n**Additional Details (${sec.title} — ${sec.section}):**\n${sec.text.split('\n').filter(Boolean).slice(0, 4).join('\n')}`);
    }
  }

  return {
    text: paragraphs.join('\n'),
    sources: buildCitations(chunks)
  };
}

class FallbackManager {
  // Execute RAG pipeline with automatic multi-provider fallback
  async answerQuery(userQuery, conversationHistory = [], options = {}) {
    const startTime = Date.now();
    const settings = providerManager.getSettings();

    // 1. Guardrail / Tracking Check
    const tracking = checkPaperTrackingIntent(userQuery);
    if (tracking.isTrackingQuery) {
      const msg = tracking.paperId
        ? `To protect author confidentiality and peer-review integrity, paper submissions (including **${tracking.paperId}**) cannot be tracked through the public chatbot.\n\nPlease check your status, reviewer decision, and upload camera-ready files securely on the official **[SITED Paper Tracker](/tracker)** using your Submission ID and the registered corresponding author's email address.`
        : `For author confidentiality and privacy, paper submissions and reviewer comments are handled exclusively through the secure **[SITED Paper Tracker](/tracker)**.\n\nPlease visit **[/tracker](/tracker)** and provide your Submission ID (e.g., SITED27-0001) along with your registered corresponding author's email.`;

      return {
        reply: msg,
        sources: [{ title: 'Paper Tracking Portal', section: 'Confidentiality & Tracking', url: '/tracker', relevanceScore: 1.0 }],
        provider: 'sited-security-guardrail',
        providerName: 'SITED Security Filter',
        model: 'guardrail',
        responseTimeMs: Date.now() - startTime,
        fallbackChain: []
      };
    }

    // 1b. Contact, Email & Secretariat Direct Intent
    if (isContactOrSecretariatQuery(userQuery)) {
      return {
        reply: buildContactResponse(),
        sources: [{
          title: 'Organizing Committee & Conference Secretariat Contacts',
          section: 'Conference Secretariat & Contact Information',
          category: 'Organizing Committee',
          url: '/contact',
          relevanceScore: 1.0
        }],
        provider: 'sited-verified-rag',
        providerName: 'SITED Official Secretariat Directory',
        model: 'directory',
        responseTimeMs: Date.now() - startTime,
        fallbackChain: []
      };
    }

    // 2. RAG Retrieval Step
    const topK = options.topK || settings.topK || 4;
    const threshold = options.threshold !== undefined ? options.threshold : (settings.similarityThreshold || 0.15);
    const retrievedChunks = vectorStore.search(userQuery, { topK, threshold });

    // If query is about tracks or chairs, guarantee the comprehensive tracks summary document is in context
    if (isTracksOrChairsQuery(userQuery)) {
      const allTracksChunk = vectorStore.chunks.find(c => c.docId === 'sited-tracks-summary');
      if (allTracksChunk && !retrievedChunks.some(c => c.docId === 'sited-tracks-summary')) {
        retrievedChunks.unshift({ ...allTracksChunk, score: 1.0 });
      }
    }

    // If query is about contact, email, or secretariat, guarantee the secretariat contacts document is in context
    if (isContactOrSecretariatQuery(userQuery)) {
      const contactChunk = vectorStore.chunks.find(c => c.docId === 'sited-committee-contact');
      if (contactChunk && !retrievedChunks.some(c => c.docId === 'sited-committee-contact')) {
        retrievedChunks.unshift({ ...contactChunk, score: 1.0 });
      }
    }

    // 3. Prepare Context String with Live Admin Data Synced on Every Request
    const confSettings = conferenceSettings.getSettings();
    const d = confSettings.dates || {};
    const confName = confSettings.conferenceName || 'SITED 2027';
    const absDue = conferenceSettings.formatHumanDate(d.abstractDeadline || '2026-12-31');
    const absDec = conferenceSettings.formatHumanDate(d.abstractDecisions || '2027-01-07');
    const fullDue = conferenceSettings.formatHumanDate(d.fullPaperDeadline || '2027-01-31');
    const earlyBird = conferenceSettings.formatHumanDate(d.earlyBird || '2027-02-10');
    const paperDec = conferenceSettings.formatHumanDate(d.paperDecisions || '2027-02-14');
    const camDue = conferenceSettings.formatHumanDate(d.cameraReadyDeadline || '2027-02-27');
    const confRange = conferenceSettings.formatDateRange(d.conferenceStart || '2027-04-08', d.conferenceEnd || '2027-04-09');
    const contactEmail = confSettings.contactEmail || 'sited@ptut.edu.pk';
    const contactPhone = confSettings.contactPhone || '+92 42 9933 2438 (Ext. 304)';
    const venue = confSettings.venue || 'Punjab Tianjin University of Technology (PTUT), Lahore, Pakistan';

    const liveTracks = getLiveTracksOverview();
    const liveTracksBlock = liveTracks.map(t =>
      `- Track ${t.no} (${t.title}): Track Chair: ${t.chair}. Scope: ${t.focus}`
    ).join('\n');
    const liveFeesBlock = getLiveFeesSchedule();
    const liveFactSheet = `[OFFICIAL ${confName.toUpperCase()} LIVE METADATA — ADMIN STORE SYNCED]
=== ${liveTracks.length} OFFICIAL CONFERENCE TRACKS & TRACK CHAIRS ===
${liveTracksBlock}

=== OFFICIAL SUBMISSION DEADLINES (23:59 PKT, UTC+5) ===
- Abstract Submission Deadline: ${absDue}
- Abstract Decisions: ${absDec}
- Full Paper Submission Deadline: ${fullDue}
- Early-Bird Registration Deadline: ${earlyBird}
- Paper Decisions: ${paperDec}
- Camera-Ready Submission Deadline: ${camDue}
- Conference Dates: ${confRange} (Held at ${venue} in hybrid format)

=== OFFICIAL REGISTRATION FEES (PER PAPER) ===
${liveFeesBlock}

=== OFFICIAL CONFERENCE SECRETARIAT & CONTACT INFORMATION ===
- Official Email: ${contactEmail}
- Secretariat Phone: ${contactPhone} (PTUT Lahore)
- Alternative Extension: Ext. 104
- Location: Punjab Tianjin University of Technology (PTUT), Civil Defence Road, Block 1, Sector C-II, Township, Lahore 54770, Pakistan
- Working Hours: Monday to Friday, 09:00 to 17:00 PKT`;

    let contextBlock = liveFactSheet;
    if (retrievedChunks.length > 0) {
      contextBlock += '\n\n---\n\n' + retrievedChunks.map((c, i) => `[Source ${i + 1}: ${c.title} | Section: ${c.section}]\n${c.text}`).join('\n\n---\n\n');
    }

    const citations = isTracksOrChairsQuery(userQuery)
      ? [{
        title: `The ${liveTracks.length} ${confName} Conference Tracks & Research Scopes`,
        section: 'Conference Tracks and Track Chairs',
        category: 'Conference Tracks',
        url: '/#themes',
        relevanceScore: 1.0
      }]
      : isContactOrSecretariatQuery(userQuery)
        ? [{
          title: 'Organizing Committee & Conference Secretariat Contacts',
          section: 'Conference Secretariat & Contact Information',
          category: 'Organizing Committee',
          url: '/contact',
          relevanceScore: 1.0
        }]
        : buildCitations(retrievedChunks);

    // 4. Construct System & User Prompt for LLM
    const systemPrompt = settings.systemPrompt || '';
    const isGreeting = isGreetingOrIdentity(userQuery);
    const ragAugmentedUserPrompt = isGreeting
      ? `User Greeting: "${userQuery}"\n\nPlease respond warmly and politely as ConferAI, the official AI Conference Assistant for ${confName} at ${venue}. Greet the user back and briefly list the key areas you can help with (conference tracks, submission deadlines, paper formatting, registration fees, and venue details). Keep your response natural, helpful, and welcoming.`
      : contextBlock
        ? `Verified ${confName} Knowledge Base Context:\n"""\n${contextBlock}\n"""\n\nUser Question: ${userQuery}\n\nPlease provide a helpful, factual response based strictly on the verified ${confName} context above.`
        : `User Question: ${userQuery}\n\nNote: No direct matching documents were found in the knowledge base. State honestly that this information could not be verified in official SITED records, and provide the conference secretariat contact (Official Email: ${contactEmail}, Phone: ${contactPhone}).`;

    const messages = [
      { role: 'system', content: systemPrompt },
      ...conversationHistory.slice(-4).map(h => ({
        role: h.role === 'assistant' ? 'assistant' : 'user',
        content: h.content
      })),
      { role: 'user', content: ragAugmentedUserPrompt }
    ];

    // 5. Query Active Providers with Automatic Fallback
    const activeProviders = providerManager.getActiveProviders();
    const fallbackLog = [];
    let successfulResult = null;

    for (const provider of activeProviders) {
      let attempts = 0;
      const maxRetries = provider.retryCount || 2;
      let lastErr = null;

      while (attempts <= maxRetries) {
        attempts++;
        try {
          const result = await providerManager.callProvider(provider, messages, {
            responseLength: settings.responseLength
          });
          providerManager.recordHealth(provider.id, true, result.latencyMs);
          successfulResult = {
            reply: result.text,
            sources: citations,
            provider: result.providerId,
            providerName: result.providerName,
            model: result.model,
            responseTimeMs: Date.now() - startTime,
            fallbackChain: fallbackLog
          };
          break; // break retry loop
        } catch (err) {
          lastErr = err;
          // Do not retry 401/403 authentication failures
          if (err.status === 401 || err.status === 403) {
            console.warn(`Provider ${provider.name} auth failure (${err.status}): ${err.message}. Skipping retries.`);
            providerManager.recordHealth(provider.id, false, 0, `Auth error: ${err.message}`);
            break;
          }
          // Delay briefly before next attempt on transient failure
          if (attempts <= maxRetries) {
            await new Promise(r => setTimeout(r, 400 * attempts));
          }
        }
      }

      if (successfulResult) {
        break; // Provider succeeded!
      }

      // Record failure for this provider and fall back to next
      fallbackLog.push({
        providerId: provider.id,
        providerName: provider.name,
        error: lastErr ? lastErr.message : 'Unknown failure',
        attempts
      });
      console.warn(`Provider ${provider.name} failed after ${attempts} attempts. Falling back to next provider.`);
      providerManager.recordHealth(provider.id, false, 0, lastErr ? lastErr.message : 'Timeout/Network error');
    }

    if (successfulResult) {
      return successfulResult;
    }

    // 6. Built-in Deterministic RAG Fallback
    // When no external API provider is configured or all external networks/providers fail
    console.log('Using verified built-in SITED RAG synthesis fallback.');
    const ragSynthesis = synthesizeFromRagContext(userQuery, retrievedChunks, settings);

    return {
      reply: ragSynthesis.text,
      sources: ragSynthesis.sources,
      provider: 'sited-rag-engine',
      providerName: 'SITED Verified RAG Engine',
      model: 'deterministic-knowledge-synthesis',
      responseTimeMs: Date.now() - startTime,
      fallbackChain: fallbackLog,
      isInternalFallback: true
    };
  }
}

const fallbackManager = new FallbackManager();
module.exports = fallbackManager;
