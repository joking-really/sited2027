const express = require('express');
const multer = require('multer');
const { requireStaff, staffRateLimit } = require('../lib/auth');
const { logActivity } = require('../lib/activityLogger');
const knowledgeBase = require('../lib/ai/knowledgeBase');
const providerManager = require('../lib/ai/providers');
const conversationStore = require('../lib/ai/conversationStore');
const vectorStore = require('../lib/ai/vectorStore');

const router = express.Router();
const adminOnly = requireStaff('admin');

function sanitizeErrorMessage(err, fallback = 'An unexpected server error occurred. Please try again later.') {
  if (err instanceof TypeError || err instanceof ReferenceError || err instanceof SyntaxError) {
    return fallback;
  }
  const msg = String(err?.message || '').trim();
  if (!msg) return fallback;
  // Strip Windows/Unix/UNC file paths, stack traces, JS internals, and low-level system error codes
  if (/[a-zA-Z]:[\\/]/.test(msg) ||
      /\\\\[a-zA-Z0-9_.-]+\\/.test(msg) ||
      /(?:^|[\s"'`(])\/(?:home|usr|var|tmp|etc|Users|app|opt|srv|root|node_modules)\b/i.test(msg) ||
      /\b(?:ENOENT|EACCES|EPERM|EISDIR|ENOTDIR|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|ECONNRESET|EHOSTUNREACH)\b/i.test(msg) ||
      /\b(?:SyntaxError|TypeError|ReferenceError|RangeError|EvalError|URIError)\b/.test(msg) ||
      /Cannot (?:read|set) propert(?:y|ies)\b/i.test(msg) ||
      /\bis not a function\b/i.test(msg) ||
      /\bis not defined\b/i.test(msg) ||
      /\bis not iterable\b/i.test(msg) ||
      msg.includes('\n    at ')) {
    return fallback;
  }
  return msg;
}

// Sliding-window rate limiting on all chatbot admin routes
router.use(staffRateLimit);

// Apply admin protection to all admin endpoints
router.use(adminOnly);

// Configure multer for knowledge base document uploads (up to 15MB)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 }
});

// GET /api/chatbot/admin/dashboard — Real aggregated analytics & status
router.get('/dashboard', (req, res) => {
  const settings = providerManager.getSettings();
  const kbStats = knowledgeBase.getStats();
  const chatStats = conversationStore.getAnalytics();
  const providers = providerManager.getProviders();
  const activeProviders = providerManager.getActiveProviders();

  res.json({
    status: {
      chatbotEnabled: settings.enabled !== false,
      activeProviderCount: activeProviders.length,
      primaryProvider: activeProviders[0] ? activeProviders[0].name : 'None configured (Using Built-in RAG)',
      knowledgeBaseReady: kbStats.totalDocs > 0 && kbStats.activeChunks > 0
    },
    analytics: chatStats,
    knowledgeBase: kbStats,
    providers
  });
});

// GET /api/chatbot/admin/settings — Full settings
router.get('/settings', (req, res) => {
  res.json(providerManager.getSettings());
});

// PUT /api/chatbot/admin/settings — Update settings
router.put('/settings', (req, res) => {
  try {
    const prev = providerManager.getSettings();
    const updated = providerManager.updateSettings(req.body || {});
    logActivity({
      actor: req.user,
      action: 'chatbot_settings_update',
      targetType: 'chatbot_settings',
      targetId: 'settings',
      details: 'Updated chatbot settings',
      prevValue: prev,
      newValue: updated
    });
    res.json(updated);
  } catch (err) {
    res.status(err.status || 400).json({ error: sanitizeErrorMessage(err, 'Invalid chatbot settings payload.') });
  }
});

// GET /api/chatbot/admin/providers — Provider list with masked keys
router.get('/providers', (req, res) => {
  res.json(providerManager.getProviders());
});

