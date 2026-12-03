const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('../store');

const CONVERSATIONS_FILE = path.join(store.DATA_DIR, 'chatbot_conversations.json');
const MAX_LOGGED_CONVERSATIONS = 1000;

class ConversationStore {
  constructor() {
    this.logs = [];
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(CONVERSATIONS_FILE)) {
        const raw = JSON.parse(fs.readFileSync(CONVERSATIONS_FILE, 'utf8'));
        this.logs = Array.isArray(raw.logs) ? raw.logs : [];
      }
    } catch (err) {
      console.warn('Conversation store load warning:', err.message);
      this.logs = [];
    }
  }

  save() {
    try {
      const tmp = `${CONVERSATIONS_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({
        logs: this.logs.slice(-MAX_LOGGED_CONVERSATIONS),
        updatedAt: new Date().toISOString()
      }, null, 2));
      fs.renameSync(tmp, CONVERSATIONS_FILE);
    } catch (err) {
      console.error('Conversation store save error:', err.message);
    }
  }

  // Anonymize IP
  hashIp(ip) {
    if (!ip) return 'anonymous';
    return crypto.createHash('sha256').update(ip).digest('hex').slice(0, 10);
  }

  // Redact sensitive patterns if user mistakenly pasted secrets
  sanitize(text) {
    if (!text) return '';
    return String(text)
      .replace(/([a-zA-Z0-9_\-\.]+)@([a-zA-Z0-9_\-\.]+)\.([a-zA-Z]{2,5})/g, '[REDACTED_EMAIL]')
      .replace(/(\+?\d{1,3}[- ]?)?\d{10,12}/g, '[REDACTED_PHONE]')
      .replace(/password\s*[:=]\s*\S+/gi, 'password:[REDACTED]');
  }

  logMessage({
    conversationId,
    userQuery,
    botResponse,
    sources = [],
    provider = 'unknown',
    providerName = 'Unknown',
    model = 'unknown',
    responseTimeMs = 0,
    fallbackChain = [],
    clientIp = '',
    error = null
  }) {
    const entry = {
      id: `msg_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      conversationId: conversationId || `conv_${Date.now()}`,
      timestamp: new Date().toISOString(),
      userQuery: this.sanitize(userQuery),
      botResponse: botResponse ? botResponse.slice(0, 2000) : '',
      sources: sources.map(s => ({ title: s.title, section: s.section, url: s.url })),
      provider,
      providerName,
      model,
      responseTimeMs: Math.round(responseTimeMs),
      fallbackOccurred: Array.isArray(fallbackChain) && fallbackChain.length > 0,
      fallbackChain: fallbackChain || [],
      clientIpHash: this.hashIp(clientIp),
      error: error ? String(error).slice(0, 500) : null
    };

    this.logs.push(entry);
    this.save();
    return entry;
  }

  getConversations(limit = 50, offset = 0) {
    const sorted = [...this.logs].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    return {
      total: sorted.length,
      conversations: sorted.slice(offset, offset + limit)
    };
  }

  clearLogs() {
    this.logs = [];
    this.save();
    return { cleared: true };
  }

  // Analytics summary for Admin Dashboard
  getAnalytics() {
    const now = new Date();
    const todayStr = now.toISOString().slice(0, 10);
    const thisMonthStr = now.toISOString().slice(0, 7);

    const uniqueConversations = new Set(this.logs.map(l => l.conversationId)).size;
    const totalMessages = this.logs.length;

    let dailyCount = 0;
    let monthlyCount = 0;
    let totalTime = 0;
    let fallbackCount = 0;
    const providerCounts = {};
    const errorLogs = [];

    for (const log of this.logs) {
      if (log.timestamp.startsWith(todayStr)) dailyCount++;
      if (log.timestamp.startsWith(thisMonthStr)) monthlyCount++;
      totalTime += log.responseTimeMs || 0;
      if (log.fallbackOccurred) fallbackCount++;

      providerCounts[log.provider] = (providerCounts[log.provider] || 0) + 1;
      if (log.error) {
        errorLogs.push({
          id: log.id,
          timestamp: log.timestamp,
          error: log.error,
          provider: log.provider,
          query: log.userQuery.slice(0, 60)
        });
      }
    }

    const avgResponseTime = totalMessages > 0 ? Math.round(totalTime / totalMessages) : 0;

    return {
      totalConversations: uniqueConversations,
      totalMessages,
      todayMessages: dailyCount,
      thisMonthMessages: monthlyCount,
      avgResponseTimeMs: avgResponseTime,
      fallbackUsageCount: fallbackCount,
      providerDistribution: providerCounts,
      recentErrors: errorLogs.slice(-10)
    };
  }
}

const conversationStore = new ConversationStore();
module.exports = conversationStore;

