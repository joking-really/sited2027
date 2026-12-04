const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { safeWriteJsonSync } = require('./fsSafe');

function getDataDir() {
  return path.resolve(__dirname, '..', process.env.DATA_DIR || 'data');
}

function getCommitteeFile() {
  return path.join(getDataDir(), 'committee.json');
}

const DEFAULT_COMMITTEE = [
  {
    id: 'cm-patron',
    order: 0,
    featured: true,
    name: 'Prof. Dr. Adeel Akram',
    badge: 'Patron-in-Chief',
    badgeStyle: 'chair',
    role: 'Vice Chancellor, PTUT Lahore',
    department: '',
    trackTitle: '',
    quote: 'Our vision is to foster a culture of academic excellence, research, and innovation by bringing together diverse perspectives and expertise. Through collaboration and knowledge exchange, we aim to contribute meaningfully to technological advancement and sustainable development.',
    credentials: 'Ph.D. in Engineering · Senior Member IEEE · Academic Leader',
    photo: '/images/committee/dr-adeel-akram.jpg',
    email: '',
    active: true
  },
  {
    id: 'cm-01',
    order: 1,
    featured: false,
    name: 'Prof. Dr. Muhammad Usman Rashid',
    badge: 'Conference Chair',
    badgeStyle: 'chair',
    role: 'Dean, Faculty of Civil & Architectural Engineering Technology',
    department: 'PTUT Lahore',
    trackTitle: 'Civil Engineering, Construction & Infrastructure Technologies',
    quote: '',
    credentials: '',
    photo: '/images/committee/dr-usman-rashid.jpg',
    email: 'usman.rashid@ptut.edu.pk',
    active: true
  },
  {
    id: 'cm-02',
    order: 2,
    featured: false,
    name: 'Prof. Dr. Tipu Sultan',
    badge: 'Conference Co-Chair',
    badgeStyle: 'chair',
    role: 'Dean, Faculty of Electrical, Automotive & Mechanical Engineering Technology',
    department: 'PTUT Lahore',
    trackTitle: 'Mechanical, Manufacturing & Industrial Technologies',
    quote: '',
    credentials: '',
    photo: '/images/committee/dr-tipu-sultan.jpg',
    email: 'tipu.sultan@ptut.edu.pk',
    active: true
  },
  {
    id: 'cm-03',
    order: 3,
    featured: false,
    name: 'Dr. Zaigham Mushtaq',
    badge: 'Chair Technical Program Committee (TPC)',
    badgeStyle: 'chair',
    role: 'Associate Professor & Chairperson of Department of Software and Computer Engineering Technology',
    department: 'PTUT Lahore',
    trackTitle: 'Artificial Intelligence, Computing & Digital Technologies',
    quote: '',
    credentials: '',
    photo: '/images/committee/dr-zaigham-mushtaq.jpg',
    email: 'zaigham@ptut.edu.pk',
    active: true
  },
  {
    id: 'cm-04',
    order: 4,
    featured: false,
    name: 'Dr. Nijah Akram',
    badge: 'Conference Secretary',
    badgeStyle: 'chair',
    role: 'Head of Department, Architecture Engineering Technology',
    department: 'PTUT Lahore',
    trackTitle: 'Architecture, Built Environment & Sustainable Design',
    quote: '',
    credentials: '',
    photo: '/images/committee/dr-nijah-akram.png',
    email: 'akram.nijah@ptut.edu.pk',
    active: true
  },
  {
    id: 'cm-05',
    order: 5,
    featured: false,
    name: 'Dr. Hafiz Muhammad Obaid',
    badge: 'Member',
    badgeStyle: 'default',
    role: 'Assistant Professor & Head, Electrical Engineering Technology',
    department: 'PTUT Lahore',
    trackTitle: 'Electrical, Electronics, Automation & Smart Technologies',
    quote: '',
    credentials: '',
    photo: '/images/committee/dr-hafiz-muhammad-obaid.png',
    email: '',
    active: true
  },
  {
    id: 'cm-06',
    order: 6,
    featured: false,
    name: 'Dr. Hafiz Abdul Muqeet',
    badge: 'Member',
    badgeStyle: 'default',
    role: 'Chief Laboratory Instructor, Department of Electrical Engineering Technology',
    department: 'PTUT Lahore',
    trackTitle: 'Energy, Environment & Sustainable Development',
    quote: '',
    credentials: '',
    photo: '/images/committee/dr-hafiz-abdul-mouqeet.jpg',
    email: '',
    active: true
  },
  {
    id: 'cm-07',
    order: 7,
    featured: false,
    name: 'Dr. Usman Ahmed',
    badge: 'Member',
    badgeStyle: 'default',
    role: 'Lecturer, Technology Management',
    department: 'PTUT Lahore',
    trackTitle: 'Textile Engineering, Innovation, Industrial R&D',
    quote: '',
    credentials: '',
    photo: '/images/committee/dr-usman-ahmed.jpg',
    email: '',
    active: true
  },
  {
    id: 'cm-08',
    order: 8,
    featured: false,
    name: 'Dr. Ali Tabraiz',
    badge: 'Member',
    badgeStyle: 'default',
    role: 'Assistant Professor, Faculty of Technology',
    department: 'PTUT Lahore',
    trackTitle: 'Mathematics & Applied Sciences',
    quote: '',
    credentials: '',
    photo: '/images/committee/dr-ali-tabraiz.jpg',
    email: '',
    active: true
  },
  {
    id: 'cm-09',
    order: 9,
    featured: false,
    name: 'Engr. Muhammad Noman',
    badge: 'Member',
    badgeStyle: 'default',
    role: 'Head of Department, Automotive Engineering Technology',
    department: 'PTUT Lahore',
    trackTitle: 'Automotive, Mobility & Transportation Technologies',
    quote: '',
    credentials: '',
    photo: '/images/committee/engr-muhammad-noman.png',
    email: '',
    active: true
  },
  {
    id: 'cm-10',
    order: 10,
    featured: false,
    name: 'Engr. M. Junaid Saleem',
    badge: 'Member/ Focal Person',
    badgeStyle: 'default',
    role: 'Head of Department, Fashion Design & Textiles Engineering Technology',
    department: 'PTUT Lahore',
    trackTitle: 'Fashion Design & Textile Technology',
    quote: '',
    credentials: '',
    photo: '/images/committee/engr-junaid-saleem.jpg',
    email: 'junaid.saleem@ptut.edu.pk',
    active: true
  },
  {
    id: 'cm-11',
    order: 11,
    featured: false,
    name: 'Hafiz Muhammad Ateeq Ur Rehman',
    badge: 'Member/ Focal Person',
    badgeStyle: 'default',
    role: 'Deputy Director Academics',
    department: 'PTUT Lahore · Conference Secretary',
    trackTitle: '',
    quote: '',
    credentials: '',
    photo: '/images/committee/ateeq-ur-rehman.jpg',
    email: 'ateeq.rehman@ptut.edu.pk',
    active: true
  }
];

