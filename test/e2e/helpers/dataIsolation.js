const fs = require('fs');
const os = require('os');
const path = require('path');

function setupIsolatedDataEnv(options = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sited2027-e2e-'));
  const dataDir = path.join(tmpDir, 'data');
  const uploadDir = path.join(tmpDir, 'uploads');

  fs.mkdirSync(uploadDir, { recursive: true });

  // Locate the original data directory in sited2027-portal
  const candidatePaths = [
    path.resolve(__dirname, '../../../data'),
    path.resolve(process.cwd(), 'sited2027-portal', 'data'),
    path.resolve(process.cwd(), 'data')
  ];

  let srcData = candidatePaths.find(p => fs.existsSync(p));
  if (srcData) {
    fs.cpSync(srcData, dataDir, { recursive: true });
  } else {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  process.env.DATA_DIR = dataDir;
  process.env.UPLOAD_DIR = uploadDir;
  process.env.SESSION_SECRET = options.sessionSecret || 'e2e-testing-secret-2027';
  if (!process.env.ADMIN_PASSWORD) {
    process.env.ADMIN_PASSWORD = 'cited-admin-2027';
  }

  const exitHandler = () => {
    try {
      if (fs.existsSync(tmpDir)) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    } catch (err) {
      // Tolerate transient errors on exit
    }
  };

  process.on('exit', exitHandler);

  return {
    tmpDir,
    dataDir,
    uploadDir,
    cleanup: () => {
      try {
        process.removeListener('exit', exitHandler);
        if (fs.existsSync(tmpDir)) {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        }
      } catch (err) {
        // Silently tolerate Windows transient file locks
      }
    }
  };
}

module.exports = { setupIsolatedDataEnv };
