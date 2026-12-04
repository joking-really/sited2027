const fs = require('fs');
const path = require('path');
const { safeWriteJsonSync } = require('./fsSafe');
const { httpError } = require('./validate');
const tracks = require('./tracks');
const committee = require('./committee');

function getDataDir() {
  return path.resolve(__dirname, '..', process.env.DATA_DIR || 'data');
}

function getSiteContentFile() {
  return path.join(getDataDir(), 'site_content.json');
}

function getSettingsFile() {
  return path.join(getDataDir(), 'conference_settings.json');
}

function isValidDateStr(val) {
  if (typeof val !== 'string' || !val.trim()) return false;
  const trimmed = val.trim();
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && (d.getUTCMonth() + 1) === month && d.getUTCDate() === day;
}

const DEFAULT_SITE_CONTENT = {
  general: {
    conferenceName: 'SITED 2027',
    acronym: 'SITED 2027',
    fullTitle: '1st International Conference on Science, Innovation, Technology, Engineering and Development',
    heroLead: '1st International Conference on',
    heroTitleLines: [
      'Science, Innovation,',
      'Technology, Engineering',
      'and Development'
    ],
    organizer: 'Punjab Tianjin University of Technology (PTUT), Lahore, Pakistan',
    shortLocation: 'PTUT Lahore',
    venue: 'Punjab Tianjin University of Technology, Main Campus, Township, Lahore',
    contactEmail: 'sited@ptut.edu.pk',
    contactPhone: '+92 42 9933 2438 (Ext. 304)',
    footerCopyright: '© 2026 Punjab Tianjin University of Technology, Lahore.',
    footerCreditText: 'Developed and maintained by Academic Support and Training Center.',
    footerCreditLinkLabel: '(ASTC)',
    footerCreditLinkUrl: 'https://astc.ptut.edu.pk'
  },
  dates: {
    abstractDeadline: '2026-12-31',
    abstractDecisions: '2027-01-07',
    fullPaperDeadline: '2027-01-31',
    earlyBird: '2027-02-10',
    paperDecisions: '2027-02-14',
    cameraReadyDeadline: '2027-02-27',
    onsiteRegistration: '2027-04-08',
    conferenceStart: '2027-04-08',
    conferenceEnd: '2027-04-09',
    deadlineNote: 'All deadlines close at 23:59 PKT (UTC+5).'
  },
  fees: {
    categories: {
      'local-author': { label: 'Local author', amount: 'PKR 5,000' },
      'local-student': { label: 'Local student', amount: 'PKR 2,000' },
      'international-author': { label: 'International author', amount: 'US $150' },
      'international-student': { label: 'International student', amount: 'US $100' }
    },
    registrationNotes: [
      'One author per paper registers by %%SHORT_EARLY_BIRD%%',
      'Students provide proof of enrollment',
      'Payment details come with acceptance',
      'Upload fee proof with the camera-ready files'
    ]
  },
  home: {
    aboutHeading: 'About the conference',
    aboutParagraphs: [
      'Punjab Tianjin University of Technology (PTUT), Lahore, hosts SITED 2027, a multidisciplinary forum on the development, application and societal impact of technology. It brings together researchers, academics, industry professionals, policymakers and students to share research and practical solutions.',
      'The conference runs on %%DATE_CONFERENCE_RANGE%% in hybrid mode across multiple tracks. All full papers are double-blind reviewed, and registered papers are published in the proceedings with an ISBN and e-ISBN.'
    ],
    contributionsHeading: 'Contributions invited',
    contributionsList: [
      'Original Research papers',
      'Review articles'
    ],
    contributionsNote: 'Submissions are in English and follow three stages: abstract, full paper and camera-ready paper.',
    timelineHeading: 'Submission timeline',
    tracksHeading: 'Conference Tracks',
    tracksSubheading: 'Select a track to view its full scope, topics, and chair details.',
    feesHeading: 'Registration fees',
    feesSubheading: 'Per paper. At least one author registers by %%DATE_EARLY_BIRD%%.',
    committeeHeading: 'Organizing Committee',
    committeeSubheading: 'Distinguished leadership and academic committee guiding SITED 2027.',
    ctaHeading: 'Submit your abstract'
  },
  guidelines: {
    heroTitle: 'Call for papers',
    heroSubtitle: 'Templates, formatting rules and review policy for authors.',
    templatesIntro: 'Use the official templates without changing fonts or margins.',
    fileExamplePrimary: 'Theme_Surname_Abstract.docx',
    fileExampleSecondary: '7_Khan_Abstract.docx',
    stages: [
      { stage: '1. Abstract', submit: 'Abstract Template (.docx)', deadlineKey: 'abstractDeadline' },
      { stage: '2. Full paper', submit: '6 pages, Word + PDF', deadlineKey: 'fullPaperDeadline' },
      { stage: '3. Camera-ready', submit: 'Final paper, response to reviewers, copyright form, fee proof', deadlineKey: 'cameraReadyDeadline' }
    ],
    stagesFootnote: 'Deadlines: 23:59 PKT (UTC+5). English only. Maximum two papers per presenting author.',
    abstractRules: [
      '200–300 words, one paragraph',
      'Title: up to 20 words, no abbreviations',
      '4–6 keywords, separated by semicolons',
      'No references, figures, tables or equations',
      'All authors with affiliations and corresponding email'
    ],
    fullPaperSpecs: [
      { label: 'Length', value: '6 pages including references' },
      { label: 'Page', value: 'A4, single column; margins 2.5 cm (top/bottom), 2.0 cm (sides)' },
      { label: 'Font', value: 'Times New Roman 11 pt body; title 16 pt bold' },
      { label: 'Structure', value: 'Introduction, Literature Review, Methodology, Results & Discussion, Conclusion, Declarations, References' },
      { label: 'Figures', value: '300 dpi or higher; captions below figures, above tables' },
      { label: 'References', value: 'IEEE numbered style (APA 7 allowed for business, education and design)' },
      { label: 'Files', value: 'Word (.docx) and PDF' }
    ],
    reviewPolicy: [
      'Double-blind review by at least two reviewers; remove author names from the review copy',
      'Decisions: accept, minor revision, major revision or reject',
      'Turnitin similarity: 18% or less overall, 5% or less per source',
      'Work must not be published or under review elsewhere',
      'Declare any use of generative AI, funding and conflicts of interest'
    ],
    checklist: [
      'Official template, layout unchanged',
      'Abstract 200–300 words, 4–6 keywords, theme selected',
      'Full paper within 6 pages',
      'All figures and tables cited, references in one style',
      'Similarity within limits, declarations completed',
      'Files named correctly, Word and PDF attached'
    ]
  },
  venue: {
    heroTitle: 'Venue & travel',
    heroLocation: 'Lahore, Pakistan',
    factsDurationLabel: 'Two days',
    weatherTemp: '20–32°C',
    weatherLabel: 'Typical April weather',
    modeValue: 'Hybrid',
    modeLabel: 'Online option',
    venueSectionHeading: 'Conference Venue',
    hostTag: 'Host venue',
    hostName: 'Punjab Tianjin University of Technology',
    hostAddress: 'Civil Defence Road, Block 1, Sector C-II, Township, Lahore 54770',
    mapEmbedUrl: 'https://maps.google.com/maps?q=Punjab%20Tianjin%20University%20of%20Technology%2C%20Sector%20C-II%2C%20Township%2C%20Lahore&z=16&output=embed',
    directionsUrl: 'https://maps.google.com/?q=Punjab+Tianjin+University+of+Technology,+Sector+C-II,+Township,+Lahore',
    travelHeading: 'Getting here',
    routes: [
      { icon: 'plane', title: 'By air', description: 'Allama Iqbal International Airport (LHE)' },
      { icon: 'car', title: 'By road', description: 'M-2 motorway from Islamabad, about 4–5 hours' },
      { icon: 'train', title: 'By train', description: 'Lahore Junction railway station' },
      { icon: 'map', title: 'In the city', description: 'Careem, inDrive, Orange Line metro and Metro Bus' }
    ],
    stayHeading: 'Accommodation',
    accommodations: [
      { name: 'Pearl Continental', details: 'The Mall, central Lahore (luxury)' },
      { name: 'Avari Lahore', details: 'The Mall, central Lahore (luxury)' },
      { name: 'Hotel Days Inn Emporium', details: 'Johar Town, near Emporium Mall (budget-friendly, close to PTUT)' },
      { name: 'Rose Palace Hotel', details: 'Garden Town, Lahore (budget-friendly)' },
      { name: 'Hotel One', details: 'Gulberg / Model Town Link Rd (budget & mid-range)' }
    ],
    accommodationNoteTitle: 'Book early',
    accommodationNoteText: 'April is a busy month. Contact the secretariat before booking.',
    visaHeading: 'Visas & invitation letters',
    visaItems: [
      'Apply online at https://visa.nadra.gov.pk',
      'For an invitation letter, email the Conference Secretary with your Submission ID, passport name, nationality and passport number'
    ],
    exploreHeading: 'Around Lahore',
    sights: [
      { name: 'Badshahi Mosque & Lahore Fort', description: 'Mughal landmarks, UNESCO site' },
      { name: 'Walled City', description: 'Old bazaars and Wazir Khan Mosque' },
      { name: 'Shalimar Gardens', description: '17th-century gardens, UNESCO site' },
      { name: 'Lahore Museum', description: 'Gandhara and Mughal collections' },
      { name: 'Minar-e-Pakistan', description: 'National monument, Greater Iqbal Park' },
      { name: 'Food Street, Fort Road', description: 'Dinner facing the Badshahi Mosque' }
    ]
  },
  contact: {
    heroTitle: 'Contact us',
    heroSubtitle: 'Please include your Submission ID in all correspondence.',
    secretariatTitle: 'SITED Secretariat',
    addressLines: [
      'Punjab Tianjin University of Technology,',
      'Civil Defence Road, Block 1, Sector C-II,',
      'Township, Lahore 54770, Pakistan'
    ],
    footerAddress: 'Punjab Tianjin University of Technology, Civil Defence Road, Block 1, Sector C-II, Township, Lahore 54770',
    phoneDisplay: '+92 42 9933 2438',
    phoneExt: '(Ext. 304, 104)',
    footerPhoneExt: '(Ext. 304)',
    email: 'sited@ptut.edu.pk',
    mapEmbedUrl: 'https://maps.google.com/maps?q=Punjab%20Tianjin%20University%20of%20Technology%2C%20Sector%20C-II%2C%20Township%2C%20Lahore&z=16&output=embed',
    organisersHeading: 'Organizers',
    organisers: [
      {
        name: 'Prof. Dr. Muhammad Usman Rashid',
        role: 'Conference Chair',
        affiliation: 'Dean, Faculty of Civil & Architectural Engineering Technology, PTUT',
        note: '',
        email: 'usman.rashid@ptut.edu.pk',
        linkLabel: 'LinkedIn Profile',
        linkUrl: 'https://www.linkedin.com/in/dr-muhammad-usman-rashid-889744',
        phone: ''
      },
      {
        name: 'Prof. Dr. Tipu Sultan',
        role: 'Conference Co-Chair',
        affiliation: 'Dean, Faculty of Electrical, Automotive & Mechanical Engineering Technology, PTUT',
        note: '',
        email: 'Tipu.sultan@ptut.edu.pk',
        linkLabel: 'LinkedIn Profile',
        linkUrl: 'https://www.linkedin.com/in/tipu-sultan-65344294',
        phone: ''
      },
      {
        name: 'Dr. Zaigham Mushtaq',
        role: 'Chair Technical Program Committee (TPC)',
        affiliation: 'Associate Professor & Chairperson of Department of Software and Computer Engineering Technology, PTUT',
        note: '',
        email: 'zaigham.mushtaq@ptut.edu.pk',
        mailtoEmail: 'zaigham@ptut.edu.pk',
        linkLabel: 'zaighammushtaq.ptut.edu.pk',
        linkUrl: 'https://zaighammushtaq.ptut.edu.pk',
        phone: ''
      },
      {
        name: 'Dr. Nijah Akram',
        role: 'Conference Secretary',
        affiliation: 'Head of Department, Architecture Engineering Technology, PTUT',
        note: 'Programme, review and invitation letters',
        email: 'akram.nijah@ptut.edu.pk',
        linkLabel: 'LinkedIn Profile',
        linkUrl: 'https://www.linkedin.com/in/nijah-akram-a3151a362',
        phone: ''
      },
      {
        name: 'Engr. M. Junaid Saleem',
        role: 'Member/ Focal Person',
        affiliation: 'Head of Department, Fashion Design & Textiles Engineering Technology, PTUT',
        note: 'Submissions and portal',
        email: 'junaid.saleem@ptut.edu.pk',
        linkLabel: 'LinkedIn Profile',
        linkUrl: 'https://www.linkedin.com/in/muhammad-junaid-saleem-89163a67',
        phone: ''
      },
      {
        name: 'Mr. Hafiz Muhammad Ateeq Ur Rehman',
        role: 'Member/ Focal Person',
        affiliation: 'Deputy Director Academics, PTUT',
        note: 'Submissions and portal',
        email: 'ateeq.rehman@ptut.edu.pk',
        linkLabel: '',
        linkUrl: '',
        phone: '+92 42 9933 2438, Ext. 304'
      }
    ],
    querySectionTitle: 'Send Us a Query',
    querySectionIntro: 'Have a question, lost your Submission ID, or need to correct a submitted detail? Write to us below.'
  }
};

