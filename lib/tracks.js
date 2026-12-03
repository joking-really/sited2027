const fs = require('fs');
const path = require('path');
const { safeWriteJsonSync } = require('./fsSafe');

const DATA_DIR = path.resolve(__dirname, '..', process.env.DATA_DIR || 'data');
const FILE = path.join(DATA_DIR, 'tracks.json');

// Default initial 10 official tracks in restored 01-10 sequence
const DEFAULT_TRACKS = [
  {
    id: 'track-01',
    no: '01',
    slug: 'ai-computing-digital-technologies',
    aliases: ['ai-secure-cloud-digital-technologies'],
    chair: 'Dr. Zaigham Mushtaq',
    chairUsername: 'chair_ai',
    title: 'Artificial Intelligence, Computing & Digital Technologies',
    image: '/images/themes/theme-01-ai-computing.jpg',
    summary: 'Explores intelligent, data-driven systems and modern software engineering, from machine learning and generative AI to cybersecurity, cloud/edge computing, IoT, and digital twins.',
    overview: 'This track brings together cutting-edge research and applied innovations in intelligent, connected, and secure software systems. We welcome scholarly contributions on generative AI, deep learning, statistical data science, scalable cloud and edge infrastructure, full-stack software architectures, the Internet of Things (IoT), and cybersecurity practices safeguarding digital ecosystems. Applied case studies and industry-deployed prototypes are warmly encouraged.',
    topics: [
      'Artificial intelligence & deep learning',
      'Generative AI and large language models (LLMs)',
      'Machine learning, data science & analytics',
      'Cybersecurity, cryptography & threat intelligence',
      'Cloud, edge & distributed computing',
      'Internet of Things (IoT) & sensor networks',
      'Full-stack software engineering & web platforms',
      'Digital twins, blockchain & distributed ledgers',
      'Extended reality (XR), AR/VR & immersive tech'
    ],
    active: true,
    archived: false
  },
  {
    id: 'track-02',
    no: '02',
    slug: 'electrical-electronics-automation',
    aliases: ['electrical-electronics-automation-smart-technologies'],
    chair: 'Dr. Hafiz Muhammad Obaid',
    chairUsername: '',
    title: 'Electrical, Electronics, Automation & Smart Technologies',
    image: '/images/themes/theme-02-electronics-automation.jpg',
    summary: 'Covers modern power systems, renewable energy integration, smart grids, control engineering, automation, embedded systems, and industrial robotics.',
    overview: 'This track focuses on the foundational and emerging technologies that generate, transmit, control, and consume electrical energy, alongside the electronic hardware that powers modern automation. Submissions may address power systems resilience, renewable integration, microgrids, smart metering, advanced control theory, industrial robotics, embedded systems, instrumentation, and precision electronics.',
    topics: [
      'Electrical engineering technology',
      'Power systems operation & stability',
      'Renewable energy integration & microgrids',
      'Smart grid technologies & advanced metering',
      'Control systems & industrial automation',
      'Instrumentation & precision measurement',
      'Embedded systems & VLSI design',
      'Power electronics & energy conversion',
      'Robotics & autonomous electromechanical systems'
    ],
    active: true,
    archived: false
  },
  {
    id: 'track-03',
    no: '03',
    slug: 'mechanical-manufacturing-industrial',
    aliases: ['mechanical-manufacturing-industrial-technologies'],
    chair: 'Prof. Dr. Tipu Sultan',
    chairUsername: '',
    title: 'Mechanical, Manufacturing & Industrial Technologies',
    image: '/images/themes/theme-03-mechanical-manufacturing.jpg',
    summary: 'Focuses on smart and additive manufacturing, industrial automation, mechatronics, advanced materials, and product development driving Industry 4.0 and 5.0.',
    overview: 'This track covers the comprehensive lifecycle of mechanical and industrial systems—from design and material selection to production, automation, and operational optimization. We invite original papers exploring smart factories, 3D printing/additive manufacturing, mechatronics, robotics, advanced composite materials, and product lifecycle engineering aligned with the global shift toward Industry 4.0 and human-centric Industry 5.0.',
    topics: [
      'Mechanical engineering technology',
      'Advanced & smart manufacturing processes',
      'Additive manufacturing (3D printing)',
      'Industrial automation, robotics & CIM',
      'Mechatronics & electro-mechanical design',
      'Advanced materials & characterization',
      'Product design, CAD/CAM/CAE & optimization',
      'Industry 4.0, digital manufacturing & Industry 5.0',
      'Operations research & industrial systems engineering'
    ],
    active: true,
    archived: false
  },
  {
    id: 'track-04',
    no: '04',
    slug: 'automotive-mobility-transportation',
    aliases: ['automotive-mobility-transportation-technologies'],
    chair: 'Engr. Muhammad Noman',
    chairUsername: '',
    title: 'Automotive, Mobility & Transportation Technologies',
    image: '/images/themes/theme-04-automotive-mobility.jpg',
    summary: 'Examines the future of transport: electric and hybrid vehicles, connected/autonomous driving, battery technology, automotive electronics, and sustainable mobility.',
    overview: 'This track explores the transformative technologies shaping the movement of passengers and freight. We welcome research on electric vehicles (EVs), hybrid powertrains, battery management systems, intelligent transportation systems (ITS), automotive embedded software, sensor fusion for autonomous vehicles, and sustainable urban mobility policies designed for low-emission transport networks.',
    topics: [
      'Automotive engineering technology',
      'Electric (EV) & hybrid electric vehicles (HEV)',
      'Battery management systems & charging infrastructure',
      'Intelligent & connected vehicles (V2X)',
      'Automotive electronics & telemetry',
      'Autonomous vehicle systems & computer vision',
      'Intelligent transportation systems (ITS)',
      'Sustainable urban transit & smart mobility'
    ],
    active: true,
    archived: false
  },
  {
    id: 'track-05',
    no: '05',
    slug: 'civil-construction-infrastructure',
    aliases: ['civil-engineering-infrastructure', 'civil-engineering-construction-infrastructure-technologies'],
    chair: 'Prof. Dr. Muhammad Usman Rashid',
    chairUsername: 'chair_civil',
    title: 'Civil Engineering, Construction & Infrastructure Technologies',
    image: '/images/themes/theme-05-civil-engineering.jpg',
    summary: 'Addresses structural and geotechnical engineering, transportation infrastructure, water resources, surveying, GIS, and smart, climate-resilient construction.',
    overview: 'This track focuses on the planning, design, execution, and preservation of civil infrastructure essential for sustainable societal development. We invite researchers and practitioners to submit work on advanced structural design, geotechnical innovations, transportation networks, hydraulic engineering, water resource management, GIS applications, and digital construction methodologies ensuring resilience against natural hazards and climate change.',
    topics: [
      'Civil engineering technology & materials',
      'Structural health monitoring & retrofitting',
      'Geotechnical & foundation engineering',
      'Transportation engineering & highway materials',
      'Hydrology, water resources & flood management',
      'Surveying, geodesy, photogrammetry & GIS',
      'Sustainable construction materials & circular economy',
      'BIM & digital twin in construction',
      'Smart cities & resilient infrastructure'
    ],
    active: true,
    archived: false
  },
  {
    id: 'track-06',
    no: '06',
    slug: 'architecture-built-environment',
    aliases: ['architecture-built-environment-sustainable-design'],
    chair: 'Dr. Nijah Akram',
    chairUsername: '',
    title: 'Architecture, Built Environment & Sustainable Design',
    image: '/images/themes/theme-06-architecture-sustainable.jpg',
    summary: 'Explores sustainable architectural design, urban planning, heritage preservation, vernacular architecture, and energy-efficient building systems.',
    overview: 'This track highlights innovative, human-centric design philosophies for spaces, buildings, and urban landscapes. We welcome papers investigating energy-efficient envelope designs, net-zero architectural practices, urban morphology, historical conservation, smart responsive facades, environmental psychology, and sustainable urbanization strategies tailored for emerging economies.',
    topics: [
      'Sustainable architectural design & green buildings',
      'Urban planning, landscape architecture & smart cities',
      'Heritage conservation & adaptive reuse',
      'Vernacular architecture & indigenous materials',
      'Building energy modeling & passive design strategies',
      'Computational design, parametric modeling & BIM',
      'Indoor environmental quality (IEQ) & human comfort',
      'Resilient urban design & disaster recovery'
    ],
    active: true,
    archived: false
  },
  {
    id: 'track-07',
    no: '07',
    slug: 'energy-environment-sustainable-development',
    aliases: ['energy-environment-sustainable'],
    chair: 'Dr. Hafiz Abdul Muqeet',
    chairUsername: '',
    title: 'Energy, Environment & Sustainable Development',
    image: '/images/themes/theme-07-energy-sustainability.jpg',
    summary: 'Focuses on renewable energy systems, decarbonization, waste-to-energy, circular economy, environmental monitoring, water treatment, and climate change mitigation.',
    overview: 'This track addresses global environmental challenges and sustainable resource utilization. We seek scholarly research on clean energy conversion (solar, wind, biomass, hydrogen), industrial decarbonization, wastewater treatment, carbon capture and storage (CCS), solid waste management, environmental policy, and life-cycle sustainability assessments.',
    topics: [
      'Solar, wind, hydro & bioenergy systems',
      'Hydrogen generation, storage & fuel cells',
      'Energy storage, batteries & supercapacitors',
      'Carbon capture, utilization & storage (CCUS)',
      'Environmental monitoring & pollution control',
      'Water purification, desalination & wastewater treatment',
      'Circular economy & industrial ecology',
      'Climate change adaptation & environmental policies'
    ],
    active: true,
    archived: false
  },
  {
    id: 'track-08',
    no: '08',
    slug: 'fashion-textile-technology',
    aliases: ['fashion-design-textile-technology'],
    chair: 'Engr. M. Junaid Saleem',
    chairUsername: '',
    title: 'Fashion Design & Textile Technology',
    image: '/images/themes/theme-08-fashion-textiles.jpg',
    summary: 'Explores smart textiles, functional fabrics, sustainable garment manufacturing, circular fashion, digital apparel design, and advanced fiber processing.',
    overview: 'This track examines technological disruption and sustainable practices within the global textile and apparel sectors. Submissions may address smart/electronic textiles, nanotechnology in fiber finishing, waterless dyeing, natural dyes, recycled fibers, 3D virtual fashion prototyping, garment fit optimization, and ethical supply chain dynamics.',
    topics: [
      'Technical & functional textiles',
      'Smart textiles, wearable electronics & e-textiles',
      'Sustainable apparel design & circular fashion',
      'Advanced spinning, weaving & knitting technologies',
      'Eco-friendly dyeing, printing & finishing techniques',
      'Digital fashion, 3D prototyping & virtual fitting',
      'Fiber science & biopolymer composites',
      'Textile recycling, waste minimization & supply chains'
    ],
    active: true,
    archived: false
  },
  {
    id: 'track-09',
    no: '09',
    slug: 'textile-engineering-innovation',
    aliases: ['textile-engineering-innovation-industrial-rd', 'business-management-innovation'],
    chair: 'Dr. Usman Ahmed',
    chairUsername: '',
    title: 'Textile Engineering, Innovation, Industrial R&D',
    image: '/images/themes/theme-09-business-innovation.jpg',
    summary: 'Advances next-generation textile materials, technical and smart e-textiles, sustainable manufacturing, and industrial R&D for high-performance applications.',
    overview: 'This track focuses on cutting-edge breakthroughs in textile engineering, functional fabrics, and industrial research and development. We invite contributions exploring advanced textile materials, technical and smart e-textiles, textile-based composites, nanotechnology applications, wearable technologies, and sustainable, eco-friendly manufacturing processes that bridge academic innovation with industrial scalability.',
    topics: [
      'Advanced Textile Materials Development',
      'Technical Textiles and Industrial Applications',
      'Smart and Intelligent Textiles',
      'Functional and High-Performance Textiles',
      'Textile-Based Composite Materials',
      'Nanotechnology in Textile Engineering',
      'Wearable Technology and E-Textiles',
      'Sustainable and Eco-Friendly Textile Materials'
    ],
    active: true,
    archived: false
  },
  {
    id: 'track-10',
    no: '10',
    slug: 'mathematics-applied-sciences',
    aliases: ['education-skills-technology'],
    chair: 'Dr. Ali Tabraiz',
    chairUsername: 'alitabraiztc',
    title: 'Mathematics & Applied Sciences',
    image: '/images/themes/theme-10-education-learning.jpg',
    summary: 'Advances mathematical and scientific knowledge across pure and applied mathematics, computational sciences, physics, chemistry, biology, environmental and data sciences, and emerging research technologies.',
    overview: 'This track addresses the advancement of mathematical and scientific knowledge, methods, and applications responding to dynamic academic and industry demands. Submissions may address pure and applied mathematics, mathematical modeling, computational sciences, physics, chemistry, biological sciences, environmental sciences, data science, statistical methods, emerging technologies in scientific research, and bridging the gap between theoretical sciences and modern industry requirements.',
    topics: [
      'Pure Mathematics, Applied Mathematics, Mathematical Modeling and Simulation',
      'Computational Mathematics and Numerical Analysis',
      'Differential Equations and Dynamical Systems',
      'Probability, Statistics, and Data Analytics',
      'Applied Physics and Materials Sciences',
      'Chemistry, Chemical Sciences, Environmental Sciences and Sustainability',
      'Computational and Data-Driven Sciences',
      'Artificial Intelligence and Machine Learning in Sciences and real life'
    ],
    active: true,
    archived: false
  }
];

