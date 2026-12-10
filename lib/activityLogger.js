const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { safeWriteJsonSync } = require('./fsSafe');

const DATA_DIR = path.resolve(__dirname, '..', process.env.DATA_DIR || 'data');
const FILE = path.join(DATA_DIR, 'activity_logs.json');

function all() {
  try {
    if (!fs.existsSync(FILE)) return [];
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    console.error('Error reading activity_logs.json:', err.message);
    return [];
  }
}

function saveAll(list) {
  safeWriteJsonSync(FILE, list);
}

function logActivity({ actor, action, targetType, targetId, details, prevValue, newValue }) {
  const list = all();
  const now = new Date().toISOString();
  const entry = {
    id: `log_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    actor: {
      username: actor?.username || 'system',
      name: actor?.name || actor?.username || 'System',
      role: actor?.role || 'system'
    },
    action: String(action || 'action'),
    targetType: String(targetType || 'general'),
    targetId: String(targetId || ''),
    details: String(details || ''),
    prevValue: prevValue !== undefined ? prevValue : null,
    newValue: newValue !== undefined ? newValue : null,
    createdAt: now,
    timestamp: now
  };

  list.unshift(entry);
  // Cap at 2000 entries to maintain performance
  if (list.length > 2000) list.length = 2000;
  saveAll(list);
  return entry;
}

function getLogs({ limit = 100, targetId, targetType, actorUsername, action } = {}) {
  let list = all();
  if (targetId) list = list.filter(l => l.targetId === targetId);
  if (targetType) list = list.filter(l => l.targetType === targetType);
  if (actorUsername) list = list.filter(l => l.actor.username === actorUsername);
  if (action) list = list.filter(l => l.action === action);
  return list.slice(0, limit).map(l => ({
    ...l,
    timestamp: l.timestamp || l.createdAt || l.date || l.time || new Date().toISOString()
  }));
}

module.exports = {
  all,
  logActivity,
  getLogs
};
