// Conference facts the API depends on. Taken from the SITED 2027 Instructions to Authors and Scope documents.

const { getActiveTracks } = require('./tracks');
const { getSiteContent } = require('./siteContent');

const PAPER_TYPES = ['Original Research', 'Review'];
const FORMATS = ['Oral', 'Poster'];
const MODES = ['In person', 'Online'];

// Fee per paper, keyed by `${region}-${student ? 'student' : 'author'}`.
const DEFAULT_FEES = {
  'local-author': { label: 'Local author', amount: 'PKR 5,000' },
  'local-student': { label: 'Local student', amount: 'PKR 2,000' },
  'international-author': { label: 'International author', amount: 'US $150' },
  'international-student': { label: 'International student', amount: 'US $100' }
};

// step = position on the author's 5-step progress bar.
const STATUS = {
  abstract_review: { label: 'Abstract being screened', step: 1, tone: 'info' },
  abstract_declined: { label: 'Abstract not accepted', step: 1, tone: 'bad', closed: true },
  full_paper_due: { label: 'Abstract accepted, full paper due', step: 2, tone: 'warn' },
  under_review: { label: 'Full paper in peer review', step: 3, tone: 'info' },
  minor_revision: { label: 'Minor revision requested', step: 3, tone: 'warn' },
  major_revision: { label: 'Major revision requested', step: 3, tone: 'warn' },
  rejected: { label: 'Paper not accepted', step: 3, tone: 'bad', closed: true },
  accepted: { label: 'Accepted, camera-ready due', step: 4, tone: 'ok' },
  camera_ready_track_check: { label: 'Camera-ready track verification', step: 4, tone: 'info' },
  camera_ready_admin_check: { label: 'Camera-ready admin check', step: 4, tone: 'info' },
  camera_ready_check: { label: 'Camera-ready being checked', step: 4, tone: 'info' },
  confirmed: { label: 'Confirmed for the proceedings', step: 5, tone: 'ok', closed: true, terminal: true }
};

const DECISIONS = { accept: 'accepted', minor: 'minor_revision', major: 'major_revision', reject: 'rejected' };

const CRITERIA = [
  { key: 'originality', label: 'Originality' },
  { key: 'quality', label: 'Technical quality' },
  { key: 'clarity', label: 'Clarity' },
  { key: 'relevance', label: 'Relevance to the themes' },
  { key: 'significance', label: 'Significance' }
];

const RECOMMENDATIONS = ['Accept', 'Minor revision', 'Major revision', 'Reject'];

module.exports = {
  get THEMES() {
    return getActiveTracks().map(t => t.title);
  },
  get FEES() {
    try {
      return getSiteContent().fees?.categories || DEFAULT_FEES;
    } catch {
      return DEFAULT_FEES;
    }
  },
  PAPER_TYPES, FORMATS, MODES, STATUS, DECISIONS, CRITERIA, RECOMMENDATIONS,
  MIN_REVIEWS: 2,
  MAX_PAPERS_PER_PRESENTER: 2
};
