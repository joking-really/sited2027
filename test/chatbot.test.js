// End-to-end tests for SITED AI Chatbot, RAG Knowledge Base & Admin Controller
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sited-cb-test-'));
Object.assign(process.env, {
  DATA_DIR: path.join(tmp, 'data'),
  UPLOAD_DIR: path.join(tmp, 'uploads'),
  ADMIN_USER: 'admin',
  ADMIN_PASSWORD: 'test-admin-password',
  REVIEWERS: 'reviewer1:r1-pass',
  SESSION_SECRET: 'test-session-secret-sited',
  NODE_ENV: 'test'
});

const app = require('../server');
const vectorStore = require('../lib/ai/vectorStore');
const knowledgeBase = require('../lib/ai/knowledgeBase');
const providerManager = require('../lib/ai/providers');
const fallbackManager = require('../lib/ai/fallbackManager');
const textExtractor = require('../lib/ai/textExtractor');

const { setupTestServer } = require('./testEnv');
const testEnv = setupTestServer(app);

let base;
let adminCookie = '';

before(async () => {
  const env = await testEnv.start();
  base = env.base;
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'test-admin-password' })
  });
  const cookieHeader = res.headers.get('set-cookie');
  if (cookieHeader) adminCookie = cookieHeader.split(';')[0];
});

after(() => {
  testEnv.close();
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {}
});

describe('1. RAG Knowledge Base & Vector Storage', () => {
  test('default conference documents are seeded and indexed', () => {
    const stats = knowledgeBase.getStats();
    assert.ok(stats.totalDocs >= 15, `Expected >= 15 default docs, got ${stats.totalDocs}`);
    assert.ok(stats.totalChunks >= 15, `Expected >= 15 chunks, got ${stats.totalChunks}`);
  });

  test('hybrid search retrieves relevant tracks and track chairs', () => {
    const results = vectorStore.search('Who is the chair for Track 1 Artificial Intelligence?');
    assert.ok(results.length > 0, 'Should find at least 1 chunk');
    const top = results[0];
    assert.match(top.text, /Zaigham Mushtaq|Artificial Intelligence/i);
    assert.ok(top.score > 0, 'Relevance score should be positive');
  });

  test('hybrid search retrieves abstract formatting and word limit rules', () => {
    const results = vectorStore.search('What is the word limit for abstract submission?');
    assert.ok(results.length > 0);
    const combined = results.map(r => r.text).join(' ');
    assert.match(combined, /200\s*(?:to|[–-])\s*300 words/i);
  });

  test('hybrid search retrieves registration fee schedule', () => {
    const results = vectorStore.search('How much is the registration fee for local authors?');
    assert.ok(results.length > 0);
    const combined = results.map(r => r.text).join(' ');
    assert.match(combined, /PKR 5,000/);
    assert.match(combined, /PKR 2,000/);
  });

  test('textExtractor chunks text with overlap and section awareness', () => {
    const sample = `
# Section One
First paragraph of the section with some detailed conference information.

# Section Two
Second paragraph with author formatting rules.
    `;
    const chunks = textExtractor.chunkText(sample, { chunkSize: 100, chunkOverlap: 20 });
    assert.ok(chunks.length >= 2);
    assert.ok(chunks.some(c => c.section.includes('Section One')));
  });
});

describe('2. Public Chatbot API & Guardrails', () => {
  test('GET /api/chatbot/config returns public configuration', async () => {
    const res = await fetch(`${base}/api/chatbot/config`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.enabled, true);
    assert.ok(data.welcomeMessage.length > 0);
    assert.ok(Array.isArray(data.suggestedQuestions));
    assert.ok(data.suggestedQuestions.length >= 3);
  });

  test('POST /api/chatbot/message answers conference track inquiries with citations', async () => {
    const res = await fetch(`${base}/api/chatbot/message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'What are the conference tracks available at SITED 2027?' })
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(data.reply.length > 0);
    assert.match(data.reply, /Track|Artificial Intelligence|Engineering|Technology/i);
    assert.ok(Array.isArray(data.sources));
    assert.ok(data.sources.length > 0);
    assert.ok(data.sources[0].title);
  });

  test('POST /api/chatbot/message answers submission deadline inquiry accurately', async () => {
    const res = await fetch(`${base}/api/chatbot/message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'When is the deadline for abstract submission?' })
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.match(data.reply, /December 31, 2026|31 December 2026/);
  });

  test('POST /api/chatbot/message redirects paper tracking inquiries to /tracker safely', async () => {
    const res = await fetch(`${base}/api/chatbot/message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Can you tell me the status of paper SITED27-0042 and reviewer comments?' })
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    // Must NOT reveal any private database info; must guide to /tracker
    assert.match(data.reply, /\/tracker/);
    assert.match(data.reply, /confidentiality|privacy|secure/i);
    assert.equal(data.provider, 'sited-security-guardrail');
  });

  test('POST /api/chatbot/message rejects empty message', async () => {
    const res = await fetch(`${base}/api/chatbot/message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: '   ' })
    });
    assert.equal(res.status, 400);
  });
});

