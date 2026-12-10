const fs = require('fs');
const path = require('path');
const { safeWriteJsonSync } = require('./fsSafe');

const DATA_DIR = path.resolve(__dirname, '..', process.env.DATA_DIR || 'data');
const FILE = path.join(DATA_DIR, 'submissions.json');
fs.mkdirSync(DATA_DIR, { recursive: true });

// shortcut: one JSON file with synchronous writes; fine for a single server process, move to a database for real traffic.
function all() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    // A corrupt file must stop the request: returning [] here would let the next save wipe every submission.
    throw err;
  }
}

function saveAll(list) {
  safeWriteJsonSync(FILE, list);
}

function get(id) {
  if (!id) return null;
  const upper = id.toUpperCase();
  const alt = upper.startsWith('SITED') ? upper.replace(/^SITED/, 'CITED') : upper.replace(/^CITED/, 'SITED');
  return all().find(s => s.id === upper || s.id === alt) || null;
}

function update(id, change) {
  const list = all();
  const item = list.find(s => s.id === id);
  if (!item) return null;
  change(item);
  item.updatedAt = new Date().toISOString();
  saveAll(list);
  return item;
}

function nextId(list) {
  const last = list.reduce((max, s) => Math.max(max, Number(s.id.split('-')[1]) || 0), 0);
  return `SITED27-${String(last + 1).padStart(4, '0')}`;
}

module.exports = { all, read: all, saveAll, get, update, nextId, DATA_DIR };