function cloneDefaults() {
  return JSON.parse(JSON.stringify(DEFAULT_SITE_CONTENT));
}

function readLegacySettingsIfAny() {
  try {
    const file = getSettingsFile();
    if (!fs.existsSync(file)) return null;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return raw && typeof raw === 'object' ? raw : null;
  } catch {
    return null;
  }
}

function mergeWithDefaults(raw = {}) {
  const def = cloneDefaults();
  const r = raw && typeof raw === 'object' ? raw : {};

  const feesCats = {};
  for (const key of Object.keys(def.fees.categories)) {
    const src = r.fees?.categories?.[key] || {};
    feesCats[key] = {
      label: String(src.label ?? def.fees.categories[key].label).trim() || def.fees.categories[key].label,
      amount: String(src.amount ?? def.fees.categories[key].amount).trim() || def.fees.categories[key].amount
    };
  }

  const merged = {
    general: {
      ...def.general,
      ...(r.general || {}),
      heroTitleLines: Array.isArray(r.general?.heroTitleLines) && r.general.heroTitleLines.length
        ? r.general.heroTitleLines.map(x => String(x || '').trim()).filter(Boolean)
        : def.general.heroTitleLines
    },
    dates: {
      ...def.dates,
      ...(r.dates || {})
    },
    fees: {
      categories: feesCats,
      registrationNotes: Array.isArray(r.fees?.registrationNotes)
        ? r.fees.registrationNotes.map(x => String(x || '').trim()).filter(Boolean)
        : def.fees.registrationNotes
    },
    home: {
      ...def.home,
      ...(r.home || {}),
      aboutParagraphs: Array.isArray(r.home?.aboutParagraphs)
        ? r.home.aboutParagraphs.map(x => String(x || '').trim()).filter(Boolean)
        : def.home.aboutParagraphs,
      contributionsList: Array.isArray(r.home?.contributionsList)
        ? r.home.contributionsList.map(x => String(x || '').trim()).filter(Boolean)
        : def.home.contributionsList
    },
    guidelines: {
      ...def.guidelines,
      ...(r.guidelines || {}),
      stages: Array.isArray(r.guidelines?.stages)
        ? r.guidelines.stages.map(s => ({
            stage: String(s?.stage || '').trim(),
            submit: String(s?.submit || '').trim(),
            deadlineKey: String(s?.deadlineKey || '').trim(),
            deadlineText: String(s?.deadlineText || '').trim()
          })).filter(s => s.stage)
        : def.guidelines.stages,
      abstractRules: Array.isArray(r.guidelines?.abstractRules)
        ? r.guidelines.abstractRules.map(x => String(x || '').trim()).filter(Boolean)
        : def.guidelines.abstractRules,
      fullPaperSpecs: Array.isArray(r.guidelines?.fullPaperSpecs)
        ? r.guidelines.fullPaperSpecs.map(sp => ({
            label: String(sp?.label || '').trim(),
            value: String(sp?.value || '').trim()
          })).filter(sp => sp.label || sp.value)
        : def.guidelines.fullPaperSpecs,
      reviewPolicy: Array.isArray(r.guidelines?.reviewPolicy)
        ? r.guidelines.reviewPolicy.map(x => String(x || '').trim()).filter(Boolean)
        : def.guidelines.reviewPolicy,
      checklist: Array.isArray(r.guidelines?.checklist)
        ? r.guidelines.checklist.map(x => String(x || '').trim()).filter(Boolean)
        : def.guidelines.checklist
    },
    venue: {
      ...def.venue,
      ...(r.venue || {}),
      routes: Array.isArray(r.venue?.routes)
        ? r.venue.routes.map(rt => ({
            icon: String(rt?.icon || 'map').trim() || 'map',
            title: String(rt?.title || '').trim(),
            description: String(rt?.description || '').trim()
          })).filter(rt => rt.title || rt.description)
        : def.venue.routes,
      accommodations: Array.isArray(r.venue?.accommodations)
        ? r.venue.accommodations.map(ac => ({
            name: String(ac?.name || '').trim(),
            details: String(ac?.details || '').trim()
          })).filter(ac => ac.name || ac.details)
        : def.venue.accommodations,
      visaItems: Array.isArray(r.venue?.visaItems)
        ? r.venue.visaItems.map(x => String(x || '').trim()).filter(Boolean)
        : def.venue.visaItems,
      sights: Array.isArray(r.venue?.sights)
        ? r.venue.sights.map(sg => ({
            name: String(sg?.name || '').trim(),
            description: String(sg?.description || '').trim()
          })).filter(sg => sg.name || sg.description)
        : def.venue.sights
    },
    contact: {
      ...def.contact,
      ...(r.contact || {}),
      addressLines: Array.isArray(r.contact?.addressLines)
        ? r.contact.addressLines.map(x => String(x || '').trim()).filter(Boolean)
        : def.contact.addressLines,
      organisers: Array.isArray(r.contact?.organisers)
        ? r.contact.organisers.map(o => ({
            name: String(o?.name || '').trim(),
            role: String(o?.role || '').trim(),
            affiliation: String(o?.affiliation || '').trim(),
            note: String(o?.note || '').trim(),
            email: String(o?.email || '').trim(),
            mailtoEmail: String(o?.mailtoEmail || '').trim(),
            linkLabel: String(o?.linkLabel || '').trim(),
            linkUrl: String(o?.linkUrl || '').trim(),
            phone: String(o?.phone || '').trim()
          })).filter(o => o.name)
        : def.contact.organisers
    },
    tracks: Array.isArray(r.tracks) ? r.tracks : tracks.getTracks(),
    committee: Array.isArray(r.committee) ? r.committee : committee.getCommittee(),
    updatedAt: r.updatedAt || new Date().toISOString(),
    updatedBy: r.updatedBy || 'system'
  };

  return merged;
}

