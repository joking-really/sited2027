// Fills the portal with fictional demo submissions at every stage, for demos and testing.
// Usage: npm run seed            (only if there are no submissions yet)
//        npm run seed -- --force (replaces all submissions with demo data)
const fs = require('fs');
const path = require('path');

try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch { /* defaults are fine */ }

const store = require('../lib/store');
const { UPLOAD_DIR } = require('../lib/upload');
const C = require('../lib/conference');

if (store.all().length && !process.argv.includes('--force')) {
  console.log('There are already submissions. Run "npm run seed -- --force" to replace them with demo data.');
  process.exit(1);
}

for (const name of fs.readdirSync(UPLOAD_DIR)) if (name.startsWith('demo-')) fs.rmSync(path.join(UPLOAD_DIR, name));

const TEMPLATES = path.join(__dirname, '..', 'public', 'downloads');
const daysAgo = n => new Date(Date.now() - n * 86400000).toISOString();
let fileNo = 0;

// Smallest valid one-page PDF, so reviewers have something to download.
function tinyPdf(lines) {
  const content = `BT /F1 13 Tf 72 780 Td 20 TL ${lines.map(l => `(${l.replace(/[\\()]/g, '\\$&')}) '`).join(' ')} ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`
  ];
  let out = '%PDF-1.4\n';
  const offsets = objects.map((obj, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${obj}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

function file(kind, round, originalName, s, at) {
  const ext = path.extname(originalName);
  const storedName = `demo-${String(++fileNo).padStart(3, '0')}${ext}`;
  const target = path.join(UPLOAD_DIR, storedName);
  if (ext === '.docx') fs.copyFileSync(path.join(TEMPLATES, kind === 'abstract' ? 'CITED2027_Abstract_Template.docx' : 'CITED2027_Full_Paper_Template.docx'), target);
  else fs.writeFileSync(target, tinyPdf(['CITED 2027 - demo file', s.id, s.title.slice(0, 70), `${kind} (version ${round})`]));
  return { kind, round, originalName, storedName, size: fs.statSync(target).size, uploadedAt: at };
}

function review(reviewer, slot, round, scores, recommendation, comments, confidential, at) {
  const values = Object.values(scores);
  return { reviewer, slot, round, scores, average: Math.round((values.reduce((a, v) => a + v, 0) / values.length) * 10) / 10, recommendation, comments, confidential, at };
}

const PEOPLE = [
  { name: 'Bilal Ahmed', email: 'bilal.ahmed@example.edu.pk', country: 'Pakistan', region: 'local', student: false, aff: 'Department of Civil Engineering Technology, Example University, Lahore, Pakistan' },
  { name: 'Fatima Noor', email: 'fatima.noor@example.edu.pk', country: 'Pakistan', region: 'local', student: true, aff: 'Department of Education, Example University, Lahore, Pakistan' },
  { name: 'Sana Iqbal', email: 'sana.iqbal@example.edu.pk', country: 'Pakistan', region: 'local', student: false, aff: 'Department of Energy Engineering Technology, Example University, Faisalabad, Pakistan' },
  { name: 'Omar Farooq', email: 'omar.farooq@example.edu.pk', country: 'Pakistan', region: 'local', student: false, aff: 'Department of Computer Science, Example University, Islamabad, Pakistan' },
  { name: 'Mei Lin', email: 'mei.lin@example.edu.cn', country: 'China', region: 'international', student: false, aff: 'School of Textile Science, Example University, Tianjin, China' },
  { name: 'Daniel Okafor', email: 'daniel.okafor@example.edu.ng', country: 'Nigeria', region: 'international', student: true, aff: 'Department of Electrical Engineering, Example University, Lagos, Nigeria' },
  { name: 'Ayesha Khan', email: 'ayesha.khan@example.com.pk', country: 'Pakistan', region: 'local', student: false, aff: 'Example Business School, Lahore, Pakistan' }
];

const PAPERS = [
  {
    title: 'Using BIM Clash Detection to Reduce Rework on Mid-Rise Housing Projects in Lahore',
    theme: 4, type: 'Applied study', format: 'Oral', mode: 'In person',
    keywords: ['BIM', 'clash detection', 'rework', 'housing', 'construction management'],
    abstract: 'Rework is one of the largest hidden costs on residential construction sites in Pakistan, yet few contractors measure it. This study tracks four mid-rise housing projects in Lahore over eighteen months, two delivered with federated BIM models and weekly clash detection, and two delivered from conventional 2D drawings. We logged every rework event, its cause and its cost. Projects using clash detection recorded 41% fewer rework events and 29% lower rework cost, with the largest gains in mechanical and plumbing coordination. The extra modelling effort was recovered within the first three floors. We close with a low-cost adoption path for small contractors.'
  },
  {
    title: 'Teaching Circuit Theory with Low-Cost Simulators in Government Technical Colleges',
    theme: 9, type: 'Design or education practice', format: 'Poster', mode: 'In person',
    keywords: ['TVET', 'simulation', 'electronics education', 'blended learning'],
    abstract: 'Many government technical colleges in Punjab teach circuit theory without enough lab equipment, so students meet real circuits late and lose confidence. We redesigned a first-year module around free browser-based circuit simulators, paired with short weekly bench sessions. Across three colleges and 212 students, pass rates rose from 58% to 74%, and students reported higher confidence in fault finding. Teachers needed about six hours of training. We share the lesson plans and discuss what changed in the classroom.'
  },
  {
    title: 'Solar-Assisted Evaporative Cooling for Public School Classrooms in Hot Semi-Arid Climates',
    theme: 6, type: 'Original research', format: 'Oral', mode: 'In person',
    keywords: ['solar cooling', 'evaporative cooling', 'thermal comfort', 'schools', 'energy'],
    abstract: 'Summer classroom temperatures in central Punjab regularly pass 40 degrees Celsius, cutting learning time. We built and monitored a solar-powered two-stage evaporative cooling unit in two public school classrooms in Faisalabad for one summer term. Indoor operative temperature fell by an average of 7.8 degrees compared with matched control rooms, using under 1.2 kWh per classroom per day from a 1.5 kW rooftop array. Water use averaged 38 litres per day. We report comfort surveys, costs and maintenance lessons.'
  },
  {
    title: 'Lightweight Crop Disease Detection on Low-Cost Smartphones for Smallholder Farmers',
    theme: 0, type: 'Original research', format: 'Oral', mode: 'Online',
    keywords: ['deep learning', 'edge AI', 'crop disease', 'mobile', 'agriculture'],
    abstract: 'Smallholder farmers often lose a season before a crop disease is identified. We trained a compressed convolutional network to recognise eleven common wheat and cotton diseases from leaf photos, and quantised it to run offline on phones costing under US $100. On a held-out field dataset of 4,300 images the model reached 91.4% accuracy, with inference under 300 ms. A two-month pilot with 60 farmers showed that most could use the app without help after one demonstration.'
  },
  {
    title: 'Washable Printed Temperature Sensors on Cotton for Hospital Workwear',
    theme: 7, type: 'Applied study', format: 'Oral', mode: 'Online',
    keywords: ['smart textiles', 'printed sensors', 'healthcare', 'cotton'],
    abstract: 'Wearable temperature monitoring for hospital staff is usually done with rigid devices that are uncomfortable on long shifts. We screen-printed carbon-based temperature sensors directly onto cotton twill and encapsulated them with a thin silicone layer. The sensors kept a linear response between 25 and 45 degrees Celsius with less than 3% drift after 30 domestic wash cycles. We describe the print process, the wash testing and early wear trials.'
  },
  {
    title: 'Fault Location on Rural Distribution Feeders Using Low-Cost Synchronised Sensors',
    theme: 1, type: 'Original research', format: 'Oral', mode: 'Online',
    keywords: ['distribution networks', 'fault location', 'sensors', 'smart grid'],
    abstract: 'Long rural feeders in West Africa can take crews a full day to patrol after a fault. We deployed twelve low-cost GPS-synchronised current sensors on a 64 km feeder and used travelling-wave arrival times to estimate fault position. Over six months the method located 23 real faults with a median error of 410 metres, cutting average patrol time by more than half. Each sensor cost about US $85 to build.'
  },
  {
    title: 'What Keeps Women-Led Tech Start-ups Going After Year Two? Evidence from Lahore',
    theme: 8, type: 'Case study', format: 'Oral', mode: 'In person',
    keywords: ['entrepreneurship', 'start-ups', 'women founders', 'incubation', 'Pakistan'],
    abstract: 'Many incubated start-ups in Pakistan close within two years. We followed 18 women-led technology start-ups from three Lahore incubators through interviews and financial records. The firms that survived past year two shared three traits: an early paying customer from industry, a mentor with sector experience, and a co-founder handling finance. Access to grant funding alone did not predict survival. We suggest practical changes to incubation programmes.'
  }
];

const STAGES = ['abstract_review', 'full_paper_due', 'under_review', 'under_review', 'minor_revision', 'camera_ready_check', 'confirmed'];

const list = PAPERS.map((p, i) => {
  const person = PEOPLE[i];
  const status = STAGES[i];
  const t0 = 24 - i * 3;
  const s = {
    id: `CITED27-${String(i + 1).padStart(4, '0')}`,
    title: p.title,
    abstract: p.abstract,
    keywords: p.keywords,
    theme: C.THEMES[p.theme],
    paperType: p.type,
    format: p.format,
    mode: p.mode,
    authors: `${person.name}, ${person.aff}\nCo-author Name, ${person.aff}`,
    country: person.country,
    region: person.region,
    student: person.student,
    contact: { name: person.name, email: person.email, phone: '' },
    presenter: { name: person.name, email: person.email, phone: '' },
    status,
    round: 0,
    fee: { category: `${person.region}-${person.student ? 'student' : 'author'}`, status: 'unpaid' },
    reviewers: [],
    reviews: [],
    decisions: [],
    files: [],
    history: [],
    createdAt: daysAgo(t0),
    updatedAt: daysAgo(1)
  };
  const surname = person.name.split(' ').pop();
  const no = p.theme + 1;
  s.files.push(file('abstract', 0, `${no}_${surname}_Abstract.docx`, s, daysAgo(t0)));
  s.history.push({ at: daysAgo(t0), text: 'Abstract received.' });
  if (status === 'abstract_review') return s;

  s.decisions.push({ round: 0, decision: 'accept', note: '', at: daysAgo(t0 - 2) });
  s.history.push({ at: daysAgo(t0 - 2), text: 'Abstract accepted. Full paper due 31 January 2027.' });
  if (status === 'full_paper_due') {
    s.reviewers = ['reviewer1', 'reviewer3'];
    return s;
  }

  s.round = 1;
  s.reviewers = ['reviewer1', 'reviewer2'];
  s.files.push(file('paper-docx', 1, `${no}_${surname}_FullPaper.docx`, s, daysAgo(t0 - 4)), file('paper-pdf', 1, `${no}_${surname}_FullPaper.pdf`, s, daysAgo(t0 - 4)));
  s.history.push({ at: daysAgo(t0 - 4), text: 'Full paper received and sent for review.' });

  const r1 = review('reviewer1', 1, 1, { originality: 8, quality: 7, clarity: 8, relevance: 9, significance: 8 }, i === 4 ? 'Minor revision' : 'Accept',
    'The problem is well motivated and the field data is convincing. Please state the measurement uncertainty in the results section and add one or two recent studies from the region to the literature review.',
    'Solid paper.', daysAgo(t0 - 7));
  const r2 = review('reviewer2', 2, 1, { originality: 7, quality: 8, clarity: 7, relevance: 8, significance: 7 }, i === 4 ? 'Minor revision' : 'Accept',
    'Clear method and useful results. Figure 3 is hard to read in black and white, and the conclusion should be more explicit about the limitations of a single-site study.',
    '', daysAgo(t0 - 8));

  if (i === 2) { s.reviews.push(r1, r2); return s; }      // ready for a decision
  if (i === 3) { s.reviews.push(r1); return s; }          // reviewer2 still to review

  s.reviews.push(r1, r2);
  if (status === 'minor_revision') {
    s.decisions.push({ round: 1, decision: 'minor', note: 'Both reviewers liked the paper. Please address the wash-test reporting and the figure quality.', at: daysAgo(t0 - 9) });
    s.history.push({ at: daysAgo(t0 - 9), text: 'Minor revision requested.', note: 'Both reviewers liked the paper. Please address the wash-test reporting and the figure quality.' });
    return s;
  }

  s.decisions.push({ round: 1, decision: 'accept', note: '', at: daysAgo(t0 - 9) });
  s.history.push({ at: daysAgo(t0 - 9), text: 'Paper accepted. Camera-ready files due 27 February 2027.' });
  for (const [kind, name] of [['final-docx', `${no}_${surname}_CameraReady.docx`], ['final-pdf', `${no}_${surname}_CameraReady.pdf`], ['final-response', 'Response_to_reviewers.pdf'], ['copyright', 'Copyright_form_signed.pdf'], ['fee-proof', 'Bank_receipt.pdf']]) {
    s.files.push(file(kind, 1, name, s, daysAgo(t0 - 11)));
  }
  s.fee.status = 'proof_uploaded';
  s.history.push({ at: daysAgo(t0 - 11), text: 'Camera-ready files received.' });
  if (status === 'camera_ready_check') return s;

  s.fee.status = 'verified';
  s.history.push({ at: daysAgo(t0 - 12), text: 'Registration fee verified.' });
  s.history.push({ at: daysAgo(t0 - 12), text: 'Paper confirmed for presentation and proceedings.' });
  return s;
});

store.saveAll(list);
console.log(`Added ${list.length} demo submissions (CITED27-0001 to CITED27-${String(list.length).padStart(4, '0')}).`);
console.log('Track any of them with its ID and the email shown in the dashboard, e.g. CITED27-0005 + mei.lin@example.edu.cn');
