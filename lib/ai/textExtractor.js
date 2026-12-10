const fs = require('fs');
const path = require('path');

// Extract text from DOCX by reading word/document.xml from the ZIP archive
function extractDocxText(buffer) {
  try {
    const AdmZip = require('adm-zip');
    const zip = new AdmZip(buffer);
    const entry = zip.getEntry('word/document.xml');
    if (!entry) return '';
    const xml = zip.readAsText(entry);
    // Strip XML tags, preserving paragraph and table row structure
    return xml
      .replace(/<\/w:p>/gi, '\n')
      .replace(/<\/w:tr>/gi, '\n')
      .replace(/<\/w:tc>/gi, '  ')
      .replace(/<w:br[^>]*\/>/gi, '\n')
      .replace(/<w:tab[^>]*\/>/gi, ' ')
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/[ \t]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  } catch (err) {
    console.warn('DOCX extraction warning:', err.message);
    return '';
  }
}

// Extract text from PDF using pdf-parse (supports both v1 function and v2 PDFParse class)
async function extractPdfText(buffer) {
  try {
    const pdfPkg = require('pdf-parse');
    if (typeof pdfPkg === 'function') {
      const data = await pdfPkg(buffer);
      return data.text || '';
    } else if (pdfPkg.PDFParse) {
      const parser = new pdfPkg.PDFParse({ data: buffer });
      await parser.load();
      const res = await parser.getText();
      return (res && typeof res.text === 'string') ? res.text : '';
    }
    return '';
  } catch (err) {
    console.warn('PDF extraction warning:', err.message);
    return '';
  }
}

// Strip HTML tags and retain readable text
function extractHtmlText(html) {
  return html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
    .replace(/<noscript\b[^<]*(?:(?!<\/noscript>)<[^<]*)*<\/noscript>/gi, ' ')
    .replace(/<(h[1-6]|p|div|li|tr|br|hr)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n/g, '\n\n')
    .trim();
}

// Clean and normalize text
function normalizeText(text) {
  if (!text) return '';
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Extract text from a file buffer based on extension / mime type
async function extractTextFromFile(buffer, filename) {
  const ext = path.extname(filename || '').toLowerCase();
  if (ext === '.docx') {
    return normalizeText(extractDocxText(buffer));
  }
  if (ext === '.pdf') {
    const raw = await extractPdfText(buffer);
    return normalizeText(raw);
  }
  if (ext === '.html' || ext === '.htm') {
    return normalizeText(extractHtmlText(buffer.toString('utf8')));
  }
  // Default to text (txt, md, json, csv)
  return normalizeText(buffer.toString('utf8'));
}

// Fetch and extract text from an external or internal URL
async function extractTextFromUrl(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'SITED2027-KnowledgeBot/1.0' },
    signal: AbortSignal.timeout(10000)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/pdf')) {
    const arrayBuffer = await res.arrayBuffer();
    return normalizeText(await extractPdfText(Buffer.from(arrayBuffer)));
  }
  const text = await res.text();
  return normalizeText(extractHtmlText(text));
}

// Chunking algorithm with section awareness, sentence boundaries and overlap
function chunkText(text, options = {}) {
  const chunkSize = options.chunkSize || 650;
  const chunkOverlap = options.chunkOverlap || 120;
  if (!text || text.trim().length === 0) return [];

  // When noSplit is specified, keep the content intact as a single comprehensive chunk
  if (options.noSplit) {
    return [{
      text: text.trim(),
      section: options.defaultSection || 'Conference Tracks and Track Chairs'
    }];
  }

  // Split into paragraphs first
  const rawParagraphs = text.split(/\n+/).map(p => p.trim()).filter(Boolean);
  const chunks = [];
  let currentChunk = '';
  let currentSection = 'General';

  for (const para of rawParagraphs) {
    // Detect if this line looks like a section header (short, capitalized, or has #)
    const isHeading = para.length < 65 && (para.startsWith('#') || /^[0-9A-Z\s,–—:-]+$/.test(para) || /^(Track|Section|Stage|Theme|Step|Date|Fee|Topic|Guideline)/i.test(para));
    if (isHeading) {
      if (currentChunk && currentChunk.trim().length > 0) {
        chunks.push({ text: currentChunk.trim(), section: currentSection });
        currentChunk = '';
      }
      currentSection = para.replace(/^#+\s*/, '').trim();
      continue;
    }

    if ((currentChunk + ' ' + para).trim().length <= chunkSize) {
      currentChunk = currentChunk ? currentChunk + '\n' + para : para;
    } else {
      if (currentChunk) {
        chunks.push({
          text: currentChunk.trim(),
          section: currentSection
        });
      }
      // Handle very long paragraphs by splitting on sentence boundaries
      if (para.length > chunkSize) {
        const sentences = para.split(/(?<=[.?!])\s+/);
        let subChunk = '';
        for (const sent of sentences) {
          if ((subChunk + ' ' + sent).trim().length <= chunkSize) {
            subChunk = subChunk ? subChunk + ' ' + sent : sent;
          } else {
            if (subChunk) {
              chunks.push({ text: subChunk.trim(), section: currentSection });
            }
            subChunk = sent;
          }
        }
        currentChunk = subChunk;
      } else {
        // Carry over overlap if possible
        const words = currentChunk.split(/\s+/);
        const overlapWords = words.slice(-Math.floor(chunkOverlap / 6)).join(' ');
        currentChunk = overlapWords ? overlapWords + '\n' + para : para;
      }
    }
  }

  if (currentChunk && currentChunk.trim().length > 0) {
    chunks.push({
      text: currentChunk.trim(),
      section: currentSection
    });
  }

  return chunks;
}

module.exports = {
  extractTextFromFile,
  extractTextFromUrl,
  extractHtmlText,
  extractDocxText,
  extractPdfText,
  normalizeText,
  chunkText
};