describe('3. AI Provider Management & Automatic Fallback', () => {
  test('providers are loaded with priorities and OpenRouter (Grok) is primary', () => {
    const list = providerManager.getProviders();
    assert.ok(list.length >= 4);
    assert.equal(list[0].id, 'openrouter');
    assert.equal(list[0].priority, 1);
    assert.match(list[0].model, /grok|liquid|free/);
  });

  test('automatic fallback cascades gracefully when cloud providers fail or lack keys', async () => {
    // When external providers are simulated or lack active keys, FallbackManager automatically
    // engages the built-in verified SITED RAG engine rather than throwing a 500 error
    const result = await fallbackManager.answerQuery('What are the Turnitin similarity requirements?');
    assert.ok(result.reply.length > 0);
    assert.match(result.reply, /18%|Turnitin/);
    assert.ok(result.sources.length > 0);
  });

  test('API keys are masked when inspected via getProviders()', () => {
    // Temporarily set a dummy key on Groq
    providerManager.updateProvider('groq', { apiKey: 'gsk_1234567890abcdef' });
    const maskedList = providerManager.getProviders(true);
    const groq = maskedList.find(p => p.id === 'groq');
    assert.ok(groq.hasKey);
    assert.match(groq.apiKey, /••••/);
    assert.ok(!groq.apiKey.includes('1234567890')); // Must never expose full key to client
  });
});

describe('4. Admin Panel AI Chatbot Control Center APIs', () => {
  test('unauthorized users cannot access admin chatbot endpoints (HTTP 401)', async () => {
    const res = await fetch(`${base}/api/chatbot/admin/dashboard`);
    assert.equal(res.status, 401);
  });

  test('GET /api/chatbot/admin/dashboard returns live real data for admin', async () => {
    const res = await fetch(`${base}/api/chatbot/admin/dashboard`, {
      headers: { cookie: adminCookie }
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(data.status);
    assert.ok(data.analytics);
    assert.ok(data.knowledgeBase);
    assert.ok(data.knowledgeBase.totalDocs >= 10);
    assert.ok(Array.isArray(data.providers));
  });

  test('PUT /api/chatbot/admin/settings updates settings successfully', async () => {
    const res = await fetch(`${base}/api/chatbot/admin/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({
        welcomeMessage: 'Updated SITED 2027 Welcome!',
        topK: 5
      })
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.welcomeMessage, 'Updated SITED 2027 Welcome!');
    assert.equal(data.topK, 5);
  });

  test('admin can upload a new knowledge base document and retrieve it', async () => {
    const formData = new FormData();
    formData.append('title', 'Workshop on Sustainable Microgrids');
    formData.append('category', 'Conference Workshops');
    formData.append('file', new Blob(['A special pre-conference workshop on Sustainable Microgrids will be held at PTUT on 17 March 2027. Led by international experts.']), 'microgrids.txt');

    const res = await fetch(`${base}/api/chatbot/admin/documents/upload`, {
      method: 'POST',
      headers: { cookie: adminCookie },
      body: formData
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.success, true);
    assert.equal(json.document.title, 'Workshop on Sustainable Microgrids');
    assert.ok(json.document.chunkCount >= 1);

    // Verify search now retrieves the newly uploaded knowledge!
    const searchRes = vectorStore.search('When is the workshop on Sustainable Microgrids?');
    assert.ok(searchRes.length > 0);
    assert.match(searchRes[0].text, /17 March 2027/);
  });

  test('admin can preview chunks for a document', async () => {
    const docs = knowledgeBase.getAllDocuments();
    const doc = docs[0];
    const res = await fetch(`${base}/api/chatbot/admin/documents/${encodeURIComponent(doc.id)}/chunks`, {
      headers: { cookie: adminCookie }
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(Array.isArray(data.chunks));
    assert.ok(data.chunks.length > 0);
    assert.ok(data.chunks[0].section);
  });

  test('admin can toggle document enabled state', async () => {
    const docs = knowledgeBase.getAllDocuments();
    const doc = docs.find(d => d.title === 'Workshop on Sustainable Microgrids');
    assert.ok(doc);

    // Disable the document
    const res = await fetch(`${base}/api/chatbot/admin/documents/${encodeURIComponent(doc.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({ enabled: false })
    });
    assert.equal(res.status, 200);

    // Disabled documents should no longer appear in search
    const results = vectorStore.search('workshop on Sustainable Microgrids');
    const hasDoc = results.some(r => r.docId === doc.id);
    assert.equal(hasDoc, false, 'Disabled document should not be retrieved in search');

    // Re-enable
    await fetch(`${base}/api/chatbot/admin/documents/${encodeURIComponent(doc.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({ enabled: true })
    });
  });

  test('admin can view conversation audit logs and clear them', async () => {
    const res = await fetch(`${base}/api/chatbot/admin/conversations`, {
      headers: { cookie: adminCookie }
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(Array.isArray(data.conversations));
    assert.ok(data.conversations.length > 0);

    // Clear logs
    const delRes = await fetch(`${base}/api/chatbot/admin/conversations`, {
      method: 'DELETE',
      headers: { cookie: adminCookie }
    });
    assert.equal(delRes.status, 200);

    const checkRes = await fetch(`${base}/api/chatbot/admin/conversations`, {
      headers: { cookie: adminCookie }
    });
    const checkData = await checkRes.json();
    assert.equal(checkData.conversations.length, 0);
  });
});
