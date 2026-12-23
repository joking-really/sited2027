// SITED 2027 Academic Double-Blind Peer Review PDF Generator
// Generates standards-compliant, multi-page PDF/1.4 documents for double-blind review.
// Redacts all author names, affiliations, email addresses, and identifying marks.
// Changes: Added configurable header/footer options, drawStyledTable helper, generateTrackReportPdf, and generateConsolidatedReportPdf for All-Tracks/multi-track PDF reports.

const fs = require('fs');
const path = require('path');
const { extractTextFromFile } = require('./ai/textExtractor');
const { UPLOAD_DIR } = require('./upload');
const conferenceSettings = require('./conferenceSettings');

// Clean PDF text escape with Unicode ligature & punctuation normalization
function escapePdf(text) {
  if (!text) return '';
  const normalized = String(text)
    .replace(/\u00A0/g, ' ')
    .replace(/\uFB00/g, 'ff')
    .replace(/\uFB01/g, 'fi')
    .replace(/\uFB02/g, 'fl')
    .replace(/\uFB03/g, 'ffi')
    .replace(/\uFB04/g, 'ffl')
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[\u2022\u25CF\u25AA\u25E6]/g, '*')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');

  return normalized
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[^\x20-\x7E]/g, c => {
      const code = c.charCodeAt(0);
      return code < 256 ? `\\${code.toString(8).padStart(3, '0')}` : '?';
    });
}

// Estimate rendered text width in points for standard Helvetica fonts (conservative upper bound)
function estimateHelveticaWidth(str, fontSize = 10, isBold = false) {
  let w = 0;
  for (const ch of String(str || '')) {
    if ('iIljtf.,:;!|\'"` '.includes(ch)) w += 0.30;
    else if ('MWmw@#%&QGO'.includes(ch)) w += 0.86;
    else if (ch >= 'A' && ch <= 'Z') w += 0.70;
    else w += 0.54;
  }
  return w * fontSize * (isBold ? 1.06 : 1.0);
}

// Word wrapping that handles long unbroken strings and proportional widths gracefully
function wrapText(text, maxChars = 85, maxWidthPt = null, fontSize = 10, isBold = false) {
  if (!text) return [];
  const paragraphs = String(text).split(/\r?\n/);
  const lines = [];

  const fits = (candidate) => {
    if (candidate.length > maxChars) return false;
    if (maxWidthPt && estimateHelveticaWidth(candidate, fontSize, isBold) > maxWidthPt) return false;
    return true;
  };

  const splitLongWord = (word) => {
    const chunks = [];
    let rest = word;
    while (rest.length > 0) {
      if (fits(rest)) {
        chunks.push(rest);
        break;
      }
      let cut = Math.min(rest.length, maxChars);
      while (cut > 1 && maxWidthPt && estimateHelveticaWidth(rest.slice(0, cut), fontSize, isBold) > maxWidthPt) {
        cut--;
      }
      // Prefer breaking cleanly after '-', '/', or '_' when near the cut point
      const windowSlice = rest.slice(0, cut);
      const breakIdx = Math.max(windowSlice.lastIndexOf('-'), windowSlice.lastIndexOf('/'), windowSlice.lastIndexOf('_'));
      if (breakIdx > Math.floor(cut * 0.45)) {
        cut = breakIdx + 1;
      }
      chunks.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    return chunks;
  };

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      lines.push('');
      continue;
    }
    const words = trimmed.split(/\s+/);
    let currentLine = '';
    for (const w of words) {
      if (!fits(w)) {
        if (currentLine) {
          lines.push(currentLine);
          currentLine = '';
        }
        const parts = splitLongWord(w);
        for (let i = 0; i < parts.length - 1; i++) {
          lines.push(parts[i]);
        }
        currentLine = parts[parts.length - 1] || '';
      } else if (!currentLine) {
        currentLine = w;
      } else if (fits(`${currentLine} ${w}`)) {
        currentLine += ' ' + w;
      } else {
        lines.push(currentLine);
        currentLine = w;
      }
    }
    if (currentLine) lines.push(currentLine);
  }
  return lines;
}

