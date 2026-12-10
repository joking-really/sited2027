const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

// Text is stored as plain text and escaped wherever the browser renders it.
// Here we only accept strings, strip control characters and cap the length.
function text(value, max) {
  return typeof value === 'string' ? value.replace(CONTROL_CHARS, '').trim().slice(0, max) : '';
}

function wordCount(value) {
  return (value.match(/\S+/g) || []).length;
}

function isEmail(value) {
  return value.length <= 254 && /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/.test(value);
}

function keywordList(value) {
  return value.split(';').map(k => k.trim()).filter(Boolean);
}

function httpError(status, message, problems) {
  const err = new Error(message);
  err.status = status;
  if (problems) err.problems = problems;
  return err;
}

module.exports = { text, wordCount, isEmail, keywordList, httpError };
