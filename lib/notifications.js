const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { safeWriteJsonSync } = require('./fsSafe');

const DATA_DIR = path.resolve(__dirname, '..', process.env.DATA_DIR || 'data');
const FILE = path.join(DATA_DIR, 'notifications.json');

function all() {
  try {
    if (!fs.existsSync(FILE)) return [];
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    console.error('Error reading notifications.json:', err.message);
    return [];
  }
}

function saveAll(list) {
  safeWriteJsonSync(FILE, list);
}

function createNotification({ recipient, title, message, link = '', type = 'info' }) {
  if (!recipient || !title) return null;
  const list = all();
  const notif = {
    id: `notif_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    recipient: String(recipient).trim().toLowerCase(),
    title: String(title).trim(),
    message: String(message || '').trim(),
    link: String(link || '').trim(),
    type,
    read: false,
    createdAt: new Date().toISOString()
  };
  list.unshift(notif);
  if (list.length > 2000) list.length = 2000;
  saveAll(list);
  return notif;
}

function getNotificationsForUser(user) {
  if (!user) return [];
  const username = String(user.username || '').toLowerCase();
  const role = String(user.role || '').toLowerCase();
  const email = String(user.email || '').toLowerCase();
  const list = all();

  return list.filter(n => {
    const r = n.recipient.toLowerCase();
    return r === username || r === role || (email && r === email) || r === 'all';
  });
}

function markAsRead(id, user) {
  const list = all();
  const notif = list.find(n => n.id === id);
  if (!notif) return false;
  notif.read = true;
  saveAll(list);
  return true;
}

function markAllAsRead(user) {
  if (!user) return 0;
  const username = String(user.username || '').toLowerCase();
  const role = String(user.role || '').toLowerCase();
  const email = String(user.email || '').toLowerCase();
  const list = all();
  let count = 0;

  for (const n of list) {
    const r = n.recipient.toLowerCase();
    if (r === username || r === role || (email && r === email) || r === 'all') {
      if (!n.read) {
        n.read = true;
        count++;
      }
    }
  }
  if (count > 0) saveAll(list);
  return count;
}

module.exports = {
  all,
  createNotification,
  getNotificationsForUser,
  markAsRead,
  markAllAsRead
};