function formatTrackTitle(no, title, id) {
  if (!title) return '';
  return String(title)
    .replace(/^track\s*\d+[\.\:\-]?\s*/i, '')
    .replace(/^\d+[\.\:\-]?\s*/, '')
    .trim();
}

function getTracks() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(FILE)) {
    saveTracks(DEFAULT_TRACKS);
    return DEFAULT_TRACKS;
  }
  try {
    const list = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (!Array.isArray(list) || list.length === 0) {
      saveTracks(DEFAULT_TRACKS);
      return DEFAULT_TRACKS;
    }
    return list.map(t => {
      t.title = formatTrackTitle(t.no, t.title, t.id);
      return t;
    }).sort((a, b) => Number(a.no || 0) - Number(b.no || 0));
  } catch (err) {
    console.error('Error reading tracks.json:', err.message);
    return DEFAULT_TRACKS;
  }
}

function saveTracks(tracks) {
  const sorted = [...tracks].sort((a, b) => Number(a.no || 0) - Number(b.no || 0));
  safeWriteJsonSync(FILE, sorted);
}

function getActiveTracks() {
  return getTracks()
    .filter(t => t.active !== false && !t.archived)
    .sort((a, b) => Number(a.no || 0) - Number(b.no || 0));
}

function findTrackBySlug(slug) {
  if (!slug) return null;
  const s = String(slug).toLowerCase().trim();
  return getTracks().find(t => t.slug.toLowerCase() === s || (t.aliases && t.aliases.some(a => a.toLowerCase() === s))) || null;
}