function writeConferenceSettingsFromSite(content) {
  const dir = getDataDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const existing = readLegacySettingsIfAny() || {};
  const synced = {
    ...existing,
    conferenceName: content.general.conferenceName,
    fullTitle: content.general.fullTitle,
    acronym: content.general.acronym,
    organizer: content.general.organizer,
    venue: content.general.venue,
    contactEmail: content.general.contactEmail,
    contactPhone: content.general.contactPhone,
    dates: {
      abstractDeadline: content.dates.abstractDeadline,
      abstractDecisions: content.dates.abstractDecisions,
      fullPaperDeadline: content.dates.fullPaperDeadline,
      earlyBird: content.dates.earlyBird,
      paperDecisions: content.dates.paperDecisions,
      cameraReadyDeadline: content.dates.cameraReadyDeadline,
      onsiteRegistration: content.dates.onsiteRegistration,
      conferenceStart: content.dates.conferenceStart,
      conferenceEnd: content.dates.conferenceEnd
    },
    updatedAt: content.updatedAt || new Date().toISOString(),
    ...(content.updatedBy ? { updatedBy: content.updatedBy } : {})
  };
  safeWriteJsonSync(getSettingsFile(), synced);
}

function getSiteContent() {
  const dir = getDataDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const file = getSiteContentFile();

  if (!fs.existsSync(file)) {
    const legacy = readLegacySettingsIfAny();
    const seeded = mergeWithDefaults(legacy ? {
      general: {
        conferenceName: legacy.conferenceName,
        fullTitle: legacy.fullTitle,
        acronym: legacy.acronym,
        organizer: legacy.organizer,
        venue: legacy.venue,
        contactEmail: legacy.contactEmail,
        contactPhone: legacy.contactPhone
      },
      dates: legacy.dates,
      updatedAt: legacy.updatedAt,
      updatedBy: legacy.updatedBy
    } : {});
    safeWriteJsonSync(file, seeded);
    return seeded;
  }

  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const merged = mergeWithDefaults({
      ...raw,
      tracks: tracks.getTracks(),
      committee: committee.getCommittee()
    });
    return merged;
  } catch (err) {
    console.error('Failed to read site_content.json:', err.message);
    return mergeWithDefaults({});
  }
}

