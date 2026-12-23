// Zero-dependency OpenXML (.xlsx) workbook generator built on adm-zip.
// Changes: Added consolidated summary, track-wise breakdown, per-track individual worksheets (up to 30 tracks), and spreadsheet formula-injection neutralization (safeExcelText).

const AdmZip = require('adm-zip');
const conferenceSettings = require('./conferenceSettings');

function xmlEscape(val) {
  return String(val ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Neutralize spreadsheet formula injection (=, +, -, @, tab, CR) on untrusted text cells
function safeExcelText(val) {
  const s = String(val ?? '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
  if (/^[=+\-@\t\r]/.test(s)) return `'${s}`;
  return s;
}

function colLetter(colIdxZeroBased) {
  let n = colIdxZeroBased + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function buildWorksheetXml(rows, { colWidths = [], headerRows = new Set([0]) } = {}) {
  const colsXml = colWidths.length
    ? `<cols>${colWidths.map((w, idx) => `<col min="${idx + 1}" max="${idx + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
    : '';

  const rowsXml = rows.map((row, rIdx) => {
    const isHdr = headerRows.has(rIdx);
    const cellsXml = (row || []).map((cellVal, cIdx) => {
      const ref = `${colLetter(cIdx)}${rIdx + 1}`;
      if (typeof cellVal === 'number' && Number.isFinite(cellVal)) {
        const styleId = isHdr ? 1 : 2;
        return `<c r="${ref}" s="${styleId}"><v>${cellVal}</v></c>`;
      }
      const styleId = isHdr ? 1 : 2;
      const text = safeExcelText(cellVal);
      return `<c r="${ref}" t="inlineStr" s="${styleId}"><is><t xml:space="preserve">${xmlEscape(text)}</t></is></c>`;
    }).join('');
    return `<row r="${rIdx + 1}">${cellsXml}</row>`;
  }).join('');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  ${colsXml}
  <sheetData>${rowsXml}</sheetData>
</worksheet>`;
}

function buildXlsxBuffer(sheets) {
  const zip = new AdmZip();

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${sheets.map((_, idx) => `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('\n  ')}
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${sheets.map((sh, idx) => `<sheet name="${xmlEscape(sh.name.slice(0, 31))}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`).join('\n    ')}
  </sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${sheets.map((_, idx) => `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`).join('\n  ')}
  <Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  // Style 0: default; Style 1: bold white text on navy fill; Style 2: wrapped top-aligned normal text with thin border
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="10"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF123D73"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border/>
    <border><left style="thin"><color rgb="FFD1D5DB"/></left><right style="thin"><color rgb="FFD1D5DB"/></right><top style="thin"><color rgb="FFD1D5DB"/></top><bottom style="thin"><color rgb="FFD1D5DB"/></bottom></border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="3">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
  </cellXfs>
</styleSheet>`;

  zip.addFile('[Content_Types].xml', Buffer.from(contentTypesXml, 'utf8'));
  zip.addFile('_rels/.rels', Buffer.from(rootRelsXml, 'utf8'));
  zip.addFile('xl/workbook.xml', Buffer.from(workbookXml, 'utf8'));
  zip.addFile('xl/_rels/workbook.xml.rels', Buffer.from(workbookRelsXml, 'utf8'));
  zip.addFile('xl/styles.xml', Buffer.from(stylesXml, 'utf8'));

  sheets.forEach((sh, idx) => {
    const wsXml = buildWorksheetXml(sh.rows, { colWidths: sh.colWidths, headerRows: sh.headerRows });
    zip.addFile(`xl/worksheets/sheet${idx + 1}.xml`, Buffer.from(wsXml, 'utf8'));
  });

  return zip.toBuffer();
}

function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toISOString().slice(0, 10);
}

/**
 * Generate an Excel (.xlsx) workbook Buffer for either a consolidated multi-track report
 * or a single-track report.
 */
function generateTrackReportXlsx(reportOrConsolidated) {
  const settings = conferenceSettings.getSettings();
  const confName = settings.conferenceName || 'SITED 2027';

  // Normalize single-track report into the consolidated shape
  const isSingleTrack = Boolean(reportOrConsolidated && reportOrConsolidated.trackId && !Array.isArray(reportOrConsolidated.tracks));
  const trackLabelSingle = isSingleTrack
    ? (reportOrConsolidated.trackNo ? `Track ${reportOrConsolidated.trackNo}: ${reportOrConsolidated.trackTitle}` : reportOrConsolidated.trackTitle)
    : '';
  const consolidated = isSingleTrack
    ? {
        scope: 'single',
        generatedBy: reportOrConsolidated.chairName || 'Conference Admin',
        appliedFilters: {},
        stats: {
          totalTracks: 1,
          sharedTracks: reportOrConsolidated.isShared ? 1 : 0,
          ...reportOrConsolidated.stats
        },
        tracks: [{ ...reportOrConsolidated, trackLabel: trackLabelSingle }],
        papers: (reportOrConsolidated.papers || []).map(p => ({
          ...p,
          trackId: reportOrConsolidated.trackId,
          trackNo: reportOrConsolidated.trackNo,
          trackTitle: reportOrConsolidated.trackTitle,
          trackLabel: trackLabelSingle
        })),
        authors: (reportOrConsolidated.authors || []).map(a => ({
          ...a,
          trackIds: [reportOrConsolidated.trackId],
          trackLabels: [trackLabelSingle]
        })),
        reviewers: (reportOrConsolidated.reviewers || []).map(r => ({
          ...r,
          trackIds: [reportOrConsolidated.trackId],
          trackLabels: [trackLabelSingle]
        })),
        generatedAt: reportOrConsolidated.generatedAt || new Date().toISOString()
      }
    : reportOrConsolidated;

  const st = consolidated.stats || {};
  const filters = consolidated.appliedFilters || {};
  const filterDesc = [
    filters.status ? `Status=${filters.status}` : '',
    filters.reviewerStatus ? `ReviewerStatus=${filters.reviewerStatus}` : '',
    filters.hasFullPaper !== '' && filters.hasFullPaper !== undefined ? `FullPaper=${filters.hasFullPaper}` : '',
    filters.q ? `Search="${filters.q}"` : ''
  ].filter(Boolean).join('; ') || 'None (All records)';

  // Sheet 1: Executive Summary + Track-by-Track Breakdown
  const summaryRows = [
    [`${confName} — Track Submissions & Review Report`, ''],
    ['Generated At', fmtDate(consolidated.generatedAt)],
    ['Generated By', consolidated.generatedBy || 'Portal'],
    ['Scope', consolidated.scope === 'all' ? 'All Conference Tracks' : (consolidated.scope === 'assigned' ? 'Assigned Tracks (Consolidated)' : (trackLabelSingle || 'Filtered Tracks'))],
    ['Applied Filters', filterDesc],
    ['', ''],
    ['Consolidated Metric', 'Count'],
    ['Included Tracks', Number(st.totalTracks ?? 0)],
    ['Shared Tracks', Number(st.sharedTracks ?? 0)],
    ['Unique Authors (Deduplicated)', Number(st.totalAuthors ?? 0)],
    ['Total Papers', Number(st.totalPapers ?? 0)],
    ['Abstracts', Number(st.totalAbstracts ?? 0)],
    ['Full Papers Uploaded', Number(st.totalFullPapers ?? 0)],
    ['Pending / Awaiting Action', Number(st.pendingPapers ?? 0)],
    ['Under Review', Number(st.underReviewPapers ?? 0)],
    ['Approved / Accepted', Number(st.approvedPapers ?? 0)],
    ['Rejected / Declined', Number(st.rejectedPapers ?? 0)],
    ['Assigned Reviewers (Deduplicated)', Number(st.totalReviewers ?? 0)],
    ['Completed Reviews', Number(st.completedReviews ?? 0)],
    ['Pending Reviews', Number(st.pendingReviews ?? 0)],
    ['', ''],
    [
      'Track No', 'Track Title', 'Track Chair(s)', 'Authors', 'Papers', 'Full Papers',
      'Pending', 'Under Review', 'Accepted', 'Rejected', 'Reviewers', 'Completed Reviews', 'Pending Reviews', 'Share Status'
    ]
  ];

  const trackBreakdownHeaderRow = summaryRows.length - 1;
  for (const tr of (consolidated.tracks || [])) {
    const ts = tr.stats || {};
    summaryRows.push([
      tr.trackNo || '',
      tr.trackTitle || '',
      tr.chairName || 'Unassigned',
      Number(ts.totalAuthors ?? 0),
      Number(ts.totalPapers ?? 0),
      Number(ts.totalFullPapers ?? 0),
      Number(ts.pendingPapers ?? 0),
      Number(ts.underReviewPapers ?? 0),
      Number(ts.approvedPapers ?? 0),
      Number(ts.rejectedPapers ?? 0),
      Number(ts.totalReviewers ?? 0),
      Number(ts.completedReviews ?? 0),
      Number(ts.pendingReviews ?? 0),
      tr.share ? `Shared (${tr.share.shareCount || 1}x)` : 'Not Shared'
    ]);
  }

  // Sheet 2: Submitted Papers (Track-wise columns included)
  const paperRows = [[
    'Track No', 'Track Title', 'Paper ID', 'Paper Title', 'Paper Type', 'Format', 'Mode',
    'Corresponding Author', 'Author Email', 'Country', 'Submitted Date', 'Status',
    'Full Paper Uploaded', 'Assigned Reviewers', 'Completed Reviews', 'Pending Reviews',
    'Track Chair Recommendation', 'Final Decision'
  ]];
  for (const p of (consolidated.papers || [])) {
    const revTxt = (p.reviewers || []).length
      ? p.reviewers.map(r => `${r.name || r.username} (${r.completed ? 'Completed' : (r.declined ? 'Declined' : 'Pending')})`).join('; ')
      : 'None assigned';
    paperRows.push([
      p.trackNo || '',
      p.trackTitle || p.theme || '',
      p.id || '',
      p.title || '',
      p.paperType || '',
      p.format || '',
      p.mode || '',
      p.authorName || '',
      p.authorEmail || '',
      p.country || '',
      fmtDate(p.createdAt),
      p.statusLabel || p.status || '',
      p.hasFullPaper ? 'Yes' : 'No',
      revTxt,
      Number(p.completedReviewsCount ?? 0),
      Number(p.pendingReviewsCount ?? 0),
      p.trackChairRecommendation || '',
      p.finalDecision || ''
    ]);
  }

  // Sheet 3: Authors Directory
  const authorRows = [[
    'Track(s)', 'Author Name', 'Email', 'Role(s)', 'Affiliation', 'Country', 'Paper Count', 'Paper ID(s)'
  ]];
  for (const a of (consolidated.authors || [])) {
    authorRows.push([
      (a.trackLabels || []).join('; '),
      a.name || '',
      a.email || '',
      (a.roles || []).join(', '),
      a.affiliation || '',
      a.country || '',
      Number(a.paperCount ?? (a.paperIds || []).length),
      (a.paperIds || []).join(', ')
    ]);
  }

  // Sheet 4: Reviewers Workload
  const reviewerRows = [[
    'Track(s)', 'Reviewer Name', 'Username', 'Email', 'Affiliation / Department',
    'Assigned Papers', 'Completed Reviews', 'Pending Reviews'
  ]];
  for (const r of (consolidated.reviewers || [])) {
    reviewerRows.push([
      (r.trackLabels || []).join('; '),
      r.name || r.username || '',
      r.username || '',
      r.email || '',
      [r.affiliation, r.department].filter(Boolean).join(' - '),
      Number(r.assignedCount ?? 0),
      Number(r.completedReviews ?? 0),
      Number(r.pendingReviews ?? 0)
    ]);
  }

  const sheets = [
    {
      name: 'Executive Summary',
      rows: summaryRows,
      headerRows: new Set([0, 6, trackBreakdownHeaderRow]),
      colWidths: [12, 38, 26, 12, 12, 14, 12, 14, 12, 12, 12, 16, 16, 16]
    },
    {
      name: 'Submitted Papers',
      rows: paperRows,
      headerRows: new Set([0]),
      colWidths: [10, 34, 16, 40, 18, 12, 12, 24, 28, 14, 14, 24, 16, 36, 14, 14, 22, 18]
    },
    {
      name: 'Authors Directory',
      rows: authorRows,
      headerRows: new Set([0]),
      colWidths: [36, 26, 30, 22, 30, 14, 12, 26]
    },
    {
      name: 'Reviewers Workload',
      rows: reviewerRows,
      headerRows: new Set([0]),
      colWidths: [36, 26, 18, 28, 30, 14, 16, 16]
    }
  ];

  // Add separate per-track worksheets when exporting multi-track reports (within practical Excel tab limit)
  const tracksList = consolidated.tracks || [];
  if (tracksList.length > 1 && tracksList.length <= 30) {
    const usedSheetNames = new Set(sheets.map(s => s.name.toLowerCase()));
    const makeUniqueSheetName = (tr, idx) => {
      const prefix = tr.trackNo ? `T${String(tr.trackNo).replace(/[^a-zA-Z0-9_-]/g, '')}` : `T${idx + 1}`;
      const cleanTitle = String(tr.trackTitle || tr.trackId || 'Track')
        .replace(/[:\\/?*\[\]]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      let candidate = `${prefix} ${cleanTitle}`.slice(0, 31).trim();
      let suffix = 1;
      while (usedSheetNames.has(candidate.toLowerCase())) {
        const tag = `_${suffix++}`;
        candidate = `${prefix} ${cleanTitle}`.slice(0, 31 - tag.length).trim() + tag;
      }
      usedSheetNames.add(candidate.toLowerCase());
      return candidate;
    };

    tracksList.forEach((tr, idx) => {
      const ts = tr.stats || {};
      const sheetTitle = makeUniqueSheetName(tr, idx);
      const trackHeader = tr.trackNo ? `Track ${tr.trackNo}: ${tr.trackTitle}` : (tr.trackTitle || tr.trackId);
      const trRows = [
        [trackHeader, ''],
        ['Track Chair(s)', tr.chairName || 'Unassigned'],
        ['Total Authors', Number(ts.totalAuthors ?? 0)],
        ['Total Submissions', Number(ts.totalPapers ?? 0)],
        ['Full Papers Uploaded', Number(ts.totalFullPapers ?? 0)],
        ['Pending Submissions', Number(ts.pendingPapers ?? 0)],
        ['Under Review Papers', Number(ts.underReviewPapers ?? 0)],
        ['Accepted Papers', Number(ts.approvedPapers ?? 0)],
        ['Rejected Papers', Number(ts.rejectedPapers ?? 0)],
        ['Assigned Reviewers', Number(ts.totalReviewers ?? 0)],
        ['Completed / Pending Reviews', `${ts.completedReviews ?? 0} / ${ts.pendingReviews ?? 0}`],
        ['', ''],
        ['Paper ID', 'Paper Title', 'Paper Type', 'Corresponding Author', 'Author Email', 'Submitted Date', 'Status', 'Full Paper', 'Assigned Reviewers', 'Completed Reviews', 'Pending Reviews']
      ];
      const papersHdrRow = trRows.length - 1;
      const trPapers = (tr.papers && tr.papers.length) ? tr.papers : (consolidated.papers || []).filter(p => p.trackId === tr.trackId);
      for (const p of trPapers) {
        const revTxt = (p.reviewers || []).length
          ? p.reviewers.map(r => `${r.name || r.username} (${r.completed ? 'Completed' : (r.declined ? 'Declined' : 'Pending')})`).join('; ')
          : 'None assigned';
        trRows.push([
          p.id || '',
          p.title || '',
          p.paperType || '',
          p.authorName || '',
          p.authorEmail || '',
          fmtDate(p.createdAt),
          p.statusLabel || p.status || '',
          p.hasFullPaper ? 'Yes' : 'No',
          revTxt,
          Number(p.completedReviewsCount ?? 0),
          Number(p.pendingReviewsCount ?? 0)
        ]);
      }
      if (!trPapers.length) {
        trRows.push(['—', 'No submissions recorded in this track yet.', '', '', '', '', '', '', '', 0, 0]);
      }
      sheets.push({
        name: sheetTitle,
        rows: trRows,
        headerRows: new Set([0, papersHdrRow]),
        colWidths: [16, 40, 18, 24, 28, 14, 22, 12, 34, 14, 14]
      });
    });
  }

  return buildXlsxBuffer(sheets);
}

module.exports = {
  generateTrackReportXlsx,
  safeExcelText
};