// Redact author names, co-authors, affiliations, emails, and phone numbers from body text
function redactAuthorInfo(text, submission = {}) {
  if (!text) return '';
  let cleaned = text;

  // 1. Collect all explicit names, co-authors, and affiliations from submission metadata
  const termsToRedact = [];
  const addTerm = (t) => {
    if (!t) return;
    const str = String(t).trim();
    if (str.length > 2 && !termsToRedact.includes(str)) {
      termsToRedact.push(str);
    }
  };

  // Primary contacts, presenters & account username
  addTerm(submission.contact?.name);
  addTerm(submission.presenter?.name);
  addTerm(submission.authorUsername);
  addTerm(submission.contact?.phone);
  addTerm(submission.presenter?.phone);

  // Authors (string or array)
  if (Array.isArray(submission.authors)) {
    submission.authors.forEach(addTerm);
  } else if (typeof submission.authors === 'string') {
    submission.authors.split(/[,;\n]|\band\b/i).forEach(addTerm);
    addTerm(submission.authors);
  }

  // Co-authors (string or array)
  if (Array.isArray(submission.coAuthors)) {
    submission.coAuthors.forEach(addTerm);
  } else if (typeof submission.coAuthors === 'string') {
    submission.coAuthors.split(/[,;\n]|\band\b/i).forEach(addTerm);
  }

  // Institutional Affiliations
  if (submission.affiliation) {
    submission.affiliation.split(/[,;\n]/).forEach(addTerm);
    addTerm(submission.affiliation);
  }
  if (submission.university) addTerm(submission.university);
  if (submission.institution) addTerm(submission.institution);

  // 2. Redact email addresses, phone numbers, and ORCIDs everywhere in the manuscript
  if (submission.contact?.email) {
    cleaned = cleaned.replace(new RegExp(submission.contact.email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '[REDACTED EMAIL]');
  }
  if (submission.presenter?.email) {
    cleaned = cleaned.replace(new RegExp(submission.presenter.email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '[REDACTED EMAIL]');
  }
  cleaned = cleaned.replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[REDACTED EMAIL]');
  cleaned = cleaned.replace(/\b(?:Tel|Phone|Cell|Mobile|Contact)(?:\s*(?:No\.?|Number)?:?)?\s*[+\d\s().-]{7,25}\b/gi, '[REDACTED PHONE]');
  cleaned = cleaned.replace(/\b\d{4}-\d{4}-\d{4}-\d{3}[0-9X]\b/gi, '[REDACTED ORCID]');
  cleaned = cleaned.replace(/https?:\/\/orcid\.org\/\S+/gi, '[REDACTED ORCID]');

  // 3. Redact Corresponding Author, Authors & Email lines
  cleaned = cleaned.replace(/(?:Corresponding\s+(?:Author|Email|Address|Contact)|Authors?|Email|E-mail)\s*:\s*(?:\[REDACTED EMAIL\]|[^\r\n]{1,200})?/gi, '[REDACTED CORRESPONDENCE]');

  // 4. Header block detection before 'Abstract'
  // In academic manuscripts, everything between the title and 'Abstract' is author & affiliation metadata
  const abstractMatch = cleaned.match(/\bAbstract\b/i);
  if (abstractMatch && abstractMatch.index > 0 && abstractMatch.index < 3500) {
    const preAbstract = cleaned.slice(0, abstractMatch.index);
    let postAbstract = cleaned.slice(abstractMatch.index);

    let redactedPre = preAbstract;

    // Redact honorific names in header block: Dr., Engr., Prof., etc.
    redactedPre = redactedPre.replace(/\b(?:Dr\.|Prof\.|Professor|Engr\.|Engineer|Doctor|Mr\.|Ms\.|Mrs\.)\s+(?:(?!Department|Dept|Faculty|School|Institute|College|University|Centre|Center)[A-Z][a-zA-Z]+)(?:\s+(?!Department|Dept|Faculty|School|Institute|College|University|Centre|Center)[A-Z][a-zA-Z]+){0,3}\b/g, '[REDACTED AUTHOR]');

    // Redact academic department & institutional lines in header block
    redactedPre = redactedPre.replace(/\b(?:Department|Dept\.?|Faculty|School|Institute|College|Division|Centre|Center)\s+of\s+[^,\n\r]+(?:&[^,\n\r]+)*/gi, '[REDACTED AFFILIATION]');

    // Redact specific and generic universities/institutes/affiliations in header block
    redactedPre = redactedPre.replace(/\b(?:Punjab\s+Tianjin\s+University\s+of\s+Technology(?:\s*\([^)]*\))?|PTUT|[A-Z][a-zA-Z\s&]+University(?:\s+of\s+[A-Za-z\s]+)?|[A-Z][a-zA-Z\s&]+Institute(?:\s+of\s+[A-Za-z\s]+)?|[A-Z][a-zA-Z\s&]+College)\b(?:\s*\([^)]*\))?(?:,\s*[A-Za-z\s]+)*/gi, '[REDACTED AFFILIATION]');

    // Redact trailing city/country in affiliation lines in header block
    redactedPre = redactedPre.replace(/(?:\[REDACTED AFFILIATION\]\s*,?\s*)+(?:(?:Lahore|Karachi|Islamabad|Pakistan|Punjab|China|Tianjin)[,\s]*)+/gi, '[REDACTED AFFILIATION] ');

    cleaned = redactedPre + postAbstract;
  }

  // 5. Redact specific terms collected from submission
  termsToRedact.sort((a, b) => b.length - a.length);
  for (const term of termsToRedact) {
    const acronymMatch = term.match(/\(([^)]+)\)/);
    if (acronymMatch && acronymMatch[1].length >= 2) {
      const acroEsc = acronymMatch[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      cleaned = cleaned.replace(new RegExp('(^|[^a-zA-Z0-9])' + acroEsc + '([^a-zA-Z0-9]|$)', 'g'), '$1[REDACTED]$2');
    }

    const esc = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    cleaned = cleaned.replace(new RegExp('(^|[^a-zA-Z0-9])' + esc + '([^a-zA-Z0-9]|$)', 'gi'), '$1[REDACTED]$2');
  }

  // 6. Clean up duplicate consecutive redaction tags while preserving paragraph breaks (\n)
  cleaned = cleaned
    .replace(/\r\n?/g, '\n')
    .replace(/(?:\[REDACTED AUTHOR\][ \t]*,?[ \t]*)+/g, '[REDACTED AUTHOR] ')
    .replace(/(?:\[REDACTED AFFILIATION\][ \t]*,?[ \t]*)+/g, '[REDACTED AFFILIATION] ')
    .replace(/(?:\[REDACTED\][ \t]*,?[ \t]*)+/g, '[REDACTED] ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return cleaned;
}

// Multi-page PDF Builder
class PdfDoc {
  constructor(options = {}) {
    this.width = 595.28;  // A4 width in points
    this.height = 841.89; // A4 height in points
    this.marginLeft = 54;
    this.marginRight = 54;
    this.marginTop = 54;
    this.marginBottom = 56;
    this.contentWidth = this.width - this.marginLeft - this.marginRight;
    this.headerTitle = options.headerTitle || 'SITED 2027 - Double-Blind Peer Review Manuscript';
    this.footerNote = options.footerNote || 'SITED 2027 - Double-Blind Peer Review Copy - All Author Details Redacted';

    this.pages = [];
    this.currentPageOps = [];
    this.hasBodyOps = false;
    this.currentY = this.height - this.marginTop;
    this.pageNumber = 0;

    this.newPage();
  }

  newPage() {
    if (this.pageNumber > 0 && this.hasBodyOps) {
      this.pages.push(this.currentPageOps);
    }
    this.currentPageOps = [];
    this.hasBodyOps = false;
    this.pageNumber++;
    this.currentY = this.height - this.marginTop;

    // Running Header (except first page top banner)
    if (this.pageNumber > 1) {
      this.currentPageOps.push('0.2 0.3 0.5 RG'); // Slate border
      this.currentPageOps.push(`0.5 w ${this.marginLeft} ${this.height - 42} m ${this.width - this.marginRight} ${this.height - 42} l S`);
      this.currentPageOps.push('BT /F1 8 Tf 0.4 0.4 0.4 rg');
      this.currentPageOps.push(`${this.marginLeft} ${this.height - 34} Td (${escapePdf(this.headerTitle)}) Tj ET`);
      this.currentY = this.height - 64;
    }
  }

  addOp(op, countsAsBody = true) {
    this.currentPageOps.push(op);
    if (countsAsBody) this.hasBodyOps = true;
  }

  checkPageBreak(neededHeight = 20) {
    if (this.currentY - neededHeight < this.marginBottom + 18) {
      this.newPage();
    }
  }

  // Draw filled rectangle
  drawRect(x, y, w, h, r = 0.95, g = 0.95, b = 0.95, stroke = false) {
    this.addOp(`${r} ${g} ${b} rg`);
    this.addOp(`${x} ${y} ${w} ${h} re f`);
    if (stroke) {
      this.addOp('0.7 0.7 0.7 RG 0.5 w');
      this.addOp(`${x} ${y} ${w} ${h} re S`);
    }
  }

  // Draw horizontal rule and advance cleanly
  drawHorizontalRule(y = this.currentY, color = [0.8, 0.8, 0.8], advanceAfter = 12) {
    this.addOp(`${color[0]} ${color[1]} ${color[2]} RG 0.75 w`);
    this.addOp(`${this.marginLeft} ${y} m ${this.width - this.marginRight} ${y} l S`);
    this.currentY = y - advanceAfter;
  }

  // Keep section headings paired with their underline and opening content (prevents orphan headings)
  addSectionHeading(title, color = [0.1, 0.25, 0.48], ruleColor = [0.78, 0.82, 0.88], fontSize = 10.5) {
    this.checkPageBreak(58);
    this.addOp(`BT /F2 ${fontSize} Tf ${color[0]} ${color[1]} ${color[2]} rg`);
    this.addOp(`${this.marginLeft} ${this.currentY} Td (${escapePdf(title)}) Tj ET`);
    const ruleY = this.currentY - 5;
    this.drawHorizontalRule(ruleY, ruleColor, 14);
  }

  // Add text block with proportional width wrapping and consistent paragraph spacing
  addText(text, options = {}) {
    const fontSize = options.fontSize || 10;
    const font = options.font || 'F1'; // F1 = Helvetica, F2 = Helvetica-Bold, F3 = Helvetica-Oblique
    const lineHeight = options.lineHeight || fontSize * 1.4;
    const paragraphSpacing = options.paragraphSpacing ?? Math.round(lineHeight * 0.45 * 100) / 100;
    const color = options.color || [0.15, 0.15, 0.15];
    const indent = options.indent || 0;
    const isBold = font === 'F2';
    const availWidth = this.contentWidth - indent;
    const maxChars = options.maxChars || 200;

    const lines = wrapText(text, maxChars, availWidth, fontSize, isBold);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line === '') {
        // Avoid blank gap right at top of a page
        if (this.currentY < this.height - this.marginTop - 16) {
          this.currentY -= paragraphSpacing;
        }
        continue;
      }
      this.checkPageBreak(lineHeight);
      this.addOp(`BT /${font} ${fontSize} Tf ${color[0]} ${color[1]} ${color[2]} rg`);
      this.addOp(`${this.marginLeft + indent} ${this.currentY} Td (${escapePdf(line)}) Tj ET`);
      this.currentY -= lineHeight;
    }
  }

  // Render structured manuscript text with heading emphasis & clean paragraph breaks
  addManuscriptBody(rawText) {
    const blocks = String(rawText || '').split(/\n{2,}/).map(b => b.trim()).filter(Boolean);
    for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
      const block = blocks[bIdx];
      const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
      for (let lIdx = 0; lIdx < lines.length; lIdx++) {
        const line = lines[lIdx];
        const isSectionLine = line.length <= 72 && (
          /^(?:\d+(?:\.\d+)*\.?\s+)?(?:abstract|introduction|background|related work|literature review|methodology|materials and methods|methods|proposed system|implementation|experiments|experimental setup|results|results and discussion|discussion|conclusion|conclusions|future work|acknowledg(?:e)?ments?|declarations?|references)\b/i.test(line)
          || /^\d+\.\s+[A-Z]/.test(line)
        );
        if (isSectionLine) {
          this.checkPageBreak(42);
          if (this.currentY < this.height - this.marginTop - 20) {
            this.currentY -= 4;
          }
          this.addText(line, { fontSize: 10, font: 'F2', lineHeight: 14, color: [0.08, 0.2, 0.38] });
          this.currentY -= 2;
        } else {
          this.addText(line, { fontSize: 9.5, font: 'F1', lineHeight: 13.5, color: [0.12, 0.12, 0.12] });
        }
      }
      if (bIdx < blocks.length - 1 && this.currentY > this.marginBottom + 32) {
        this.currentY -= 5;
      }
    }
  }

  // Add a styled callout / banner box with balanced internal padding
  addCalloutBox(title, lines, bg = [0.93, 0.95, 0.98], border = [0.2, 0.4, 0.7]) {
    const wrappedLines = [];
    for (const rawLine of lines) {
      const parts = wrapText(rawLine, 160, this.contentWidth - 26, 8.5, false);
      if (parts.length) wrappedLines.push(...parts);
      else wrappedLines.push('');
    }
    const titleOffset = 17;
    const firstBodyOffset = 32;
    const lineStep = 12.5;
    const boxHeight = firstBodyOffset + Math.max(0, wrappedLines.length - 1) * lineStep + 14;
    this.checkPageBreak(boxHeight + 8);

    const startY = this.currentY - boxHeight;
    this.addOp(`${bg[0]} ${bg[1]} ${bg[2]} rg`);
    this.addOp(`${this.marginLeft} ${startY} ${this.contentWidth} ${boxHeight} re f`);
    this.addOp(`${border[0]} ${border[1]} ${border[2]} RG 1.25 w`);
    this.addOp(`${this.marginLeft} ${startY} ${this.contentWidth} ${boxHeight} re S`);

    // Title
    this.addOp(`BT /F2 9.5 Tf ${border[0]} ${border[1]} ${border[2]} rg`);
    this.addOp(`${this.marginLeft + 12} ${this.currentY - titleOffset} Td (${escapePdf(title)}) Tj ET`);

    // Text lines
    let textY = this.currentY - firstBodyOffset;
    for (const l of wrappedLines) {
      this.addOp('BT /F1 8.5 Tf 0.22 0.22 0.22 rg');
      this.addOp(`${this.marginLeft + 12} ${textY} Td (${escapePdf(l)}) Tj ET`);
      textY -= lineStep;
    }

    this.currentY = startY - 16;
  }

  // Add key-value meta grid with wrapping and clean alignment
  addMetaRow(label, value, rowIndex = 0) {
    const valueOffset = 144;
    const availWidth = this.contentWidth - valueOffset - 10;
    const valueLines = wrapText(String(value ?? 'N/A'), 180, availWidth, 9, false);
    const linesToDraw = valueLines.length ? valueLines : [''];
    const lineStep = 12.5;
    const rowHeight = Math.max(17, linesToDraw.length * lineStep + 5);
    this.checkPageBreak(rowHeight + 4);

    if (rowIndex % 2 === 0) {
      const boxBottom = this.currentY - rowHeight + 11;
      this.drawRect(this.marginLeft, boxBottom, this.contentWidth, rowHeight, 0.97, 0.98, 0.99, false);
    }

    this.addOp('BT /F2 9 Tf 0.25 0.28 0.34 rg');
    this.addOp(`${this.marginLeft + 6} ${this.currentY} Td (${escapePdf(label)}) Tj ET`);

    let lineY = this.currentY;
    for (const vLine of linesToDraw) {
      this.addOp('BT /F1 9 Tf 0.1 0.1 0.1 rg');
      this.addOp(`${this.marginLeft + valueOffset} ${lineY} Td (${escapePdf(vLine)}) Tj ET`);
      lineY -= lineStep;
    }
    this.currentY -= rowHeight;
  }

  // Draw structured multi-page data table with wrapped cells, alternating row fills, and repeating headers
  drawStyledTable(columns, rows, options = {}) {
    const fontSize = options.fontSize || 8;
    const headerFontSize = options.headerFontSize || 8;
    const lineHeight = options.lineHeight || 10.5;
    const padX = options.padX || 5;
    const padY = options.padY || 5;
    const headerHeight = options.headerHeight || 20;
    const emptyText = options.emptyText || 'No records available.';

    const drawHeaderRow = () => {
      this.checkPageBreak(headerHeight + 16);
      const topY = this.currentY;
      const bottomY = topY - headerHeight;
      let cursorX = this.marginLeft;
      for (const col of columns) {
        this.addOp('0.07 0.24 0.45 rg');
        this.addOp(`${cursorX} ${bottomY} ${col.width} ${headerHeight} re f`);
        this.addOp('0.22 0.38 0.58 RG 0.4 w');
        this.addOp(`${cursorX} ${bottomY} ${col.width} ${headerHeight} re S`);
        const labelLines = wrapText(String(col.header || ''), 80, Math.max(20, col.width - padX * 2), headerFontSize, true);
        const hdrText = labelLines[0] || String(col.header || '');
        this.addOp(`BT /F2 ${headerFontSize} Tf 1 1 1 rg`);
        this.addOp(`${cursorX + padX} ${topY - 13} Td (${escapePdf(hdrText)}) Tj ET`);
        cursorX += col.width;
      }
      this.currentY = bottomY;
    };

    if (!Array.isArray(rows) || rows.length === 0) {
      drawHeaderRow();
      const emptyBottom = this.currentY - 22;
      const totalW = columns.reduce((s, c) => s + c.width, 0);
      this.drawRect(this.marginLeft, emptyBottom, totalW, 22, 0.98, 0.98, 0.99, true);
      this.addOp('BT /F3 8.5 Tf 0.4 0.45 0.5 rg');
      this.addOp(`${this.marginLeft + 8} ${this.currentY - 14} Td (${escapePdf(emptyText)}) Tj ET`);
      this.currentY = emptyBottom - 10;
      return;
    }

    drawHeaderRow();

    for (let rIdx = 0; rIdx < rows.length; rIdx++) {
      const rowValues = rows[rIdx] || [];
      const wrappedCells = columns.map((col, cIdx) => {
        const val = rowValues[cIdx] ?? '';
        const availW = Math.max(18, col.width - padX * 2);
        const lines = wrapText(String(val), 180, availW, fontSize, Boolean(col.bold));
        return lines.length ? lines : [''];
      });

      const maxLines = Math.max(1, ...wrappedCells.map(lines => lines.length));
      const rowHeight = Math.max(18, maxLines * lineHeight + padY * 2);

      if (this.currentY - rowHeight < this.marginBottom + 18) {
        this.newPage();
        drawHeaderRow();
      }

      const topY = this.currentY;
      const bottomY = topY - rowHeight;
      const fill = rIdx % 2 === 0 ? [1, 1, 1] : [0.96, 0.97, 0.99];
      let cursorX = this.marginLeft;

      for (let cIdx = 0; cIdx < columns.length; cIdx++) {
        const col = columns[cIdx];
        this.addOp(`${fill[0]} ${fill[1]} ${fill[2]} rg`);
        this.addOp(`${cursorX} ${bottomY} ${col.width} ${rowHeight} re f`);
        this.addOp('0.83 0.86 0.91 RG 0.4 w');
        this.addOp(`${cursorX} ${bottomY} ${col.width} ${rowHeight} re S`);

        const cellLines = wrappedCells[cIdx];
        const fontCode = col.bold ? 'F2' : 'F1';
        let textY = topY - padY - fontSize;
        for (const line of cellLines) {
          this.addOp(`BT /${fontCode} ${fontSize} Tf 0.12 0.14 0.18 rg`);
          this.addOp(`${cursorX + padX} ${textY} Td (${escapePdf(line)}) Tj ET`);
          textY -= lineHeight;
        }
        cursorX += col.width;
      }

      this.currentY = bottomY;
    }

    this.currentY -= 12;
  }

  // Build binary PDF Buffer
  build() {
    if (this.hasBodyOps || this.pages.length === 0) {
      this.pages.push(this.currentPageOps);
    }
    const totalPages = this.pages.length;

    // Add running footers to every page: "Page X of Y" and SITED conference notice
    for (let i = 0; i < totalPages; i++) {
      const pageOps = this.pages[i];
      pageOps.push('0.75 0.75 0.75 RG 0.5 w');
      pageOps.push(`${this.marginLeft} 40 m ${this.width - this.marginRight} 40 l S`);
      pageOps.push('BT /F3 8 Tf 0.45 0.45 0.45 rg');
      pageOps.push(`${this.marginLeft} 28 Td (${escapePdf(this.footerNote)}) Tj ET`);
      const pageStr = `Page ${i + 1} of ${totalPages}`;
      const pageStrWidth = Math.max(66, Math.ceil(estimateHelveticaWidth(pageStr, 8, true)) + 10);
      const pageX = Math.round((this.width - this.marginRight - pageStrWidth) * 100) / 100;
      pageOps.push('BT /F2 8 Tf 0.35 0.35 0.35 rg');
      pageOps.push(`${pageX} 28 Td (${escapePdf(pageStr)}) Tj ET`);
    }

    // PDF Object serialization
    // 1: Catalog
    // 2: Pages
    // 3..3+totalPages-1: Page objects
    // Font objects: F1 (Helvetica), F2 (Helvetica-Bold), F3 (Helvetica-Oblique)
    // Content streams: 1 per page

    const objects = [];
    const pageObjStart = 3;
    const fontObjF1 = pageObjStart + totalPages;
    const fontObjF2 = fontObjF1 + 1;
    const fontObjF3 = fontObjF2 + 1;
    const contentObjStart = fontObjF3 + 1;

    // 1: Catalog
    objects.push('<< /Type /Catalog /Pages 2 0 R >>');

    // 2: Pages root
    const pageKids = [];
    for (let i = 0; i < totalPages; i++) {
      pageKids.push(`${pageObjStart + i} 0 R`);
    }
    objects.push(`<< /Type /Pages /Kids [${pageKids.join(' ')}] /Count ${totalPages} >>`);

    // 3..Pages: Page objects
    for (let i = 0; i < totalPages; i++) {
      const contentId = contentObjStart + i;
      objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${this.width} ${this.height}] /Resources << /Font << /F1 ${fontObjF1} 0 R /F2 ${fontObjF2} 0 R /F3 ${fontObjF3} 0 R >> >> /Contents ${contentId} 0 R >>`);
    }

    // Font 1: Helvetica (Regular)
    objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    // Font 2: Helvetica-Bold
    objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    // Font 3: Helvetica-Oblique
    objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>');

    // Page Content Streams
    for (let i = 0; i < totalPages; i++) {
      const streamText = this.pages[i].join('\n');
      const streamBuffer = Buffer.from(streamText, 'latin1');
      objects.push(`<< /Length ${streamBuffer.length} >>\nstream\n${streamText}\nendstream`);
    }

    // Assemble PDF
    let out = '%PDF-1.4\n';
    const offsets = [];

    for (let i = 0; i < objects.length; i++) {
      offsets.push(out.length);
      out += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
    }

    const xrefOffset = out.length;
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const offset of offsets) {
      out += `${String(offset).padStart(10, '0')} 00000 n \n`;
    }
    out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

    return Buffer.from(out, 'latin1');
  }
}

/**
 * Generate a complete, academic double-blind peer review PDF for a submission.
 * @param {Object} submission - Store submission record
 * @returns {Promise<Buffer>} - Raw PDF Buffer
 */
async function generateBlindPdf(submission) {
  const doc = new PdfDoc();

  // 1. Top Conference Header
  doc.addOp('0.07 0.24 0.45 rg'); // PTUT Navy
  doc.addOp(`${doc.marginLeft} ${doc.currentY - 34} ${doc.contentWidth} 34 re f`);
  doc.addOp('BT /F2 12.5 Tf 1 1 1 rg');
  doc.addOp(`${doc.marginLeft + 12} ${doc.currentY - 22} Td (SITED 2027 - 1st International Conference) Tj ET`);
  doc.currentY -= 46;

  doc.addText('1st International Conference on Science, Innovation, Technology, Engineering and Development · PTUT, Lahore', {
    fontSize: 8.5,
    font: 'F3',
    lineHeight: 12,
    color: [0.35, 0.35, 0.35]
  });
  doc.currentY -= 8;

  // 2. Double-Blind Review Notice Box
  doc.addCalloutBox(
    'DOUBLE-BLIND PEER REVIEW MANUSCRIPT',
    [
      'In strict compliance with SITED 2027 peer-review ethics, author names, institutions, contact info, and identifying marks have been redacted. Reviewers are instructed to evaluate this manuscript based solely on technical quality, originality, scientific rigor, methodology, and relevance.'
    ],
    [0.95, 0.97, 1.0],
    [0.15, 0.4, 0.7]
  );

  // 3. Metadata Table
  doc.addSectionHeading('SUBMISSION METADATA', [0.1, 0.3, 0.55], [0.1, 0.3, 0.55], 10);

  doc.addMetaRow('Paper ID:', submission.id || 'N/A', 0);
  doc.addMetaRow('Conference Track:', submission.theme || 'General', 1);
  doc.addMetaRow('Paper Type:', `${submission.paperType || 'Original Research'} (${submission.format || 'Oral'}, ${submission.mode || 'In Person'})`, 2);
  doc.addMetaRow('Review Round:', `Round ${submission.round || 0} (${submission.status || 'under_review'})`, 3);
  doc.addMetaRow('Submission Date:', submission.createdAt ? new Date(submission.createdAt).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }) : 'N/A', 4);
  doc.addMetaRow('Author Identities:', '[REDACTED FOR DOUBLE-BLIND REVIEW]', 5);
  doc.addMetaRow('Institutional Affiliation:', '[REDACTED FOR DOUBLE-BLIND REVIEW]', 6);
  doc.addMetaRow('Corresponding Contact:', '[REDACTED FOR DOUBLE-BLIND REVIEW]', 7);
  doc.currentY -= 10;

  // 4. Paper Title
  doc.drawHorizontalRule(doc.currentY, [0.8, 0.8, 0.8], 16);
  doc.addText(submission.title || 'Untitled Manuscript', {
    fontSize: 15,
    font: 'F2',
    color: [0.05, 0.15, 0.3],
    lineHeight: 20
  });
  doc.currentY -= 4;

  // 5. Redacted Author Byline
  doc.addText('[Author Identities Withheld for Double-Blind Review]', {
    fontSize: 9.5,
    font: 'F3',
    lineHeight: 13,
    color: [0.45, 0.45, 0.45]
  });
  doc.currentY -= 12;

  // 6. Abstract Section
  doc.addSectionHeading('ABSTRACT', [0.1, 0.2, 0.35], [0.82, 0.85, 0.9], 11);
  doc.addText(submission.abstract || 'No abstract text provided.', {
    fontSize: 9.5,
    font: 'F1',
    lineHeight: 14,
    color: [0.15, 0.15, 0.15]
  });
  doc.currentY -= 8;

  // 7. Keywords Section
  const kwList = Array.isArray(submission.keywords) ? submission.keywords.join('; ') : String(submission.keywords || '');
  if (kwList) {
    doc.addText(`Keywords: ${kwList}`, {
      fontSize: 9,
      font: 'F3',
      lineHeight: 13,
      color: [0.25, 0.25, 0.25]
    });
    doc.currentY -= 14;
  }

  // 8. Manuscript Content Section
  doc.addSectionHeading('MANUSCRIPT CONTENT & EXTRACTED BODY', [0.1, 0.2, 0.35], [0.75, 0.78, 0.84], 11);

  // Try to find the latest full paper or abstract file to extract body text
  const paperFile = (submission.files || []).filter(f => f.kind === 'paper-pdf' || f.kind === 'paper-docx' || f.kind === 'initial-pdf').at(-1);
  const abstractFile = (submission.files || []).filter(f => f.kind === 'abstract').at(-1);
  const targetFile = paperFile || abstractFile;

  let extractedContent = '';
  if (targetFile && targetFile.storedName) {
    const filePath = path.join(UPLOAD_DIR, targetFile.storedName);
    if (fs.existsSync(filePath)) {
      try {
        const fileBuf = fs.readFileSync(filePath);
        extractedContent = await extractTextFromFile(fileBuf, targetFile.storedName);
      } catch (err) {
        console.warn('Text extraction for blind PDF failed:', err.message);
      }
    }
  }

  if (extractedContent) {
    // Redact author info from extracted text while preserving paragraph structure
    const redactedText = redactAuthorInfo(extractedContent, submission);

    // Add file notice without leaking original author-provided filename
    doc.addText(`Document Source: Blinded ${targetFile.kind || 'Manuscript'} (Round ${targetFile.round || 0})`, {
      fontSize: 8.5,
      font: 'F3',
      lineHeight: 12,
      color: [0.45, 0.45, 0.45]
    });
    doc.currentY -= 8;

    doc.addManuscriptBody(redactedText);
  } else {
    // If no body content file exists or it's abstract-only stage
    doc.addCalloutBox(
      'Stage 1 Submission Notice',
      [
        'This submission is currently at Stage 1 (Abstract & Initial Screening).',
        'The abstract text and metadata above represent the official blinded review document.',
        'Upon Track Chair invitation, the author will upload the complete full paper manuscript (.pdf/.docx)',
        'which will be processed into this blind review document.'
      ],
      [0.97, 0.97, 0.97],
      [0.6, 0.6, 0.6]
    );
  }

  return doc.build();
}

function fmtReportDate(isoStr) {
  if (!isoStr) return 'N/A';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return String(isoStr);
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

/**
 * Generate a professional multi-page Track Report PDF containing conference heading,
 * track & chair details, live statistics, authors directory, papers & review progress.
 * @param {Object} report - Built track report object from lib/trackReports.js
 * @returns {Promise<Buffer>} - Raw PDF Buffer
 */
async function generateTrackReportPdf(report) {
  const settings = conferenceSettings.getSettings();
  const confName = settings.conferenceName || 'SITED 2027';
  const organizer = settings.organizer || 'Punjab Tianjin University of Technology (PTUT), Lahore';
  const trackLabel = report.trackNo
    ? `Track ${report.trackNo}: ${report.trackTitle}`
    : (report.trackTitle || 'Conference Track');
  const generatedStr = new Date(report.generatedAt || Date.now()).toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });

  const doc = new PdfDoc({
    headerTitle: `${confName} - Track Report (${trackLabel.slice(0, 68)})`,
    footerNote: `${confName} - Official Track Performance & Submission Report`
  });

  // 1. Conference Title Banner
  doc.addOp('0.07 0.24 0.45 rg');
  doc.addOp(`${doc.marginLeft} ${doc.currentY - 40} ${doc.contentWidth} 40 re f`);
  doc.addOp('BT /F2 13 Tf 1 1 1 rg');
  doc.addOp(`${doc.marginLeft + 12} ${doc.currentY - 19} Td (${escapePdf(`${confName} - TRACK SUBMISSIONS & REVIEW REPORT`)}) Tj ET`);
  doc.addOp('BT /F1 8.5 Tf 0.88 0.93 1 rg');
  doc.addOp(`${doc.marginLeft + 12} ${doc.currentY - 32} Td (${escapePdf(organizer)}) Tj ET`);
  doc.currentY -= 50;

  // 2. Track Details & Share Metadata
  doc.addSectionHeading('TRACK INFORMATION & REPORT METADATA', [0.1, 0.28, 0.52], [0.75, 0.8, 0.88], 10.5);
  doc.addMetaRow('Track Title:', trackLabel, 0);
  doc.addMetaRow('Track Identifier:', `${report.trackId || 'N/A'} (${report.active ? 'Active' : 'Archived/Inactive'})`, 1);
  doc.addMetaRow('Track Chair:', report.chairName || 'Unassigned', 2);
  doc.addMetaRow('Generated On:', generatedStr, 3);
  if (report.share) {
    const shareWhen = fmtReportDate(report.share.updatedAt || report.share.sharedAt);
    doc.addMetaRow('Sharing Status:', `Shared with Track Chair on ${shareWhen} (Updates: ${report.share.shareCount || 1})`, 4);
    if (report.share.note) {
      doc.addMetaRow('Admin Note:', report.share.note, 5);
    }
  } else {
    doc.addMetaRow('Sharing Status:', 'Not yet shared with Track Chair', 4);
  }
  doc.currentY -= 10;

  // 3. Summary Statistics Table
  const st = report.stats || {};
  doc.addSectionHeading('EXECUTIVE STATISTICS SUMMARY', [0.1, 0.28, 0.52], [0.75, 0.8, 0.88], 10.5);
  doc.drawStyledTable(
    [
      { header: 'Submission / Author Metric', width: 165, bold: true },
      { header: 'Count', width: 78 },
      { header: 'Review & Decision Metric', width: 166, bold: true },
      { header: 'Count', width: 78 }
    ],
    [
      ['Total Unique Authors', String(st.totalAuthors ?? 0), 'Under Review Papers', String(st.underReviewPapers ?? 0)],
      ['Total Papers Submitted', String(st.totalPapers ?? 0), 'Approved / Accepted Papers', String(st.approvedPapers ?? 0)],
      ['Abstracts Submitted', String(st.totalAbstracts ?? 0), 'Rejected / Declined Papers', String(st.rejectedPapers ?? 0)],
      ['Full Papers Uploaded', String(st.totalFullPapers ?? 0), 'Assigned Track Reviewers', String(st.totalReviewers ?? 0)],
      ['Pending Action Papers', String(st.pendingPapers ?? 0), 'Completed Peer Reviews', String(st.completedReviews ?? 0)],
      ['Pending Abstract Screening', String(st.pendingAbstractScreening ?? 0), 'Pending Peer Reviews', String(st.pendingReviews ?? 0)]
    ],
    { fontSize: 8.5, lineHeight: 11, padX: 6, padY: 5 }
  );

  // 4. Authors Directory Table
  doc.addSectionHeading(`AUTHORS DIRECTORY (${(report.authors || []).length})`, [0.1, 0.28, 0.52], [0.75, 0.8, 0.88], 10.5);
  const authorRows = (report.authors || []).map((a, idx) => [
    String(idx + 1),
    a.name || 'N/A',
    a.email || 'N/A',
    [a.roles?.join(', '), a.affiliation, a.country].filter(Boolean).join(' | ') || 'N/A',
    (a.paperIds || []).join(', ') || '-'
  ]);
  doc.drawStyledTable(
    [
      { header: '#', width: 26 },
      { header: 'Author Name', width: 105, bold: true },
      { header: 'Email Address', width: 140 },
      { header: 'Role / Affiliation / Country', width: 136 },
      { header: 'Paper ID(s)', width: 80 }
    ],
    authorRows,
    { emptyText: 'No authors have submitted to this track yet.' }
  );

  // 5. Submitted Papers & Review Progress Table (start cleanly on next page when space is tight)
  if (doc.currentY < 320) {
    doc.newPage();
  }
  doc.addSectionHeading(`SUBMITTED PAPERS & REVIEW PROGRESS (${(report.papers || []).length})`, [0.1, 0.28, 0.52], [0.75, 0.8, 0.88], 10.5);
  const paperRows = (report.papers || []).map(p => {
    const revSummary = (p.reviewers || []).length
      ? p.reviewers.map(r => `${r.name || r.username} [${r.completed ? 'Done' : (r.declined ? 'Declined' : 'Pending')}]`).join('; ')
      : 'None assigned';
    const authorCell = [p.authorName || 'Author', p.authorEmail || ''].filter(Boolean).join('\n');
    const idDateCell = `${p.id}\n${fmtReportDate(p.createdAt)}`;
    const statusCell = `${p.statusLabel || p.status}\n${p.hasFullPaper ? 'Full Paper: Yes' : 'Full Paper: No'}`;
    return [idDateCell, p.title || 'Untitled', authorCell, statusCell, revSummary];
  });
  doc.drawStyledTable(
    [
      { header: 'Paper ID & Date', width: 82, bold: true },
      { header: 'Paper Title', width: 132 },
      { header: 'Corresponding Author', width: 118 },
      { header: 'Status', width: 68 },
      { header: 'Reviewer Progress', width: 87 }
    ],
    paperRows,
    { emptyText: 'No papers submitted to this track yet.' }
  );

  // 6. Track Reviewers Table
  doc.addSectionHeading(`TRACK REVIEWERS WORKLOAD (${(report.reviewers || []).length})`, [0.1, 0.28, 0.52], [0.75, 0.8, 0.88], 10.5);
  const revRows = (report.reviewers || []).map(r => [
    r.name || r.username,
    r.username || '',
    [r.affiliation, r.department].filter(Boolean).join(' - ') || 'N/A',
    String(r.assignedCount ?? 0),
    String(r.completedReviews ?? 0),
    String(r.pendingReviews ?? 0)
  ]);
  doc.drawStyledTable(
    [
      { header: 'Reviewer Name', width: 128, bold: true },
      { header: 'Username', width: 82 },
      { header: 'Affiliation / Dept', width: 127 },
      { header: 'Assigned', width: 50 },
      { header: 'Done', width: 50 },
      { header: 'Pending', width: 50 }
    ],
    revRows,
    { emptyText: 'No reviewers assigned to this track yet.' }
  );

  return doc.build();
}

/**
 * Generate a multi-page consolidated PDF report covering multiple tracks (all tracks for Admin,
 * or all assigned tracks for a multi-track Chair) while clearly distinguishing per-track data.
 */
async function generateConsolidatedReportPdf(consolidated) {
  const settings = conferenceSettings.getSettings();
  const confName = settings.conferenceName || 'SITED 2027';
  const organizer = settings.organizer || 'Punjab Tianjin University of Technology (PTUT), Lahore';
  const generatedStr = new Date(consolidated.generatedAt || Date.now()).toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });

  const scopeTitle = consolidated.scope === 'all'
    ? 'ALL CONFERENCE TRACKS CONSOLIDATED REPORT'
    : consolidated.scope === 'assigned'
      ? 'ASSIGNED TRACKS CONSOLIDATED REPORT'
      : 'FILTERED TRACKS REPORT';

  const doc = new PdfDoc({
    headerTitle: `${confName} - ${scopeTitle}`,
    footerNote: `${confName} - Consolidated Track Submissions & Peer Review Report`
  });

  doc.addOp('0.07 0.24 0.45 rg');
  doc.addOp(`${doc.marginLeft} ${doc.currentY - 40} ${doc.contentWidth} 40 re f`);
  doc.addOp('BT /F2 12.5 Tf 1 1 1 rg');
  doc.addOp(`${doc.marginLeft + 12} ${doc.currentY - 19} Td (${escapePdf(`${confName} - ${scopeTitle}`)}) Tj ET`);
  doc.addOp('BT /F1 8.5 Tf 0.88 0.93 1 rg');
  doc.addOp(`${doc.marginLeft + 12} ${doc.currentY - 32} Td (${escapePdf(organizer)}) Tj ET`);
  doc.currentY -= 50;

  const filters = consolidated.appliedFilters || {};
  const filterText = [
    filters.status ? `Status: ${filters.status}` : '',
    filters.reviewerStatus ? `Reviewer Progress: ${filters.reviewerStatus}` : '',
    filters.hasFullPaper !== '' && filters.hasFullPaper !== undefined ? `Full Paper: ${filters.hasFullPaper}` : '',
    filters.q ? `Search: "${filters.q}"` : ''
  ].filter(Boolean).join(' | ') || 'None (All records)';

  doc.addSectionHeading('CONSOLIDATED REPORT METADATA', [0.1, 0.28, 0.52], [0.75, 0.8, 0.88], 10.5);
  doc.addMetaRow('Tracks Included:', `${(consolidated.tracks || []).length} track(s)`, 0);
  doc.addMetaRow('Generated By:', `${consolidated.generatedBy || 'Portal'} (${consolidated.generatedByRole || 'staff'})`, 1);
  doc.addMetaRow('Generated On:', generatedStr, 2);
  doc.addMetaRow('Applied Filters:', filterText, 3);
  doc.currentY -= 10;

  const st = consolidated.stats || {};
  doc.addSectionHeading('EXECUTIVE CONSOLIDATED SUMMARY', [0.1, 0.28, 0.52], [0.75, 0.8, 0.88], 10.5);
  doc.drawStyledTable(
    [
      { header: 'Submission / Author Metric', width: 165, bold: true },
      { header: 'Count', width: 78 },
      { header: 'Review & Decision Metric', width: 166, bold: true },
      { header: 'Count', width: 78 }
    ],
    [
      ['Tracks Included', String(st.totalTracks ?? 0), 'Under Review Papers', String(st.underReviewPapers ?? 0)],
      ['Unique Authors (Deduplicated)', String(st.totalAuthors ?? 0), 'Approved / Accepted Papers', String(st.approvedPapers ?? 0)],
      ['Total Papers Submitted', String(st.totalPapers ?? 0), 'Rejected / Declined Papers', String(st.rejectedPapers ?? 0)],
      ['Full Papers Uploaded', String(st.totalFullPapers ?? 0), 'Unique Track Reviewers', String(st.totalReviewers ?? 0)],
      ['Pending Action Papers', String(st.pendingPapers ?? 0), 'Completed Peer Reviews', String(st.completedReviews ?? 0)],
      ['Shared Track Reports', String(st.sharedTracks ?? 0), 'Pending Peer Reviews', String(st.pendingReviews ?? 0)]
    ],
    { fontSize: 8.5, lineHeight: 11, padX: 6, padY: 5 }
  );

  doc.addSectionHeading(`TRACK-BY-TRACK BREAKDOWN (${(consolidated.tracks || []).length})`, [0.1, 0.28, 0.52], [0.75, 0.8, 0.88], 10.5);
  const trackRows = (consolidated.tracks || []).map(tr => {
    const ts = tr.stats || {};
    return [
      tr.trackNo ? `Track ${tr.trackNo}` : tr.trackId,
      tr.trackTitle || '',
      tr.chairName || 'Unassigned',
      `Authors: ${ts.totalAuthors ?? 0}\nPapers: ${ts.totalPapers ?? 0}\nFull Papers: ${ts.totalFullPapers ?? 0}`,
      `Pending: ${ts.pendingPapers ?? 0}\nUnder Review: ${ts.underReviewPapers ?? 0}\nAccepted: ${ts.approvedPapers ?? 0}\nRejected: ${ts.rejectedPapers ?? 0}`,
      `Completed Reviews: ${ts.completedReviews ?? 0}\nPending Reviews: ${ts.pendingReviews ?? 0}`
    ];
  });
  doc.drawStyledTable(
    [
      { header: 'Track', width: 42, bold: true },
      { header: 'Track Title', width: 108 },
      { header: 'Track Chair(s)', width: 76 },
      { header: 'Submissions', width: 74 },
      { header: 'Submission Status', width: 90 },
      { header: 'Reviews', width: 97 }
    ],
    trackRows,
    { fontSize: 7.5, headerFontSize: 7.8, lineHeight: 9.8, padX: 4, padY: 4, emptyText: 'No tracks included.' }
  );

  if (doc.currentY < 300) doc.newPage();
  doc.addSectionHeading(`CONSOLIDATED SUBMITTED PAPERS (${(consolidated.papers || []).length})`, [0.1, 0.28, 0.52], [0.75, 0.8, 0.88], 10.5);
  const paperRows = (consolidated.papers || []).map(p => {
    const revSummary = (p.reviewers || []).length
      ? p.reviewers.map(r => `${r.name || r.username} [${r.completed ? 'Done' : (r.declined ? 'Declined' : 'Pending')}]`).join('; ')
      : 'None assigned';
    return [
      p.trackNo ? `T${p.trackNo}: ${p.trackTitle}` : (p.trackTitle || ''),
      `${p.id}\n${fmtReportDate(p.createdAt)}`,
      p.title || 'Untitled',
      [p.authorName || 'Author', p.authorEmail || ''].filter(Boolean).join('\n'),
      `${p.statusLabel || p.status}\n${p.hasFullPaper ? 'Full: Yes' : 'Full: No'}`,
      revSummary
    ];
  });
  doc.drawStyledTable(
    [
      { header: 'Track', width: 78 },
      { header: 'ID & Date', width: 64, bold: true },
      { header: 'Paper Title', width: 108 },
      { header: 'Author', width: 92 },
      { header: 'Status', width: 66 },
      { header: 'Reviewers', width: 79 }
    ],
    paperRows,
    { fontSize: 7.5, lineHeight: 9.8, padX: 4, padY: 4, emptyText: 'No papers match the selected criteria.' }
  );

  doc.addSectionHeading(`CONSOLIDATED AUTHORS DIRECTORY (${(consolidated.authors || []).length})`, [0.1, 0.28, 0.52], [0.75, 0.8, 0.88], 10.5);
  const authorRows = (consolidated.authors || []).map((a, idx) => [
    String(idx + 1),
    (a.trackLabels || []).join('; ') || '-',
    a.name || 'N/A',
    a.email || 'N/A',
    (a.paperIds || []).join(', ') || '-'
  ]);
  doc.drawStyledTable(
    [
      { header: '#', width: 24 },
      { header: 'Track(s)', width: 130 },
      { header: 'Author Name', width: 105, bold: true },
      { header: 'Email Address', width: 135 },
      { header: 'Paper ID(s)', width: 93 }
    ],
    authorRows,
    { fontSize: 7.8, lineHeight: 10, padX: 4, padY: 4, emptyText: 'No authors match the selected criteria.' }
  );

  doc.addSectionHeading(`CONSOLIDATED REVIEWERS WORKLOAD (${(consolidated.reviewers || []).length})`, [0.1, 0.28, 0.52], [0.75, 0.8, 0.88], 10.5);
  const revRows = (consolidated.reviewers || []).map(r => [
    (r.trackLabels || []).join('; ') || '-',
    `${r.name || r.username} (@${r.username})`,
    [r.affiliation, r.department].filter(Boolean).join(' - ') || 'N/A',
    String(r.assignedCount ?? 0),
    String(r.completedReviews ?? 0),
    String(r.pendingReviews ?? 0)
  ]);
  doc.drawStyledTable(
    [
      { header: 'Track(s)', width: 122 },
      { header: 'Reviewer', width: 112, bold: true },
      { header: 'Affiliation / Dept', width: 97 },
      { header: 'Assigned', width: 50 },
      { header: 'Completed', width: 56 },
      { header: 'Pending', width: 50 }
    ],
    revRows,
    { fontSize: 7.8, headerFontSize: 7.5, lineHeight: 10, padX: 4, padY: 4, emptyText: 'No reviewers match the selected criteria.' }
  );

  return doc.build();
}

module.exports = {
  generateBlindPdf,
  generateTrackReportPdf,
  generateConsolidatedReportPdf,
  escapePdf,
  wrapText,
  redactAuthorInfo
};