function saveSiteContent(content, { syncLegacySettings = true } = {}) {
  const dir = getDataDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  safeWriteJsonSync(getSiteContentFile(), content);
  if (syncLegacySettings) {
    writeConferenceSettingsFromSite(content);
  }
  return content;
}

function updateSiteContent(payload = {}, actor = null, options = {}) {
  const current = getSiteContent();
  const b = payload && typeof payload === 'object' ? payload : {};

  // Validate dates if provided
  const nextDates = { ...current.dates };
  if (b.dates && typeof b.dates === 'object') {
    const dateKeys = [
      'abstractDeadline', 'abstractDecisions', 'fullPaperDeadline', 'earlyBird',
      'paperDecisions', 'cameraReadyDeadline', 'onsiteRegistration', 'conferenceStart', 'conferenceEnd'
    ];
    for (const key of dateKeys) {
      if (b.dates[key] !== undefined && b.dates[key] !== null && String(b.dates[key]).trim() !== '') {
        const strVal = String(b.dates[key]).trim();
        if (!isValidDateStr(strVal)) {
          throw httpError(400, `Invalid date format for ${key}: "${strVal}". Expected YYYY-MM-DD format.`);
        }
        nextDates[key] = strVal;
      }
    }
    if (b.dates.deadlineNote !== undefined) {
      nextDates.deadlineNote = String(b.dates.deadlineNote).trim() || current.dates.deadlineNote;
    }
  }

  // Validate contact email if changed
  if (b.general?.contactEmail !== undefined) {
    const em = String(b.general.contactEmail).trim();
    if (!em || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) {
      throw httpError(400, 'Please enter a valid contact email address.');
    }
  }
  if (b.contact?.email !== undefined) {
    const em = String(b.contact.email).trim();
    if (!em || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) {
      throw httpError(400, 'Please enter a valid secretariat email address.');
    }
  }

  // Keep general.contactEmail and contact.email synchronized when one is edited
  const nextGeneral = {
    ...current.general,
    ...(b.general || {})
  };
  const nextContact = {
    ...current.contact,
    ...(b.contact || {})
  };
  if (b.general?.contactEmail && !b.contact?.email) {
    nextContact.email = String(b.general.contactEmail).trim();
  } else if (b.contact?.email && !b.general?.contactEmail) {
    nextGeneral.contactEmail = String(b.contact.email).trim();
  }
  if (b.general?.contactPhone && !b.contact?.phoneDisplay) {
    // keep phoneDisplay synced if general.contactPhone changed explicitly without contact.phoneDisplay
  } else if (b.contact?.phoneDisplay && !b.general?.contactPhone) {
    const ext = nextContact.footerPhoneExt || nextContact.phoneExt || '';
    nextGeneral.contactPhone = ext ? `${nextContact.phoneDisplay} ${ext}`.trim() : nextContact.phoneDisplay;
  }

  // Optionally update tracks or committee if explicitly included in a full JSON payload
  if (Array.isArray(b.tracks) && options.allowBulkTracks !== false) {
    tracks.saveTracks(b.tracks);
  }
  if (Array.isArray(b.committee) && options.allowBulkCommittee !== false) {
    committee.saveCommittee(b.committee);
  }

  const next = mergeWithDefaults({
    general: nextGeneral,
    dates: nextDates,
    fees: b.fees ? { ...current.fees, ...b.fees, categories: { ...current.fees.categories, ...(b.fees.categories || {}) } } : current.fees,
    home: b.home ? { ...current.home, ...b.home } : current.home,
    guidelines: b.guidelines ? { ...current.guidelines, ...b.guidelines } : current.guidelines,
    venue: b.venue ? { ...current.venue, ...b.venue } : current.venue,
    contact: nextContact,
    tracks: tracks.getTracks(),
    committee: committee.getCommittee(),
    updatedAt: new Date().toISOString(),
    updatedBy: actor ? (actor.username || actor.name || 'admin') : current.updatedBy
  });

  saveSiteContent(next, { syncLegacySettings: options.syncLegacySettings !== false });
  return next;
}