function findTrackByTitle(title) {
  if (!title) return null;
  const clean = String(title).replace(/^track\s*\d+[\.\:\-]?\s*/i, '').replace(/^\d+[\.\:\-]?\s*/, '').trim().toLowerCase();
  return getTracks().find(t => {
    const tClean = (t.title || '').toLowerCase();
    return tClean === clean || clean.includes(tClean) || tClean.includes(clean);
  }) || null;
}

function createTrack(trackData) {
  const tracks = getTracks();
  const nextNoNum = tracks.reduce((max, t) => Math.max(max, parseInt(t.no, 10) || 0), 0) + 1;
  const rawNo = trackData.no !== undefined ? trackData.no : (trackData.trackNo !== undefined ? trackData.trackNo : trackData.number);
  const no = rawNo ? String(rawNo).trim().padStart(2, '0') : String(nextNoNum).padStart(2, '0');
  const slug = trackData.slug || trackData.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
  
  const newTrack = {
    id: `track-${no}`,
    no,
    slug,
    chair: String(trackData.chair || trackData.chairName || '').trim(),
    chairUsername: String(trackData.chairAccount || trackData.chairUsername || '').trim(),
    title: formatTrackTitle(no, trackData.title),
    image: trackData.image || '/images/themes/theme-01-ai-computing.jpg',
    summary: String(trackData.summary || '').trim(),
    overview: String(trackData.overview || trackData.description || '').trim(),
    topics: Array.isArray(trackData.topics) ? trackData.topics : (trackData.topics ? trackData.topics.split('\n').map(s => s.trim()).filter(Boolean) : []),
    active: trackData.active !== false,
    archived: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  tracks.push(newTrack);
  tracks.sort((a, b) => Number(a.no || 0) - Number(b.no || 0));
  saveTracks(tracks);
  return newTrack;
}

function updateTrack(idOrSlug, changes) {
  const tracks = getTracks();
  const idStr = String(idOrSlug || '').trim();
  const idNum = parseInt(idStr, 10);
  const track = tracks.find(t => 
    t.id === idStr || 
    t.slug === idStr || 
    t.no === idStr || 
    (!isNaN(idNum) && parseInt(t.no, 10) === idNum)
  );
  if (!track) return null;

  const newNo = changes.no !== undefined ? changes.no : (changes.trackNo !== undefined ? changes.trackNo : changes.number);
  if (newNo !== undefined && newNo !== null && String(newNo).trim() !== '') {
    track.no = String(newNo).trim().padStart(2, '0');
  }

  if (changes.title !== undefined) track.title = formatTrackTitle(track.no, changes.title, track.id);
  if (changes.chair !== undefined) track.chair = String(changes.chair).trim();
  if (changes.chairName !== undefined && changes.chair === undefined) track.chair = String(changes.chairName).trim();
  
  if (changes.chairAccount !== undefined) {
    track.chairUsername = String(changes.chairAccount).trim();
  } else if (changes.chairUsername !== undefined) {
    track.chairUsername = String(changes.chairUsername).trim();
  }

  if (changes.summary !== undefined) track.summary = String(changes.summary).trim();
  if (changes.overview !== undefined) {
    track.overview = String(changes.overview).trim();
  } else if (changes.description !== undefined) {
    track.overview = String(changes.description).trim();
  }

  if (changes.image !== undefined) track.image = String(changes.image).trim();
  if (changes.topics !== undefined) {
    track.topics = Array.isArray(changes.topics) ? changes.topics : changes.topics.split('\n').map(s => s.trim()).filter(Boolean);
  }
  if (changes.active !== undefined) track.active = Boolean(changes.active);
  if (changes.archived !== undefined) track.archived = Boolean(changes.archived);
  track.updatedAt = new Date().toISOString();

  tracks.sort((a, b) => Number(a.no || 0) - Number(b.no || 0));
  saveTracks(tracks);
  return track;
}

function archiveTrack(idOrSlug) {
  return updateTrack(idOrSlug, { archived: true, active: false });
}

function removeTrack(idOrSlug) {
  const tracks = getTracks();
  const idx = tracks.findIndex(t => t.id === idOrSlug || t.slug === idOrSlug || t.no === idOrSlug);
  if (idx === -1) return null;
  const [removed] = tracks.splice(idx, 1);
  saveTracks(tracks);
  return removed;
}

module.exports = {
  get TRACKS() {
    return getActiveTracks();
  },
  DEFAULT_TRACKS,
  getTracks,
  saveTracks,
  getActiveTracks,
  findTrackBySlug,
  findTrackByTitle,
  createTrack,
  updateTrack,
  archiveTrack,
  removeTrack
};
