const crypto = require('crypto');

const ACADEMIC_WORDS = [
  'novel', 'framework', 'deep', 'learning', 'optimization', 'distributed', 'sensor',
  'networks', 'sustainable', 'infrastructure', 'energy', 'efficiency', 'empirical',
  'evaluation', 'methodology', 'validation', 'architecture', 'resilience', 'adaptive',
  'control', 'stochastic', 'modeling', 'experimental', 'analysis', 'scalability',
  'performance', 'benchmark', 'predictive', 'algorithms', 'simulation', 'intelligent',
  'systems', 'heterogeneous', 'computation', 'robustness', 'convergence', 'statistical',
  'correlation', 'deployment', 'measurement', 'throughput', 'latency', 'cyber-physical',
  'automation', 'decision-making', 'probabilistic', 'heuristics', 'optimization-driven',
  'multi-agent', 'cooperative', 'transmission', 'decentralized', 'monitoring'
];

function generateWords(count, prefix = null) {
  if (prefix) {
    return Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`).join(' ');
  }
  const result = [];
  for (let i = 0; i < count; i++) {
    result.push(ACADEMIC_WORDS[i % ACADEMIC_WORDS.length]);
  }
  return result.join(' ');
}

function generateAbstract(count = 250) {
  return generateWords(count);
}

function generateTitle(count = 10) {
  return generateWords(count);
}

const samplePdfBuffer = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n' +
  '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n' +
  '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n' +
  'xref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n' +
  'trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n190\n%%EOF'
);

const sampleDocxBuffer = Buffer.from('504b0304140000000800', 'hex');

const sampleKeywords = [
  'Artificial Intelligence',
  'Machine Learning',
  'Optimization Algorithms',
  'Sustainable Computing'
];

const sampleSubmissionFields = {
  title: 'Autonomous Multi-Agent Energy Management and Adaptive Load Balancing for Smart Microgrids',
  abstract: generateAbstract(220),
  keywords: sampleKeywords.join('; '),
  theme: '1. Artificial Intelligence, Computing & Digital Technologies',
  paperType: 'Original research',
  format: 'Oral',
  mode: 'In person',
  authors: 'Dr. Bilal Ahmed (PTUT Lahore, Pakistan); Dr. Zaigham Mushtaq (PTUT Lahore, Pakistan)',
  country: 'Pakistan',
  contactName: 'Dr. Bilal Ahmed',
  contactEmail: 'author@ptut.edu.pk',
  presenterName: 'Dr. Bilal Ahmed',
  presenterEmail: 'author@ptut.edu.pk',
  differentPresenter: 'no',
  region: 'local',
  student: 'no',
  originality: 'yes',
  policies: 'yes'
};

function createUniqueAuthor(index = 1) {
  const rand = crypto.randomBytes(3).toString('hex');
  return {
    username: `author_${rand}_${index}`,
    email: `author_${rand}_${index}@ptut.edu.pk`,
    password: `pass-${rand}-${index}`,
    name: `Author Test User ${index}`,
    affiliation: 'Punjab Tianjin University of Technology',
    department: 'Computer Science',
    country: 'Pakistan'
  };
}

module.exports = {
  generateWords,
  generateAbstract,
  generateTitle,
  samplePdfBuffer,
  sampleDocxBuffer,
  sampleKeywords,
  sampleSubmissionFields,
  createUniqueAuthor
};