function syncFromConferenceSettings(settingsPayload = {}, actor = null) {
  const current = getSiteContent();
  const nextGeneral = { ...current.general };
  for (const key of ['conferenceName', 'fullTitle', 'acronym', 'organizer', 'venue', 'contactEmail', 'contactPhone']) {
    if (settingsPayload[key] !== undefined && String(settingsPayload[key]).trim() !== '') {
      nextGeneral[key] = String(settingsPayload[key]).trim();
    }
  }
  const nextContact = { ...current.contact };
  if (settingsPayload.contactEmail) {
    nextContact.email = String(settingsPayload.contactEmail).trim();
  }

  const next = mergeWithDefaults({
    ...current,
    general: nextGeneral,
    contact: nextContact,
    dates: {
      ...current.dates,
      ...(settingsPayload.dates || {})
    },
    tracks: tracks.getTracks(),
    committee: committee.getCommittee(),
    updatedAt: settingsPayload.updatedAt || new Date().toISOString(),
    updatedBy: actor ? (actor.username || actor.name || 'admin') : current.updatedBy
  });
  saveSiteContent(next, { syncLegacySettings: false });
  return next;
}

function syncCollections(actor = null) {
  const current = getSiteContent();
  const next = mergeWithDefaults({
    ...current,
    tracks: tracks.getTracks(),
    committee: committee.getCommittee(),
    updatedAt: new Date().toISOString(),
    updatedBy: actor ? (actor.username || actor.name || 'admin') : current.updatedBy
  });
  saveSiteContent(next, { syncLegacySettings: false });
  return next;
}

function resetSiteContent(actor = null) {
  const reset = mergeWithDefaults({
    ...cloneDefaults(),
    tracks: tracks.getTracks(),
    committee: committee.getCommittee(),
    updatedAt: new Date().toISOString(),
    updatedBy: actor ? (actor.username || actor.name || 'admin') : 'system'
  });
  saveSiteContent(reset, { syncLegacySettings: true });
  return reset;
}

function getFees() {
  return getSiteContent().fees.categories;
}

module.exports = {
  DEFAULT_SITE_CONTENT,
  getSiteContent,
  saveSiteContent,
  updateSiteContent,
  syncFromConferenceSettings,
  syncCollections,
  resetSiteContent,
  getFees,
  isValidDateStr
};