// PUT /api/chatbot/admin/providers/:id — Update provider configuration
router.put('/providers/:id', (req, res) => {
  try {
    const prev = (providerManager.getProviders() || []).find(p => p.id === req.params.id);
    const updated = providerManager.updateProvider(req.params.id, req.body || {});
    logActivity({
      actor: req.user,
      action: 'chatbot_provider_update',
      targetType: 'chatbot_provider',
      targetId: req.params.id,
      details: `Updated configuration for provider ${req.params.id}`,
      prevValue: prev,
      newValue: updated
    });
    res.json(updated);
  } catch (err) {
    res.status(err.status || 400).json({ error: sanitizeErrorMessage(err, 'Invalid provider configuration.') });
  }
});

// POST /api/chatbot/admin/providers/:id/test — Live connectivity test
router.post('/providers/:id/test', async (req, res) => {
  try {
    const result = await providerManager.testProvider(req.params.id);
    res.json({ ok: Boolean(result.success), ...result });
  } catch (err) {
    res.status(err.status || 400).json({ success: false, ok: false, error: sanitizeErrorMessage(err, 'Provider connectivity test failed.') });
  }
});

// GET /api/chatbot/admin/documents — List all knowledge documents
router.get('/documents', (req, res) => {
  res.json(knowledgeBase.getAllDocuments());
});

// POST /api/chatbot/admin/documents/upload — Upload document (PDF, DOCX, TXT, MD)
router.post('/documents/upload', upload.single('file'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'Please select a file to upload.' });
  }

  const allowedExts = ['.pdf', '.docx', '.txt', '.md', '.json', '.html'];
  const ext = (req.file.originalname.match(/\.[^.]+$/) || [''])[0].toLowerCase();
  if (!allowedExts.includes(ext)) {
    return res.status(400).json({
      error: `Unsupported file format. Supported formats: ${allowedExts.join(', ')}`
    });
  }

  try {
    const doc = await knowledgeBase.ingestFile(req.file, {
      title: req.body?.title,
      category: req.body?.category || 'Uploaded Documents',
      priority: req.body?.priority || 6,
      url: req.body?.url || ''
    });
    logActivity({
      actor: req.user,
      action: 'chatbot_document_upload',
      targetType: 'chatbot_document',
      targetId: doc?.id || '',
      details: `Uploaded knowledge base document: ${doc?.title || req.file.originalname}`
    });
    res.json({ success: true, document: doc });
  } catch (err) {
    console.error('[chatbotAdmin] document upload error:', err);
    res.status(500).json({ error: sanitizeErrorMessage(err, 'Failed to ingest and index the uploaded document.') });
  }
});

// POST /api/chatbot/admin/documents/url — Index website URL
router.post('/documents/url', async (req, res) => {
  const url = String(req.body?.url || '').trim();
  if (!url || !url.startsWith('http')) {
    return res.status(400).json({ error: 'Please provide a valid HTTP or HTTPS URL.' });
  }

  try {
    const doc = await knowledgeBase.ingestUrl(url, {
      title: req.body?.title,
      category: req.body?.category || 'Web Pages',
      priority: req.body?.priority || 6
    });
    logActivity({
      actor: req.user,
      action: 'chatbot_document_index_url',
      targetType: 'chatbot_document',
      targetId: doc?.id || '',
      details: `Indexed URL into knowledge base: ${url}`
    });
    res.json({ success: true, document: doc });
  } catch (err) {
    console.error('[chatbotAdmin] URL ingestion error:', err);
    res.status(500).json({ error: sanitizeErrorMessage(err, 'Failed to fetch and index the provided URL.') });
  }
});

// POST /api/chatbot/admin/documents/reindex-core — Reindex core official pages & tracks
router.post('/documents/reindex-core', (req, res) => {
  try {
    const result = knowledgeBase.reindexCorePages();
    logActivity({
      actor: req.user,
      action: 'chatbot_reindex_core',
      targetType: 'chatbot_knowledge_base',
      targetId: 'core',
      details: 'Reindexed core official pages and tracks'
    });
    res.json({ success: true, ...result });
  } catch (err) {
    console.error('[chatbotAdmin] core reindex error:', err);
    res.status(500).json({ error: sanitizeErrorMessage(err, 'Failed to reindex core conference pages.') });
  }
});

