// Official baseline SITED 2027 knowledge documents
const { TRACKS } = require('../tracks');
const C = require('../conference');
const conferenceSettings = require('../conferenceSettings');
const siteContent = require('../siteContent');
const committee = require('../committee');

function getDefaultDocuments() {
  const docs = [];
  const sc = siteContent.getSiteContent();
  const settings = conferenceSettings.getSettings();
  const d = sc.dates || settings.dates || {};
  const confName = sc.general?.conferenceName || settings.conferenceName || 'SITED 2027';
  const fullTitle = sc.general?.fullTitle || settings.fullTitle || '1st International Conference on Science, Innovation, Technology, Engineering and Development';
  const contactEmail = sc.contact?.email || sc.general?.contactEmail || settings.contactEmail || 'sited@ptut.edu.pk';
  const contactPhone = sc.general?.contactPhone || settings.contactPhone || '+92 42 9933 2438 (Ext. 304)';
  const organizer = sc.general?.organizer || settings.organizer || 'Punjab Tianjin University of Technology (PTUT), Lahore, Pakistan';
  const fees = sc.fees?.categories || C.FEES;
  const absDue = conferenceSettings.formatHumanDate(d.abstractDeadline || '2026-12-31');
  const absDec = conferenceSettings.formatHumanDate(d.abstractDecisions || '2027-01-07');
  const fullDue = conferenceSettings.formatHumanDate(d.fullPaperDeadline || '2027-01-31');
  const earlyBird = conferenceSettings.formatHumanDate(d.earlyBird || '2027-02-10');
  const paperDec = conferenceSettings.formatHumanDate(d.paperDecisions || '2027-02-14');
  const camDue = conferenceSettings.formatHumanDate(d.cameraReadyDeadline || '2027-02-27');
  const confRange = conferenceSettings.formatDateRange(d.conferenceStart || '2027-04-08', d.conferenceEnd || '2027-04-09');

  // 1. Overview & General Information
  docs.push({
    id: 'sited-overview',
    title: `${confName} Conference Overview & Mission`,
    category: 'Conference Information',
    type: 'core_page',
    url: '/',
    priority: 10,
    tags: ['overview', 'about', 'dates', 'venue', 'ptut', 'contact', 'secretariat', 'email', 'mail', 'mail id', contactEmail],
    content: `${confName}: ${fullTitle}.
Organizer: ${organizer}.
Location: ${sc.venue?.hostName || 'Punjab Tianjin University of Technology (PTUT)'}, Lahore, Pakistan.
Address: ${sc.venue?.hostAddress || 'Civil Defence Road, Block 1, Sector C-II, Township, Lahore 54770'}.
Dates: ${confRange}.
Format: ${sc.venue?.modeValue || 'Hybrid'} conference supporting both in-person presentation and ${sc.venue?.modeLabel || 'online option'}.
About: ${(sc.home?.aboutParagraphs || []).join(' ').replaceAll('%%DATE_CONFERENCE_RANGE%%', confRange)}
Presenting Limit: A person can present at most two papers at ${confName}.
Conference Secretariat & Contact Details:
- Official Email: ${contactEmail}
- Secretariat Phone: ${contactPhone} (${sc.general?.shortLocation || 'PTUT Lahore'})`
  });

  // 2. Important Dates & Submission Deadlines
  docs.push({
    id: 'sited-dates',
    title: `Important Dates & Deadlines for ${confName}`,
    category: 'Important Dates',
    type: 'core_page',
    url: '/dates-fees',
    priority: 10,
    tags: [
      'dates',
      'deadlines',
      'abstract deadline',
      'abstract decisions',
      'full paper deadline',
      'early bird',
      'paper decisions',
      'camera ready',
      'onsite registration',
      'conference dates',
      absDue.toLowerCase(),
      absDec.toLowerCase(),
      fullDue.toLowerCase(),
      earlyBird.toLowerCase(),
      paperDec.toLowerCase(),
      camDue.toLowerCase(),
      confRange.toLowerCase()
    ],
    content: `${confName} Official Timeline and Key Dates (All deadlines close at 23:59 PKT, UTC+5):
- Abstract Submission Deadline: ${absDue}.
- Abstract Decisions: ${absDec}.
- Full Paper Submission Deadline: ${fullDue}.
- Early-Bird Registration Deadline: ${earlyBird}.
- Paper Decisions: ${paperDec}.
- Camera-Ready Submission Deadline: ${camDue}.
- Onsite Registration: ${confRange}.
- Conference Dates: ${confRange} (Held at PTUT Lahore, Pakistan in hybrid format).
All authors must submit by 23:59 Pakistan Standard Time on the respective dates.`
  });

  // 3. Registration Fees & Payment Policies
  docs.push({
    id: 'sited-fees',
    title: 'Registration Fees & Payment Guidelines',
    category: 'Registration & Fees',
    type: 'core_page',
    url: '/dates-fees',
    priority: 10,
    tags: ['fees', 'registration', 'payment', 'student', 'international', 'local', 'email', 'mail', 'mail id', 'contact', 'secretariat', contactEmail],
    content: `${confName} Registration Fees (Fee per paper):
- ${fees['local-author']?.label || 'Local author'} (Faculty / Industry / General): ${fees['local-author']?.amount || 'PKR 5,000'} per paper.
- ${fees['local-student']?.label || 'Local student'}: ${fees['local-student']?.amount || 'PKR 2,000'} per paper.
- ${fees['international-author']?.label || 'International author'}: ${fees['international-author']?.amount || 'US $150'} per paper.
- ${fees['international-student']?.label || 'International student'}: ${fees['international-student']?.amount || 'US $100'} per paper.

Registration Instructions & Proof of Payment:
- At least one author per accepted paper must register by ${earlyBird} (Early-Bird Registration Deadline).
${(sc.fees?.registrationNotes || []).map(n => `- ${n.replaceAll('%%SHORT_EARLY_BIRD%%', earlyBird)}`).join('\n')}
- Fee Inquiries & Secretariat Contact: Email ${contactEmail} or call ${contactPhone}.`
  });

  // 4. Call for Papers & Submission Stages
  docs.push({
    id: 'sited-submission-guidelines',
    title: 'Call for Papers & Three-Stage Submission Workflow',
    category: 'Author Guidelines',
    type: 'core_page',
    url: '/guidelines',
    priority: 10,
    tags: ['submission', 'workflow', 'stages', 'abstract', 'full paper', 'camera-ready'],
    content: `${confName} Three-Stage Submission Workflow:
Stage 1: Abstract Submission (Deadline: ${absDue})
- File format: Official Abstract Template in Microsoft Word format (.docx).
- Abstract length: strictly 200 to 300 words, formatted as a single coherent paragraph.
- Title: Up to 20 words maximum, concise and without abbreviations.
- Keywords: 4 to 6 keywords separated by semicolons.
- Requirements: No references, no figures, no tables, and no equations in the abstract.
- Authors: List all author names, affiliations, departments, institutions, cities, countries, and designated corresponding author email.
- File naming convention: Theme_Surname_Abstract.docx (for example: 7_Khan_Abstract.docx).

Stage 2: Full Paper Submission (Deadline: ${fullDue})
- File formats: Both Microsoft Word (.docx) AND PDF (.pdf) versions must be attached.
- Page limit: Exactly up to 6 pages including all figures, tables, and references.
- Page layout: A4 size, single column; margins: top/bottom 2.5 cm, left/right 2.0 cm.
- Typography: Times New Roman 11 pt for body text; paper title 16 pt bold.
- Required paper structure: Introduction, Literature Review, Methodology, Results & Discussion, Conclusion, Declarations (Ethics, AI use, Funding, Conflict of interest), References.
- Figures & Tables: Resolution 300 dpi or higher; figure captions placed below the figure, table headings placed above the table.
- Reference style: IEEE numbered citation style (APA 7th edition allowed for business, management, education, and design tracks).

Stage 3: Camera-Ready Submission (Deadline: ${camDue})
- Required files package: Final Word document (.docx), Final PDF (.pdf), Detailed response to reviewer comments (.pdf or .docx), Signed copyright form (.pdf or image), and Fee payment proof (.pdf or image).`
  });

  // 5. Peer Review Policy, Research Ethics & Turnitin Similarity
  docs.push({
    id: 'sited-ethics-review',
    title: 'Peer Review Process, Research Ethics & Similarity Policy',
    category: 'Research & Ethics',
    type: 'core_page',
    url: '/guidelines#review',
    priority: 9,
    tags: ['review', 'double-blind', 'turnitin', 'similarity', 'ethics', 'ai declaration'],
    content: `${confName} Peer Review Policy and Research Ethics:
- Double-Blind Peer Review: All submitted full papers undergo rigorous double-blind peer review by at least two independent expert reviewers.
- Anonymization: Authors must remove author names, emails, institutional affiliations, and identifying acknowledgments from the review copy.
- Review Criteria: Reviewers score papers on five criteria: Originality, Technical Quality, Clarity, Relevance to conference themes, and Significance.
- Review Decisions: Accept, Minor Revision, Major Revision, or Reject.
- Turnitin Similarity Index Requirements:
  - Overall Turnitin similarity score must be 18% or less.
  - Similarity from any single individual source must not exceed 5%.
- Originality & Prior Publication: The paper must be original work that is neither published nor currently under review by any other journal or conference.
- Generative AI Declaration: Authors must explicitly declare any use of generative AI tools in their declarations section.
- Conflicts of Interest & Funding: Authors must disclose any relevant financial interests, institutional affiliations, or conflicts.`
  });

  // 6. Conference Tracks & Thematic Areas
  const { getActiveTracks } = require('../tracks');
  const activeTracksList = [...getActiveTracks()].sort((a, b) => Number(a.no || 0) - Number(b.no || 0));
  const trackCount = activeTracksList.length;
  const tracksSummaryBody = activeTracksList.map(t => {
    const num = String(t.no || '').padStart(2, '0');
    const topicsStr = Array.isArray(t.topics) && t.topics.length ? t.topics.slice(0, 6).join(', ') : (t.summary || t.overview || '');
    const cleanTitle = String(t.title || '').replace(/^track\s*\d+[\.\:\-]?\s*/i, '').replace(/^\d+[\.\:\-]?\s*/, '').trim();
    return `${parseInt(t.no, 10)}. Track ${num}: ${cleanTitle}\n- Track Chair: ${t.chair || 'Designated Chair'}\n- Scope & Topics: ${topicsStr}.`;
  }).join('\n\n');

  docs.push({
    id: 'sited-tracks-summary',
    title: `The ${trackCount} ${confName} Conference Tracks & Research Scopes`,
    category: 'Conference Tracks',
    type: 'core_page',
    url: '/#themes',
    priority: 15,
    noSplit: true,
    tags: ['tracks', 'themes', 'topics', 'research areas', 'chairs', 'all tracks', `${trackCount} tracks`, `all ${trackCount} tracks`, 'track chairs', 'track chairs list'],
    content: `${confName} features ${trackCount} comprehensive academic tracks and designated track chairs:\n\n${tracksSummaryBody}`
  });

  // Individual Track Details (all active tracks)
  for (const t of activeTracksList) {
    const cleanTitle = String(t.title || '').replace(/^track\s*\d+[\.\:\-]?\s*/i, '').replace(/^\d+[\.\:\-]?\s*/, '').trim();
    const topicsList = Array.isArray(t.topics) ? t.topics : [];
    docs.push({
      id: `sited-track-${t.no}`,
      title: `Track ${t.no}: ${cleanTitle}`,
      category: 'Conference Tracks',
      type: 'track_detail',
      url: `/tracks/${t.slug}`,
      priority: 9,
      tags: ['track', t.no, cleanTitle.toLowerCase(), (t.chair || '').toLowerCase(), ...topicsList.map(tp => tp.toLowerCase())],
      content: `Track ${t.no}: ${cleanTitle}
Track Chair: ${t.chair}
Track Link: /tracks/${t.slug}
Summary: ${t.summary}
Detailed Overview: ${t.overview}
Topics of Interest:
${topicsList.map(tp => `- ${tp}`).join('\n')}`
    });
  }

  // 7. Venue, Accommodation, Visas & Travel
  docs.push({
    id: 'sited-venue-travel',
    title: 'Venue, Travel, Accommodation & Visa Information',
    category: 'Venue & Travel',
    type: 'core_page',
    url: '/venue',
    priority: 8,
    tags: ['venue', 'lahore', 'ptut', 'hotel', 'visa', 'transport'],
    content: `${confName} Venue & Travel Information:
Venue: ${sc.venue?.hostName || 'Punjab Tianjin University of Technology (PTUT)'}
Address: ${sc.venue?.hostAddress || 'Civil Defence Road, Block 1, Sector C-II, Township, Lahore 54770'}
Weather: ${sc.venue?.weatherTemp || '20–32°C'} (${sc.venue?.weatherLabel || 'Typical April weather'}).

Transportation:
${(sc.venue?.routes || []).map(r => `- ${r.title}: ${r.description}`).join('\n')}

Where to Stay (Recommended Hotels):
${(sc.venue?.accommodations || []).map(h => `- ${h.name} (${h.details}).`).join('\n')}
- ${sc.venue?.accommodationNoteTitle || 'Book early'}: ${sc.venue?.accommodationNoteText || 'April is a busy month. Contact the secretariat before booking.'}

Visas & Invitation Letters:
${(sc.venue?.visaItems || []).map(v => `- ${v}`).join('\n')}`
  });

  // 8. Organizing Committee & Secretariat Contacts
  const activeCommittee = committee.getActiveCommittee();
  docs.push({
    id: 'sited-committee-contact',
    title: 'Organizing Committee & Conference Secretariat Contacts',
    category: 'Organizing Committee',
    type: 'core_page',
    url: '/contact',
    priority: 10,
    tags: [
      'committee',
      'contact',
      'secretariat',
      'organizers',
      'conference chair',
      'conference co-chair',
      'chair technical program committee',
      'tpc chair',
      'conference secretary',
      'usman rashid',
      'tipu sultan',
      'zaigham mushtaq',
      'nijah akram',
      'members',
      'email',
      'mail',
      'mail id',
      'mail address',
      'email address',
      'secretariat email',
      contactEmail,
      'phone',
      'phone number',
      'contact number'
    ],
    content: `${confName} Organizing Committee & Conference Leadership (/committee):

Executive Leadership & Committee Members:
${activeCommittee.map(m => `- ${m.badge}: ${m.name}${m.role ? ` (${m.role}${m.department ? `, ${m.department}` : ''})` : ''}${m.trackTitle ? `; Track Chair for ${m.trackTitle}` : ''}${m.email ? `. Email: ${m.email}` : ''}`).join('\n')}

Organizing Committee Track Chairs:
${activeTracksList.map(t => {
  const num = String(t.no || '').padStart(2, '0');
  const cleanTitle = String(t.title || '').replace(/^track\s*\d+[\.\:\-]?\s*/i, '').replace(/^\d+[\.\:\-]?\s*/, '').trim();
  return `- ${t.chair || 'Designated Chair'} (Track Chair for Track ${num}: ${cleanTitle})`;
}).join('\n')}

Conference Secretariat & Contact Information:
- Official Email: ${contactEmail}
- Secretariat Phone: ${sc.contact?.phoneDisplay || '+92 42 9933 2438'} ${sc.contact?.phoneExt || '(Ext. 304, 104)'}
- Location: ${(sc.contact?.addressLines || []).join(' ')}
- Organisers listed on Contact Us:
${(sc.contact?.organisers || []).map(o => `- ${o.name} (${o.role}) — ${o.affiliation}${o.email ? `, ${o.email}` : ''}`).join('\n')}
- Author Assistance: Always quote your Submission ID (e.g., SITED27-0001) in any correspondence with the secretariat.`
  });

  // 9. Paper Tracking & Author Status Instructions
  docs.push({
    id: 'sited-paper-tracking',
    title: 'Paper Tracking Portal & Submission Status Guidance',
    category: 'Submission Tracking',
    type: 'core_page',
    url: '/tracker',
    priority: 9,
    tags: ['tracking', 'tracker', 'status', 'paper id', 'email', 'camera ready upload'],
    content: `${confName} Paper Tracking Portal (/tracker):
How Authors Track Their Paper:
- Go to the official Paper Tracker at /tracker.
- Enter your Submission ID (e.g. SITED27-0001) and the corresponding author's registered email address.
- The portal displays your current progress across the 5 conference stages:
  1. Abstract being screened
  2. Abstract accepted, full paper due
  3. Full paper in peer review (under review / revisions)
  4. Accepted, camera-ready due
  5. Confirmed for the proceedings
- The tracker is also where authors upload:
  - Full paper Word & PDF files when abstract is accepted.
  - Revised paper and responses to reviewer comments when revisions are requested.
  - Final camera-ready files, copyright agreement, and fee payment proof.
Note: For privacy and confidentiality reasons, the AI chatbot does not display private paper details or reviews. Authors must check the secure Paper Tracker page directly.`
  });

  return docs;
}

module.exports = { getDefaultDocuments };

