// Author tracking page: look up by ID + email, show progress, reviews and the next upload.
document.addEventListener('DOMContentLoaded', async () => {
  const { api, escapeHtml: e, formatDate, noticeHtml, FILE_LABELS, FEE_STATUS, pill } = window.SITED;
  const form = document.getElementById('trackForm');
  const notice = document.getElementById('trackNotice');
  const result = document.getElementById('result');
  const STEPS = ['Abstract', 'Full paper', 'Peer review', 'Camera-ready', 'Confirmed'];
  let current = null;
  let sessionUser = null;
  let trackedWhileAuthenticated = false;
  let trackedUsername = null;

  const STORAGE_KEYS = ['sited27-last', 'cited27-last'];

  function clearStoredTracking() {
    for (const key of STORAGE_KEYS) {
      try { sessionStorage.removeItem(key); } catch { /* ignore */ }
      try { localStorage.removeItem(key); } catch { /* ignore */ }
    }
  }

  function readStoredTracking() {
    for (const store of [sessionStorage, localStorage]) {
      for (const key of STORAGE_KEYS) {
        try {
          const raw = store.getItem(key);
          if (raw) return JSON.parse(raw);
        } catch { /* ignore */ }
      }
    }
    return {};
  }

  function clearTrackingUI({ clearUrl = false } = {}) {
    current = null;
    trackedWhileAuthenticated = false;
    trackedUsername = null;
    form.id.value = '';
    form.email.value = '';
    result.innerHTML = '';
    notice.innerHTML = '';
    notice.hidden = true;
    clearStoredTracking();
    if (clearUrl && location.search && window.history?.replaceState) {
      window.history.replaceState(null, '', location.pathname);
    }
  }

  async function fetchCurrentUser() {
    try {
      const user = await api('/api/auth/me');
      return (user && user.username) ? user : null;
    } catch {
      return null;
    }
  }

  let dates = {
    abstractDecisions: '2027-01-07',
    fullPaperDeadline: '2027-01-31',
    paperDecisions: '2027-02-14',
    cameraReadyDeadline: '2027-02-27'
  };
  try {
    const [meta, me] = await Promise.all([
      api('/api/meta').catch(() => null),
      fetchCurrentUser()
    ]);
    if (meta && meta.dates) dates = { ...dates, ...meta.dates };
    sessionUser = me;
  } catch { /* fallback to defaults */ }

  const fmtHuman = ymd => {
    if (!ymd) return '—';
    const d = new Date(`${ymd}T12:00:00Z`);
    return isNaN(d.getTime()) ? ymd : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  };

  const GUIDANCE = {
    abstract_review: ['info', `Abstract under screening. Decisions by ${fmtHuman(dates.abstractDecisions)}.`],
    abstract_declined: ['bad', 'Abstract not accepted. See the committee note below.'],
    full_paper_due: ['ok', `Abstract accepted. Upload your full paper (Word + PDF) by ${fmtHuman(dates.fullPaperDeadline)}. Remove author names from the PDF.`],
    under_review: ['info', `Under double-blind review. Decisions by ${fmtHuman(dates.paperDecisions)}.`],
    minor_revision: ['warn', 'Minor revision requested. Upload the revised paper with a response to reviewers.'],
    major_revision: ['warn', 'Major revision requested. Upload the revised paper with a response to reviewers.'],
    rejected: ['bad', 'Paper not accepted. Reviewer comments are below.'],
    accepted: ['ok', `Paper accepted. Upload camera-ready files by ${fmtHuman(dates.cameraReadyDeadline)}.`],
    camera_ready_track_check: ['info', 'Camera-ready files received. Track Chair verification in progress.'],
    camera_ready_admin_check: ['info', 'Track verification complete. Final proceedings confirmation in progress.'],
    camera_ready_check: ['info', 'Camera-ready files received and under check.'],
    confirmed: ['ok', 'Confirmed for presentation and the proceedings.']
  };

  // Prefill from ?id= or from the current session's tracked submission (only if auth state matches).
  const params = new URLSearchParams(location.search);
  let last = readStoredTracking();
  if (last.authenticated || last.username) {
    if (!sessionUser || (last.username && sessionUser.username !== last.username)) {
      clearStoredTracking();
      last = {};
    } else {
      // Migrate away from persistent localStorage so fresh sessions stay clean
      try { localStorage.removeItem('sited27-last'); localStorage.removeItem('cited27-last'); } catch { /* ignore */ }
    }
  }
  form.id.value = params.get('id') || last.id || '';
  if (!params.get('id') || params.get('id') === last.id) form.email.value = last.email || '';
  if (form.id.value && form.email.value) lookup();

  async function verifyAuthSessionStillValid() {
    const nowUser = await fetchCurrentUser();
    const hadAuthSession = trackedWhileAuthenticated || Boolean(readStoredTracking().authenticated);
    if (hadAuthSession && (!nowUser || (trackedUsername && nowUser.username !== trackedUsername))) {
      clearTrackingUI({ clearUrl: true });
    }
    sessionUser = nowUser;
  }

  window.addEventListener('pageshow', event => {
    if (event.persisted) verifyAuthSessionStillValid();
  });
  window.addEventListener('focus', () => {
    if (trackedWhileAuthenticated || current) verifyAuthSessionStillValid();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && (trackedWhileAuthenticated || current)) {
      verifyAuthSessionStillValid();
    }
  });
  window.addEventListener('storage', event => {
    if (event.key === 'sited27-logout-at' || (event.key === 'sited27-last' && !event.newValue)) {
      verifyAuthSessionStillValid();
    }
  });

  form.addEventListener('submit', event => {
    event.preventDefault();
    lookup();
  });

  async function lookup() {
    const button = document.getElementById('trackBtn');
    button.disabled = true;
    notice.hidden = true;
    try {
      sessionUser = await fetchCurrentUser();
      render(await api('/api/track', { method: 'POST', body: { id: form.id.value.trim(), email: form.email.value.trim() } }));
      trackedWhileAuthenticated = Boolean(sessionUser?.username);
      trackedUsername = sessionUser?.username || null;
      try {
        localStorage.removeItem('sited27-last');
        localStorage.removeItem('cited27-last');
        sessionStorage.setItem('sited27-last', JSON.stringify({
          id: current.id,
          email: current.contact?.email || form.email.value.trim(),
          username: trackedUsername,
          authenticated: trackedWhileAuthenticated
        }));
      } catch { /* ignore */ }
    } catch (error) {
      result.innerHTML = '';
      notice.innerHTML = noticeHtml(error);
      notice.hidden = false;
    } finally {
      button.disabled = false;
    }
  }

  function progressHtml(view) {
    return `<ol class="progress" aria-label="Progress">${STEPS.map((label, i) => {
      const n = i + 1;
      let cls = n < view.step || view.status === 'confirmed' ? 'is-done' : n === view.step ? (view.closed ? 'is-stopped' : 'is-current') : '';
      return `<li class="${cls}"${n === view.step ? ' aria-current="step"' : ''}>${label}</li>`;
    }).join('')}</ol>`;
  }

  function fileField(name, label, accept, hint) {
    return `<div class="field"><label for="${name}">${label}</label><div class="file-input"><input type="file" id="${name}" name="${name}" accept="${accept}">${hint ? `<p class="hint">${hint}</p>` : ''}</div></div>`;
  }

  function actionHtml(view) {
    if (['full_paper_due', 'minor_revision', 'major_revision'].includes(view.status)) {
      const revision = view.status !== 'full_paper_due';
      return `<form class="card card--accent" id="uploadForm" data-endpoint="paper">
        <h3>${revision ? 'Upload your revised paper' : 'Upload your full paper'}</h3>
        <p class="muted small"><a href="/downloads/SITED2027_Full_Paper_Template.docx" download>Full Paper Template</a> &middot; 6 pages &middot; <span class="naming">${e(view.theme.split('.')[0])}_Surname_FullPaper</span></p>
        <div class="form-row">
          ${fileField('paperDocx', 'Word version (.docx)', '.docx')}
          ${fileField('paperPdf', 'PDF, anonymised (.pdf)', '.pdf')}
        </div>
        ${revision ? fileField('response', 'Response to reviewers (.pdf or .docx)', '.pdf,.docx') : ''}
        <div class="form-actions"><button class="btn btn--primary" type="submit">Upload ${revision ? 'revision' : 'full paper'}</button></div>
      </form>`;
    }
    if (view.status === 'accepted') {
      return `<form class="card card--accent" id="uploadForm" data-endpoint="camera-ready">
        <h3>Send your camera-ready files</h3>
        <p class="muted small">All five files required.</p>
        <div class="form-row">
          ${fileField('finalDocx', 'Final paper (.docx)', '.docx')}
          ${fileField('finalPdf', 'Final paper (.pdf)', '.pdf')}
        </div>
        ${fileField('response', 'Response to reviewers (.pdf or .docx)', '.pdf,.docx')}
        <div class="form-row">
          ${fileField('copyright', 'Signed copyright form', '.pdf,.jpg,.jpeg,.png')}
          ${fileField('feeProof', `Proof of payment (${e(view.fee.amount)})`, '.pdf,.jpg,.jpeg,.png')}
        </div>
        <div class="form-actions"><button class="btn btn--primary" type="submit">Send camera-ready files</button></div>
      </form>`;
    }
    return '';
  }

  function reviewsHtml(view) {
    if (!view.reviews.length) return '';
    const rounds = [...new Set(view.reviews.map(r => r.round))].sort((a, b) => b - a);
    return `<section class="card"><h3>Reviewer comments</h3>${rounds.map(round => view.reviews.filter(r => r.round === round).map(r => `
      <div class="review">
        <p style="margin:0"><strong>${e(r.reviewer)}</strong> <span class="muted small">&middot; version ${r.round} &middot; recommends ${e(r.recommendation.toLowerCase())}</span></p>
        <div class="scores">${r.scores.map(s => `<span class="score">${e(s.label)} <b>${s.value}</b></span>`).join('')}<span class="score">average <b>${r.average}</b></span></div>
        <p style="white-space:pre-line">${e(r.comments)}</p>
      </div>`).join('')).join('')}</section>`;
  }

  function render(view) {
    current = view;
    const [tone, text] = GUIDANCE[view.status];
    const fee = FEE_STATUS[view.fee.status];
    result.innerHTML = `
      <article class="card">
        <div class="paper-head">
          <div>
            <span class="id-chip">${e(view.id)}</span>
            <h2>${e(view.title)}</h2>
            <p class="meta-line"><span>${e(view.theme)}</span><span>${e(view.paperType)}</span><span>${e(view.format)}, ${e(view.mode.toLowerCase())}</span></p>
          </div>
          ${pill(view.label, view.tone)}
        </div>
        ${progressHtml(view)}
        <div class="notice notice--${tone}" style="margin-top:1.2rem"><p>${e(text)}</p></div>
      </article>
      <div id="uploadNotice" class="notice" role="alert" hidden></div>
      ${actionHtml(view)}
      ${reviewsHtml(view)}
      <div class="grid-2">
        <section class="card">
          <h3>Registration fee</h3>
          <p class="fee-tile__amount" style="margin:0">${e(view.fee.amount)}</p>
          <p class="muted small">${e(view.fee.label)}, per paper</p>
          ${pill(fee.text, fee.tone)}
        </section>
        <section class="card">
          <h3>Files on record</h3>
          <ul class="file-list">${view.files.map(f => `<li><span>${e(FILE_LABELS[f.kind] || f.kind)}${f.round ? ` <span class="muted small">v${f.round}</span>` : ''}</span><span class="muted small">${formatDate(f.uploadedAt)}</span></li>`).join('')}</ul>
        </section>
      </div>
      <section class="card">
        <h3>History</h3>
        <ol class="history">${view.history.slice().reverse().map(h => `<li><time datetime="${e(h.at)}">${formatDate(h.at, true)}</time>${e(h.text)}${h.note ? `<blockquote><strong>Note from the committee:</strong> ${e(h.note)}</blockquote>` : ''}</li>`).join('')}</ol>
      </section>`;

    document.getElementById('uploadForm')?.addEventListener('submit', upload);
  }

  async function upload(event) {
    event.preventDefault();
    const uploadForm = event.currentTarget;
    const uploadNotice = document.getElementById('uploadNotice');
    const button = uploadForm.querySelector('button[type="submit"]');
    const data = new FormData();
    data.append('email', current.contact.email);
    for (const input of uploadForm.querySelectorAll('input[type="file"]')) if (input.files[0]) data.append(input.name, input.files[0]);

    button.disabled = true;
    const label = button.textContent;
    button.innerHTML = '<span class="spinner" aria-hidden="true"></span> Uploading…';
    try {
      render(await api(`/api/track/${encodeURIComponent(current.id)}/${uploadForm.dataset.endpoint}`, { body: data }));
      const done = document.getElementById('uploadNotice');
      done.className = 'notice notice--ok';
      done.innerHTML = '<p><strong>Files uploaded.</strong></p>';
      done.hidden = false;
      done.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (error) {
      uploadNotice.className = 'notice notice--bad';
      uploadNotice.innerHTML = noticeHtml(error);
      uploadNotice.hidden = false;
      button.disabled = false;
      button.textContent = label;
    }
  }
});
