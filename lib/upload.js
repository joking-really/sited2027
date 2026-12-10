const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { httpError } = require('./validate');

const UPLOAD_DIR = path.resolve(__dirname, '..', process.env.UPLOAD_DIR || 'uploads');
const MAX_MB = Number(process.env.MAX_UPLOAD_MB) || 10;
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// Opening bytes of each allowed format. A renamed .exe passes the extension check but fails this one.
const SIGNATURES = { '.pdf': '25504446', '.docx': '504b0304', '.png': '89504e47', '.jpg': 'ffd8ff', '.jpeg': 'ffd8ff' };

// fields: { fieldName: { label, types: ['.pdf', ...] } }, at most one file per field.
function accept(fields) {
  const parse = multer({
    storage: multer.diskStorage({
      destination: UPLOAD_DIR,
      filename: (req, file, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${path.extname(file.originalname).toLowerCase()}`)
    }),
    limits: { fileSize: MAX_MB * 1024 * 1024, files: Object.keys(fields).length, fields: 40, fieldSize: 20 * 1024 },
    fileFilter(req, file, cb) {
      const rule = fields[file.fieldname];
      if (!rule) return cb(httpError(400, `Unexpected file field "${file.fieldname}".`));
      const ext = path.extname(file.originalname).toLowerCase();
      if (!rule.types.includes(ext)) return cb(httpError(400, `${rule.label} must be a ${rule.types.join(' or ')} file.`));
      cb(null, true);
    }
  }).fields(Object.keys(fields).map(name => ({ name, maxCount: 1 })));

  return (req, res, next) => parse(req, res, err => {
    if (err) {
      discard(req);
      if (err.code === 'LIMIT_FILE_SIZE') return next(httpError(400, `Each file must be ${MAX_MB} MB or smaller.`));
      if (err instanceof multer.MulterError) return next(httpError(400, `Upload problem: ${err.message}.`));
      return next(err);
    }
    for (const file of uploaded(req)) {
      if (!hasSignature(file)) {
        discard(req);
        return next(httpError(400, `"${displayName(file)}" doesn't look like a real ${path.extname(file.originalname)} file. Please export it again and retry.`));
      }
    }
    next();
  });
}

function hasSignature(file) {
  const head = Buffer.alloc(4);
  const fd = fs.openSync(file.path, 'r');
  try {
    fs.readSync(fd, head, 0, 4, 0);
  } finally {
    fs.closeSync(fd);
  }
  return head.toString('hex').startsWith(SIGNATURES[path.extname(file.originalname).toLowerCase()]);
}

function uploaded(req) {
  return Object.values(req.files || {}).flat();
}

// Removes this request's files; called on any failure so rejected uploads don't pile up on disk.
function discard(req) {
  for (const file of uploaded(req)) fs.rm(file.path, { force: true }, () => {});
  req.files = {};
}

// Browsers send UTF-8 names but multer decodes them as latin1.
function displayName(file) {
  return Buffer.from(file.originalname, 'latin1').toString('utf8');
}

function record(file, kind, round) {
  return {
    kind,
    round,
    originalName: displayName(file),
    storedName: file.filename,
    size: file.size,
    uploadedAt: new Date().toISOString()
  };
}

module.exports = { accept, discard, record, UPLOAD_DIR, MAX_MB };
