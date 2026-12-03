const fs = require('fs');
const path = require('path');

/**
 * Windows-resilient synchronous JSON file writer.
 * Tries atomic write via temp file + rename, and falls back to direct write
 * if Windows file-locking (EPERM / EEXIST) occurs during rapid concurrent access.
 */
function safeWriteJsonSync(targetFile, data) {
  const dir = path.dirname(targetFile);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const content = JSON.stringify(data, null, 2);
  const tmp = `${targetFile}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    fs.writeFileSync(tmp, content, 'utf8');
    try {
      fs.renameSync(tmp, targetFile);
      return;
    } catch (renameErr) {
      // Windows EPERM fallback: write directly
      fs.writeFileSync(targetFile, content, 'utf8');
      try { fs.unlinkSync(tmp); } catch (_) {}
    }
  } catch (err) {
    fs.writeFileSync(targetFile, content, 'utf8');
  }
}

module.exports = { safeWriteJsonSync };

