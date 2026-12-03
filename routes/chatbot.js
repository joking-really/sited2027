const express = require('express');
const providerManager = require('../lib/ai/providers');
const fallbackManager = require('../lib/ai/fallbackManager');
const conversationStore = require('../lib/ai/conversationStore');

const router = express.Router();

// Simple in-memory rate limiter per IP
const rateLimits = new Map();
const RATE_LIMIT_WINDOW_MS = 60 * 1000;

function checkRateLimit(ip, limit = 25) {
  const now = Date.now();
  const record = rateLimits.get(ip) || { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
  if (now > record.resetAt) {
    record.count = 1;
    record.resetAt = now + RATE_LIMIT_WINDOW_MS;
    rateLimits.set(ip, record);
    return true;
  }
  record.count += 1;
  rateLimits.set(ip, record);
  return record.count <= limit;
}

// Clean up old rate limit records periodically
setInterval(() => {
  const now = Date.now();
  for (const [ip, rec] of rateLimits.entries()) {
    if (now > rec.resetAt) rateLimits.delete(ip);
  }
}, 5 * 60 * 1000).unref();

// GET /api/chatbot/config — Public configuration
router.get('/config', (req, res) => {
  const settings = providerManager.getSettings();
  res.json({
    enabled: settings.enabled !== false,
    welcomeMessage: settings.welcomeMessage,
    suggestedQuestions: settings.suggestedQuestions || [],
    showCitations: settings.showCitations !== false
  });
});

// POST /api/chatbot/message — Chat endpoint
router.post('/message', async (req, res) => {
  const clientIp = req.ip || req.socket?.remoteAddress || '127.0.0.1';
  const settings = providerManager.getSettings();

  if (settings.enabled === false) {
    return res.json({
      reply: "The SITED 2027 AI assistant is temporarily offline for maintenance. Please refer directly to the conference menu or contact the secretariat.",
      sources: [],
      provider: 'system',
      providerName: 'System',
      responseTimeMs: 0
    });
  }

  const limit = settings.rateLimitPerMinute || 25;
  if (!checkRateLimit(clientIp, limit)) {
    return res.status(429).json({
      error: `Too many requests. Please wait a moment before sending another message (limit: ${limit}/min).`
    });
  }

  const userQuery = String(req.body?.message || '').trim();
  const conversationId = req.body?.conversationId || `conv_${Date.now()}`;
  const history = Array.isArray(req.body?.history) ? req.body.history : [];

  if (!userQuery) {
    return res.status(400).json({ error: 'Please provide a message.' });
  }

  if (userQuery.length > 1500) {
    return res.status(400).json({ error: 'Message exceeds maximum length (1500 characters).' });
  }

  try {
    const result = await fallbackManager.answerQuery(userQuery, history);

    // Filter sources if citations are disabled in settings
    const sources = settings.showCitations !== false ? (result.sources || []) : [];

    // Log the conversation
    conversationStore.logMessage({
      conversationId,
      userQuery,
      botResponse: result.reply,
      sources,
      provider: result.provider,
      providerName: result.providerName,
      model: result.model,
      responseTimeMs: result.responseTimeMs,
      fallbackChain: result.fallbackChain,
      clientIp
    });

    res.json({
      reply: result.reply,
      sources,
      provider: result.provider,
      providerName: result.providerName,
      model: result.model,
      responseTimeMs: result.responseTimeMs,
      conversationId
    });
  } catch (err) {
    console.error('Chatbot error:', err);
    conversationStore.logMessage({
      conversationId,
      userQuery,
      botResponse: '',
      provider: 'error',
      responseTimeMs: 0,
      clientIp,
      error: err.message
    });

    res.status(500).json({
      error: 'The conference assistant encountered an unexpected error. Please try again shortly.'
    });
  }
});

module.exports = router;

