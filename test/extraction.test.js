const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const textExtractor = require('../lib/ai/textExtractor');
const AdmZip = require('adm-zip');

describe('Document Extraction & Normalization', () => {
  test('extracts text from DOCX archive word/document.xml', async () => {
    const zip = new AdmZip();
    const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>SITED 2027 Conference Instructions</w:t></w:r></w:p>
    <w:p><w:r><w:t>All submissions must follow IEEE formatting rules.</w:t></w:r></w:p>
  </w:body>
</w:document>`;
    zip.addFile('word/document.xml', Buffer.from(docXml, 'utf8'));
    const buffer = zip.toBuffer();

    const extracted = await textExtractor.extractTextFromFile(buffer, 'test_guide.docx');
    assert.match(extracted, /SITED 2027 Conference Instructions/);
    assert.match(extracted, /IEEE formatting rules/);
  });

  test('extracts text from HTML string', () => {
    const html = `
      <html>
        <head><title>Test Page</title><style>.hidden{display:none;}</style></head>
        <body>
          <h1>Conference Tracks</h1>
          <p>Track 1 covers <strong>Artificial Intelligence</strong> &amp; Cloud.</p>
        </body>
      </html>
    `;
    const extracted = textExtractor.extractHtmlText(html);
    assert.match(extracted, /Conference Tracks/);
    assert.match(extracted, /Artificial Intelligence & Cloud/);
    assert.doesNotMatch(extracted, /<style>/);
  });

  test('extracts text from plain text and markdown', async () => {
    const txt = `# Guidelines\nAuthors must submit 200-300 words.`;
    const extracted = await textExtractor.extractTextFromFile(Buffer.from(txt), 'guidelines.md');
    assert.match(extracted, /200-300 words/);
  });
});