// POST /api/chatbot/admin/documents/:id/reindex — Reindex single document
router.post('/documents/:id/reindex', async (req, res) => {
  try {
    const doc = await knowledgeBase.reindexDocument(req.params.id);
    logActivity({
      actor: req.user,
      action: 'chatbot_document_reindex',
      targetType: 'chatbot_document',
      targetId: req.params.id,
      details: `Reindexed document: ${req.params.id}`
    });
    res.json({ success: true, document: doc });
  } catch (err) {
    console.error('[chatbotAdmin] document reindex error:', err);
    res.status(500).json({ error: sanitizeErrorMessage(err, 'Failed to reindex the selected document.') });
  }
});

// POST /api/chatbot/admin/documents/reindex-all — Reindex all documents
router.post('/documents/reindex-all', async (req, res) => {
  try {
    const results = await knowledgeBase.reindexAll();
    logActivity({
      actor: req.user,
      action: 'chatbot_reindex_all',
      targetType: 'chatbot_knowledge_base',
      targetId: 'all',
      details: 'Reindexed all documents in knowledge base'
    });
    res.json({ success: true, results });
  } catch (err) {
    console.error('[chatbotAdmin] full reindex error:', err);
    res.status(500).json({ error: sanitizeErrorMessage(err, 'Failed to reindex knowledge base documents.') });
  }
});

// GET /api/chatbot/admin/documents/:id/chunks — Preview chunks
router.get('/documents/:id/chunks', (req, res) => {
  try {
    const data = knowledgeBase.getDocumentChunks(req.params.id);
    res.json(data);
  } catch (err) {
    res.status(404).json({ error: sanitizeErrorMessage(err, 'Document not found.') });
  }
});

// PATCH /api/chatbot/admin/documents/:id — Update metadata or enabled toggle
router.patch('/documents/:id', (req, res) => {
  try {
    const doc = knowledgeBase.updateDocument(req.params.id, req.body || {});
    logActivity({
      actor: req.user,
      action: 'chatbot_document_update',
      targetType: 'chatbot_document',
      targetId: req.params.id,
      details: `Updated document metadata for: ${req.params.id}`
    });
    res.json({ success: true, document: doc });
  } catch (err) {
    res.status(400).json({ error: sanitizeErrorMessage(err, 'Failed to update document.') });
  }
});

// DELETE /api/chatbot/admin/documents/:id — Delete document
router.delete('/documents/:id', (req, res) => {
  try {
    const result = knowledgeBase.deleteDocument(req.params.id);
    logActivity({
      actor: req.user,
      action: 'chatbot_document_delete',
      targetType: 'chatbot_document',
      targetId: req.params.id,
      details: `Deleted knowledge base document ${req.params.id}`
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: sanitizeErrorMessage(err, 'Failed to delete document.') });
  }
});

// GET /api/chatbot/admin/conversations — Conversation monitoring
router.get('/conversations', (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 50, 100);
  const offset = Number(req.query.offset) || 0;
  res.json(conversationStore.getConversations(limit, offset));
});

// DELETE /api/chatbot/admin/conversations — Clear conversation logs
router.delete('/conversations', (req, res) => {
  try {
    const result = conversationStore.clearLogs();
    logActivity({
      actor: req.user,
      action: 'chatbot_conversations_clear',
      targetType: 'chatbot_conversations',
      targetId: 'all',
      details: 'Cleared all chatbot conversation logs'
    });
    res.json(result);
  } catch (err) {
    console.error('[chatbotAdmin] clear conversations error:', err);
    res.status(500).json({ error: sanitizeErrorMessage(err, 'Failed to clear conversation logs.') });
  }
});

module.exports = router;

