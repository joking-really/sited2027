// Author tracking page: look up by ID + email, show progress, reviews and the next upload.
document.addEventListener('DOMContentLoaded', async () => {
  const { api, escapeHtml: e, formatDate, noticeHtml, FILE_LABELS, FEE_STATUS, pill, clearTrackingStorage, clearClientSessionState } = window.SITED;
  const form = document.getElementById('trackForm');
  const notice = document.getElementById('trackNotice');
  const result = document.getElementById('result');
  const clearBtn = document.getElementById('trackClearBtn');
  const sessionBanner = document.getElementById('trackerSessionBanner');
  const sessionText = document.getElementById('trackerSessionText');
  const logoutBtn = document.getElementById('trackerLogoutBtn');
  const STEPS = ['Abstract', 'Full paper', 'Peer review', 'Camera-ready', 'Confirmed'];
  let current = null;
  let currentSessionUser = null;

  // Purge any legacy localStorage tracking entries so stale data never persists across browser sessions.
  try {
    localStorage.removeItem('sited27-last');
    localStorage.removeItem('cited27-last');
  } catch { /* ignore */ }

  let dates = {
    abstractDecisions: '2027-01-07',
    fullPaperDeadline: '2027-01-31',
    paperDecisions: '2027-02-14',
    cameraReadyDeadline: '2027-02-27'
  };
  const [metaRes, meRes] = await Promise.allSettled([api('/api/meta'), api('/api/auth/me')]);
  if (metaRes.status === 'fulfilled' && metaRes.value?.dates) {
    dates = { ...dates, ...metaRes.value.dates };
  }
  if (meRes.status === 'fulfilled' && meRes.value?.username) {
    currentSessionUser = meRes.value;
    if (sessionBanner && sessionText) {
      sessionText.textContent = `Signed in as ${currentSessionUser.name || currentSessionUser.username} (${currentSessionUser.email || currentSessionUser.username})`;
      sessionBanner.hidden = false;
    }
  } else {
    // No active authenticated session — clear any leftover tracking state from a prior session.
    clearTrackingStorage();
  }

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

  function clearTrackingDisplay({ clearUrl = true } = {}) {
    current = null;
    if (form) {
      form.id.value = '';
      form.email.value = '';
    }
    if (result) result.innerHTML = '';
    if (notice) {
      notice.hidden = true;
      notice.innerHTML = '';
    }
    clearTrackingStorage();
    if (clearUrl && window.location.search) {
      try { window.history?.replaceState?.(null, '', '/tracker'); } catch { /* ignore */ }
    }
  }

  // Prefill from ?id= or active sessionStorage only if owned by the current authenticated session.
  const params = new URLSearchParams(location.search);
  let last = {};
  try { last = JSON.parse(sessionStorage.getItem('sited27-last') || '{}'); } catch { /* ignore */ }
  if (last.owner && currentSessionUser?.username && last.owner !== currentSessionUser.username) {
    last = {};
    clearTrackingStorage();
  }
  const paramId = params.get('id') || '';
  form.id.value = paramId || (currentSessionUser ? (last.id || '') : '');
  if ((!paramId || paramId === last.id) && last.email && (!last.owner || last.owner === currentSessionUser?.username)) {
    form.email.value = last.email;
  }
  if (form.id.value && form.email.value) lookup();

  form.addEventListener('submit', event => {
    event.preventDefault();
    lookup();
  });

  clearBtn?.addEventListener('click', () => {
    clearTrackingDisplay();
  });

  logoutBtn?.addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    currentSessionUser = null;
    if (sessionBanner) sessionBanner.hidden = true;
    clearClientSessionState();
    clearTrackingDisplay();
    location.replace('/login');
  });

  async function lookup() {
    const button = document.getElementById('trackBtn');
    button.disabled = true;
    notice.hidden = true;
    try {
      render(await api('/api/track', { method: 'POST', body: { id: form.id.value.trim(), email: form.email.value.trim() } }));
      try {
        sessionStorage.setItem('sited27-last', JSON.stringify({
          id: current.id,
          email: current.contact.email,
          owner: currentSessionUser?.username || ''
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

  const stripLeadingSlash = val => String(val || '').replace(/^[\\/]+\s*/, '');

  function render(view) {
    current = view;
    const [tone, text] = GUIDANCE[view.status];
    const fee = FEE_STATUS[view.fee.status];
    const presentationText = [view.format, (view.mode || '').toLowerCase()].filter(Boolean).join(', ');
    result.innerHTML = `
      <article class="card">
        <div class="paper-head">
          <div>
            <span class="id-chip">${e(view.id)}</span>
            <h2>${e(stripLeadingSlash(view.title))}</h2>
            <p class="meta-line">
              <span class="pill pill--info">${e(stripLeadingSlash(view.theme))}</span>
              <span class="pill pill--info">${e(stripLeadingSlash(view.paperType))}</span>
              ${presentationText ? `<span class="pill pill--info">${e(presentationText)}</span>` : ''}
            </p>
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
