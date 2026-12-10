// Official baseline SITED 2027 knowledge documents
const { TRACKS } = require('../tracks');
const C = require('../conference');
const conferenceSettings = require('../conferenceSettings');

function getDefaultDocuments() {
  const docs = [];
  const settings = conferenceSettings.getSettings();
  const d = settings.dates || {};
  const confName = settings.conferenceName || 'SITED 2027';
  const contactEmail = settings.contactEmail || 'sited@ptut.edu.pk';
  const contactPhone = settings.contactPhone || '+92 42 9933 2438 (Ext. 304)';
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
    content: `${confName}: International Conference on Integrated Approaches to Technology, Education and Development.
Location: Punjab Tianjin University of Technology (PTUT), Lahore, Pakistan.
Address: Civil Defence Road, Block 1, Sector C-II, Township, Lahore 54770.
Dates: ${confRange}.
Format: Hybrid conference supporting both in-person presentation at PTUT Lahore and online presentation for remote participants.
Conference Objectives: ${confName} brings together researchers, engineers, educators, and industry leaders to discuss technological advances, sustainable development, smart manufacturing, computing, and educational innovations.
Presenting Limit: A person can present at most two papers at ${confName}.
Website: Official conference portal provides paper submission, online paper tracking, author guidelines, track listings, and registration details.
Conference Secretariat & Contact Details:
- Official Email: ${contactEmail}
- Secretariat Phone: ${contactPhone} (PTUT Lahore)`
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
- Local Author (Faculty / Industry / General): PKR 5,000 per paper.
- Local Student: PKR 2,000 per paper.
- International Author: US $150 per paper.
- International Student: US $100 per paper.

Registration Instructions & Proof of Payment:
- At least one author per accepted paper must register by ${earlyBird} (Early-Bird Registration Deadline).
- Student registrants must provide verified proof of current university enrolment (such as a valid student ID card or official university letter).
- Official bank payment instructions are issued directly with paper acceptance notifications.
- Authors must upload their fee payment receipt/proof along with the camera-ready submission package via the online paper tracking portal.
- Payment verification is conducted by the SITED organizing committee.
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
  const activeTracksList = getActiveTracks();
  const tracksSummaryBody = activeTracksList.map(t => {
    const num = String(t.no || '').padStart(2, '0');
    const topicsStr = Array.isArray(t.topics) ? t.topics.slice(0, 6).join(', ') : (t.summary || t.overview || '');
    const cleanTitle = String(t.title || '').replace(/^track\s*\d+[\.\:\-]?\s*/i, '').replace(/^\d+[\.\:\-]?\s*/, '').trim();
    return `${parseInt(t.no, 10)}. Track ${num}: ${cleanTitle}\n- Track Chair: ${t.chair || 'Designated Chair'}\n- Scope & Topics: ${topicsStr}.`;
  }).join('\n\n');

  docs.push({
    id: 'sited-tracks-summary',
    title: `The Ten ${confName} Conference Tracks & Research Scopes`,
    category: 'Conference Tracks',
    type: 'core_page',
    url: '/#themes',
    priority: 15,
    noSplit: true,
    tags: ['tracks', 'themes', 'topics', 'research areas', 'chairs', 'all tracks', '10 tracks', 'track chairs', 'track chairs list'],
    content: `${confName} features 10 comprehensive academic tracks and designated track chairs:\n\n${tracksSummaryBody}`
  });

  // Individual Track Details (1-10)
  for (const t of TRACKS) {
    const cleanTitle = String(t.title || '').replace(/^track\s*\d+[\.\:\-]?\s*/i, '').replace(/^\d+[\.\:\-]?\s*/, '').trim();
    docs.push({
      id: `sited-track-${t.no}`,
      title: `Track ${t.no}: ${cleanTitle}`,
      category: 'Conference Tracks',
      type: 'track_detail',
      url: `/tracks/${t.slug}`,
      priority: 9,
      tags: ['track', t.no, cleanTitle.toLowerCase(), (t.chair || '').toLowerCase(), ...t.topics.map(tp => tp.toLowerCase())],
      content: `Track ${t.no}: ${cleanTitle}
Track Chair: ${t.chair}
Track Link: /tracks/${t.slug}
Summary: ${t.summary}
Detailed Overview: ${t.overview}
Topics of Interest:
${t.topics.map(tp => `- ${tp}`).join('\n')}`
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
Venue: Punjab Tianjin University of Technology (PTUT)
Address: Civil Defence Road, Block 1, Sector C-II, Township, Lahore 54770, Punjab, Pakistan.
Facilities: Air-conditioned lecture auditoriums, multimedia presentation halls, exhibition zones, Wi-Fi connectivity, prayer rooms, cafeteria, and conference dining.

Transportation in Lahore:
- From Allama Iqbal International Airport (LHE): Approximately 25–35 minutes by ride-hailing taxi (Careem, Uber, Indrive).
- From Lahore Junction Railway Station: Approximately 30–40 minutes.
- Public Transit: Lahore Speedo Bus routes and Orange Line Metro Train connections nearby.

Where to Stay (Recommended Hotels):
- Pearl Continental (PC) Lahore — The Mall, central Lahore.
- Avari Hotel — The Mall, central Lahore.
- Hotel One Garden Town — Garden Town, Lahore (budget-friendly option with easy access to Township).
- Rose Palace Hotel — Usman Block, Garden Town, Lahore (affordable stay).
- Hotel Days Inn Emporium — Johar Town, near Emporium Mall (budget-friendly, close to PTUT).
- Note: April is a busy month; contact the conference secretariat before booking.

Visas & Invitation Letters:
- International attendees require a valid Pakistani Business or Tourist/Conference Visa.
- Pakistan provides an online visa portal (Nadra Pakistan Online Visa System).
- Official invitation letters are issued by the SITED Secretariat to registered and accepted international delegates upon request.`
  });

  // 8. Organizing Committee & Secretariat Contacts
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
      'sited@ptut.edu.pk',
      'phone',
      'phone number',
      'contact number'
    ],
    content: `${confName} Organizing Committee & Conference Leadership:

Executive Leadership & Committee Designations:
- Conference Chair: Prof. Dr. Muhammad Usman Rashid (Dean, Faculty of Civil & Architectural Engineering Technology, PTUT Lahore; also Track Chair for Civil Engineering, Construction & Infrastructure Technologies). Email: usman.rashid@ptut.edu.pk.
- Conference Co-Chair: Prof. Dr. Tipu Sultan (Dean, Faculty of Electrical, Automotive & Mechanical Engineering Technology, PTUT Lahore; also Track Chair for Mechanical, Manufacturing & Industrial Technologies).
- Chair Technical Program Committee (TPC): Dr. Zaigham Mushtaq (Associate Professor & Chairperson of Department of Software and Computer Engineering Technology, PTUT Lahore; also Track Chair for Artificial Intelligence, Computing & Digital Technologies).
- Conference Secretary: Dr. Nijah Akram (Head of Department, Architecture Engineering Technology, PTUT Lahore; also Track Chair for Architecture, Built Environment & Sustainable Design; in charge of programme, review, and invitation letters). Email: akram.nijah@ptut.edu.pk.

Organizing Committee Members & Track Chairs:
- Dr. Zaigham Mushtaq (TPC Chair & Track Chair for Track 01: Artificial Intelligence, Computing & Digital Technologies)
- Dr. Hafiz Muhammad Obaid (Track Chair for Track 02: Electrical, Electronics, Automation & Smart Technologies)
- Prof. Dr. Tipu Sultan (Track Chair for Track 03: Mechanical, Manufacturing & Industrial Technologies)
- Engr. Muhammad Noman (Track Chair for Track 04: Automotive, Mobility & Transportation Technologies)
- Prof. Dr. Muhammad Usman Rashid (Conference Chair & Track Chair for Track 05: Civil Engineering, Construction & Infrastructure Technologies)
- Dr. Nijah Akram (Track Chair for Track 06: Architecture, Built Environment & Sustainable Design)
- Dr. Hafiz Abdul Muqeet (Track Chair for Track 07: Energy, Environment & Sustainable Development)
- Engr. M. Junaid Saleem (Track Chair for Track 08: Fashion Design & Textile Technology)
- Dr. Usman Ahmed (Track Chair for Track 09: Textile Engineering, Innovation, Industrial R&D)
- Dr. Ali Tabraiz (Track Chair for Track 10: Mathematics & Applied Sciences)

Conference Secretariat & Contact Information:
- Official Email: sited@ptut.edu.pk
- Secretariat Phone: +92 42 9933 2438 (Ext. 304) (PTUT Lahore)
- Alternative Extension: Ext. 104
- Location: Punjab Tianjin University of Technology (PTUT), Civil Defence Road, Block 1, Sector C-II, Township, Lahore 54770, Pakistan.
- Working hours: Monday to Friday, 09:00 to 17:00 PKT.
- Focal Persons for Submissions and Portal: Mr. Hafiz Muhammad Ateeq Ur Rehman (ateeq.rehman@ptut.edu.pk) and Mr. M. Junaid Saleem (junaid.saleem@ptut.edu.pk).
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
Note: For privacy and confidentiality reasons, ConferAI does not display private paper details or reviews. Authors must check the secure Paper Tracker page directly.`
  });

  return docs;
}

module.exports = { getDefaultDocuments };