function sortMembers(list) {
  return [...list].sort((a, b) => {
    const featDiff = (b.featured ? 1 : 0) - (a.featured ? 1 : 0);
    if (featDiff !== 0) return featDiff;
    const orderDiff = (Number(a.order) || 0) - (Number(b.order) || 0);
    if (orderDiff !== 0) return orderDiff;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });
}

function normalizeMember(raw, fallbackOrder = 0) {
  const badge = String(raw.badge || 'Member').trim() || 'Member';
  const badgeStyle = raw.badgeStyle === 'chair' || raw.badgeStyle === 'default'
    ? raw.badgeStyle
    : (/chair|patron|secretary/i.test(badge) && !/focal/i.test(badge) ? 'chair' : 'default');
  return {
    id: String(raw.id || `cm-${crypto.randomBytes(3).toString('hex')}`).trim(),
    order: Number.isFinite(Number(raw.order)) ? Number(raw.order) : fallbackOrder,
    featured: Boolean(raw.featured),
    name: String(raw.name || '').trim(),
    badge,
    badgeStyle,
    role: String(raw.role || '').trim(),
    department: String(raw.department || '').trim(),
    trackTitle: String(raw.trackTitle || '').trim(),
    quote: String(raw.quote || '').trim(),
    credentials: String(raw.credentials || '').trim(),
    photo: String(raw.photo || '').trim(),
    email: String(raw.email || '').trim().toLowerCase(),
    active: raw.active !== false,
    ...(raw.createdAt ? { createdAt: raw.createdAt } : {}),
    ...(raw.updatedAt ? { updatedAt: raw.updatedAt } : {})
  };
}

