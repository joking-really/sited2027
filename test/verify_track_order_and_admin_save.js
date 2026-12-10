const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const tracks = require('../lib/tracks');

console.log('Testing track sequence and persistence...');

// 1. Verify getActiveTracks order
const list = tracks.getActiveTracks();
assert.equal(list.length, 10, 'Must have 10 tracks');

const expected = [
  { no: '01', chair: 'Dr. Zaigham Mushtaq', title: 'Artificial Intelligence, Computing & Digital Technologies' },
  { no: '02', chair: 'Dr. Hafiz Muhammad Obaid', title: 'Electrical, Electronics, Automation & Smart Technologies' },
  { no: '03', chair: 'Prof. Dr. Tipu Sultan', title: 'Mechanical, Manufacturing & Industrial Technologies' },
  { no: '04', chair: 'Engr. Muhammad Noman', title: 'Automotive, Mobility & Transportation Technologies' },
  { no: '05', chair: 'Prof. Dr. Muhammad Usman Rashid', title: 'Civil Engineering, Construction & Infrastructure Technologies' },
  { no: '06', chair: 'Dr. Nijah Akram', title: 'Architecture, Built Environment & Sustainable Design' },
  { no: '07', chair: 'Dr. Hafiz Abdul Muqeet', title: 'Energy, Environment & Sustainable Development' },
  { no: '08', chair: 'Engr. M. Junaid Saleem', title: 'Fashion Design & Textile Technology' },
  { no: '09', chair: 'Dr. Usman Ahmed', title: 'Textile Engineering, Innovation, Industrial R&D' },
  { no: '10', chair: 'Dr. Ali Tabraiz', title: 'Mathematics & Applied Sciences' }
];

expected.forEach((exp, idx) => {
  const trk = list[idx];
  assert.equal(trk.no, exp.no, `Track at index ${idx} must have no ${exp.no}`);
  assert.equal(trk.chair, exp.chair, `Track ${exp.no} chair must be ${exp.chair}`);
  assert.equal(trk.title, exp.title, `Track ${exp.no} title must be ${exp.title}`);
  assert.ok(!trk.title.startsWith(`${exp.no}. `), `Track ${exp.no} title must not repeat number prefix`);
  console.log(`[PASS] Track ${trk.no}: ${trk.title} (Chair: ${trk.chair})`);
});

// 2. Test updateTrack persistence (including no, chairAccount, description, etc.)
console.log('\nTesting Admin updateTrack with changes...');
const origTrack1 = { ...tracks.findTrackBySlug('ai-computing-digital-technologies') };

const updated = tracks.updateTrack('track-01', {
  trackNo: '01',
  title: 'Artificial Intelligence, Computing & Digital Technologies (Updated)',
  chair: 'Dr. Zaigham Mushtaq',
  chairAccount: 'chair_ai',
  description: 'Updated comprehensive description for testing persistence.',
  summary: 'Updated summary.',
  topics: ['AI 1', 'AI 2']
});

assert.ok(updated, 'updateTrack should return updated track');
assert.equal(updated.title, 'Artificial Intelligence, Computing & Digital Technologies (Updated)');
assert.equal(updated.chairUsername, 'chair_ai');
assert.equal(updated.overview, 'Updated comprehensive description for testing persistence.');

// Verify it persisted in JSON file
const fileTracks = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/tracks.json'), 'utf8'));
const fileTrack1 = fileTracks.find(t => t.id === 'track-01');
assert.equal(fileTrack1.title, 'Artificial Intelligence, Computing & Digital Technologies (Updated)');
assert.equal(fileTrack1.chairUsername, 'chair_ai');
assert.equal(fileTrack1.overview, 'Updated comprehensive description for testing persistence.');
console.log('[PASS] Changes persisted cleanly to data/tracks.json');

// Restore original
tracks.updateTrack('track-01', {
  trackNo: origTrack1.no,
  title: origTrack1.title,
  chair: origTrack1.chair,
  chairAccount: origTrack1.chairUsername,
  description: origTrack1.overview,
  summary: origTrack1.summary,
  topics: origTrack1.topics
});
const restoredTracks = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/tracks.json'), 'utf8'));
assert.equal(restoredTracks.find(t => t.id === 'track-01').title, origTrack1.title);
console.log('[PASS] Restored track 01 original data cleanly');

console.log('\nAll track sequence and Admin save persistence checks passed successfully!');
