// Atomic JSON persistence & in-memory read cache helper.
// Changes: Added mtime-validated readJsonCachedSync, invalidateJsonCache, and rolling backups under data/backups/.
const fs = require('fs');
const path = require('path');

const jsonCache = new Map();
const backupTimestamps = new Map();
const BACKUP_INTERVAL_MS = 5 * 60 * 1000;
const sleepBuf = new Int32Array(new SharedArrayBuffer(4));

function briefPause(ms) {
  try {
    Atomics.wait(sleepBuf, 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) { /* fallback wait */ }
  }
}

function maybeBackupFile(targetFile) {
  if (process.env.NODE_ENV === 'test' || process.env.DISABLE_JSON_BACKUPS === '1') return;
  try {
    if (!fs.existsSync(targetFile)) return;
    const last = backupTimestamps.get(targetFile) || 0;
    const now = Date.now();
    if (now - last < BACKUP_INTERVAL_MS) return;

    const dir = path.dirname(targetFile);
    const backupDir = path.join(dir, 'backups');
    if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });

    const base = path.basename(targetFile, '.json');
    const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(backupDir, `${base}.${stamp}.json`);
    fs.copyFileSync(targetFile, backupPath);
    backupTimestamps.set(targetFile, now);

    // Keep last 5 rolling backups per file
    const existing = fs.readdirSync(backupDir)
      .filter(f => f.startsWith(`${base}.`) && f.endsWith('.json'))
      .sort();
    while (existing.length > 5) {
      const oldest = existing.shift();
      try { fs.unlinkSync(path.join(backupDir, oldest)); } catch { /* ignore */ }
    }
  } catch {
    // Backup failure must not block primary write
  }
}

/**
 * Mtime + size cached synchronous JSON reader.
 * Returns a deep clone so callers cannot corrupt the shared cache via in-place mutations.
 */
function readJsonCachedSync(targetFile, fallback) {
  try {
    const stat = fs.statSync(targetFile);
    const cached = jsonCache.get(targetFile);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return structuredClone(cached.data);
    }
    const raw = fs.readFileSync(targetFile, 'utf8');
    const parsed = JSON.parse(raw);
    jsonCache.set(targetFile, { mtimeMs: stat.mtimeMs, size: stat.size, data: parsed });
    return structuredClone(parsed);
  } catch (err) {
    if (err.code === 'ENOENT') {
      return typeof fallback === 'function' ? fallback() : structuredClone(fallback);
    }
    throw err;
  }
}

function invalidateJsonCache(targetFile) {
  if (targetFile) jsonCache.delete(targetFile);
  else jsonCache.clear();
}

/**
 * Windows-resilient atomic JSON file writer with brief retry on EPERM/EBUSY
 * and rolling backup creation before overwriting existing data files.
 */
function safeWriteJsonSync(targetFile, data) {
  const dir = path.dirname(targetFile);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  maybeBackupFile(targetFile);

  const content = JSON.stringify(data, null, 2);
  const tmp = `${targetFile}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;

  try {
    fs.writeFileSync(tmp, content, 'utf8');
    let renamed = false;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        fs.renameSync(tmp, targetFile);
        renamed = true;
        break;
      } catch (renameErr) {
        if ((renameErr.code === 'EPERM' || renameErr.code === 'EBUSY' || renameErr.code === 'EACCES') && attempt < 4) {
          briefPause(8 * (attempt + 1));
          continue;
        }
        // Fallback direct write if rename remains blocked on Windows
        fs.writeFileSync(targetFile, content, 'utf8');
        try { fs.unlinkSync(tmp); } catch (_) {}
        renamed = true;
        break;
      }
    }
    if (!renamed) {
      fs.writeFileSync(targetFile, content, 'utf8');
      try { fs.unlinkSync(tmp); } catch (_) {}
    }
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    fs.writeFileSync(targetFile, content, 'utf8');
  }

  try {
    const stat = fs.statSync(targetFile);
    jsonCache.set(targetFile, { mtimeMs: stat.mtimeMs, size: stat.size, data: structuredClone(data) });
  } catch {
    jsonCache.delete(targetFile);
  }
}

module.exports = { safeWriteJsonSync, readJsonCachedSync, invalidateJsonCache };