function saveCommittee(list) {
  const dir = getDataDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const sorted = sortMembers(list.map((m, idx) => normalizeMember(m, idx)));
  safeWriteJsonSync(getCommitteeFile(), sorted);
  return sorted;
}

function getCommittee() {
  const dir = getDataDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const file = getCommitteeFile();
  if (!fs.existsSync(file)) {
    return saveCommittee(DEFAULT_COMMITTEE);
  }
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(raw)) return saveCommittee(DEFAULT_COMMITTEE);
    return sortMembers(raw.map((m, idx) => normalizeMember(m, idx)));
  } catch (err) {
    console.error('Error reading committee.json:', err.message);
    return DEFAULT_COMMITTEE.map((m, idx) => normalizeMember(m, idx));
  }
}

function getActiveCommittee() {
  return getCommittee().filter(m => m.active !== false);
}

function getMember(id) {
  const target = String(id || '').trim();
  if (!target) return null;
  return getCommittee().find(m => m.id === target) || null;
}

function createMember(data = {}) {
  const name = String(data.name || '').trim();
  if (!name || name.length < 2) {
    const err = new Error('Member full name is required (at least 2 characters).');
    err.status = 400;
    err.statusCode = 400;
    throw err;
  }

  const list = getCommittee();
  const maxOrder = list.reduce((max, m) => Math.max(max, Number(m.order) || 0), 0);
  const parsedOrder = data.order !== undefined && data.order !== '' && Number.isFinite(Number(data.order))
    ? Number(data.order)
    : maxOrder + 1;

  const nowIso = new Date().toISOString();
  const created = normalizeMember({
    ...data,
    id: `cm-${crypto.randomBytes(3).toString('hex')}`,
    order: parsedOrder,
    name,
    createdAt: nowIso,
    updatedAt: nowIso
  }, parsedOrder);

  list.push(created);
  saveCommittee(list);
  return created;
}

function updateMember(id, changes = {}) {
  const list = getCommittee();
  const targetId = String(id || '').trim();
  const idx = list.findIndex(m => m.id === targetId);
  if (idx === -1) return null;

  const current = list[idx];
  if (changes.name !== undefined) {
    const cleanName = String(changes.name).trim();
    if (!cleanName || cleanName.length < 2) {
      const err = new Error('Member full name must be at least 2 characters.');
      err.status = 400;
      err.statusCode = 400;
      throw err;
    }
    current.name = cleanName;
  }
  if (changes.order !== undefined && changes.order !== '' && Number.isFinite(Number(changes.order))) {
    current.order = Number(changes.order);
  }
  if (changes.featured !== undefined) current.featured = Boolean(changes.featured);
  if (changes.badge !== undefined) current.badge = String(changes.badge).trim() || 'Member';
  if (changes.badgeStyle !== undefined && ['chair', 'default'].includes(changes.badgeStyle)) {
    current.badgeStyle = changes.badgeStyle;
  }
  if (changes.role !== undefined) current.role = String(changes.role).trim();
  if (changes.department !== undefined) current.department = String(changes.department).trim();
  if (changes.trackTitle !== undefined) current.trackTitle = String(changes.trackTitle).trim();
  if (changes.quote !== undefined) current.quote = String(changes.quote).trim();
  if (changes.credentials !== undefined) current.credentials = String(changes.credentials).trim();
  if (changes.photo !== undefined) current.photo = String(changes.photo).trim();
  if (changes.email !== undefined) current.email = String(changes.email).trim().toLowerCase();
  if (changes.active !== undefined) current.active = Boolean(changes.active);
  current.updatedAt = new Date().toISOString();

  list[idx] = normalizeMember(current, current.order);
  saveCommittee(list);
  return list.find(m => m.id === targetId) || list[idx];
}

function deleteMember(id) {
  const list = getCommittee();
  const targetId = String(id || '').trim();
  const idx = list.findIndex(m => m.id === targetId);
  if (idx === -1) return null;
  const [removed] = list.splice(idx, 1);
  saveCommittee(list);
  return removed;
}

module.exports = {
  DEFAULT_COMMITTEE,
  getCommittee,
  getActiveCommittee,
  getMember,
  createMember,
  updateMember,
  deleteMember,
  saveCommittee
};
