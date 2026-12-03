// Shared helpers for every page: navigation, deadline labels and a small API client.
window.SITED = window.CITED = (function () {
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  async function api(url, { method, body } = {}) {
    const options = { method: method || (body === undefined ? 'GET' : 'POST'), headers: {}, credentials: 'same-origin' };
    if (body instanceof FormData) options.body = body;
    else if (body !== undefined) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    let response;
    try {
      response = await fetch(url, options);
    } catch {
      throw Object.assign(new Error("We couldn't reach the server. Check your connection and try again."), { status: 0 });
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data.error || `Request failed (${response.status}).`), { status: response.status, problems: data.problems });
    return data;
  }

  const formatDate = (iso, withTime) => {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    const str = d.toLocaleString('en-GB', withTime
      ? { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true }
      : { day: 'numeric', month: 'short', year: 'numeric' });
    return str.replace(/([ap]m)$/i, m => m.toUpperCase());
  };

  const formatSize = bytes => bytes > 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

  // Deadlines are 23:59 Pakistan time (UTC+5). Dates in the HTML are written as YYYY-MM-DD.
  const deadline = ymd => new Date(`${ymd}T23:59:00+05:00`);

  function daysUntil(ymd) {
    return Math.ceil((deadline(ymd) - Date.now()) / 86400000);
  }

  function noticeHtml(error) {
    const list = error.problems?.length ? `<ul>${error.problems.map(p => `<li>${escapeHtml(p)}</li>`).join('')}</ul>` : '';
    return `<p><strong>${escapeHtml(error.message)}</strong></p>${list}`;
  }

  const FILE_LABELS = {
    abstract: 'Initial Abstract (DOCX)',
    'initial-pdf': 'Initial Submission (PDF)',
    'paper-docx': 'Full paper (Word)',
    'paper-pdf': 'Full paper (PDF)',
    response: 'Response to reviewers',
    'final-docx': 'Camera-ready paper (Word)',
    'final-pdf': 'Camera-ready paper (PDF)',
    'final-response': 'Final response to reviewers',
    copyright: 'Signed copyright form',
    'fee-proof': 'Proof of payment'
  };

  const FEE_STATUS = {
    unpaid: { text: 'Not paid yet', tone: '' },
    proof_uploaded: { text: 'Proof received, being checked', tone: 'warn' },
    verified: { text: 'Verified', tone: 'ok' }
  };

  const pill = (text, tone) => `<span class="pill${tone ? ` pill--${tone}` : ''}">${escapeHtml(text)}</span>`;

  function clearTrackingStorage() {
    const keys = ['sited27-last', 'cited27-last'];
    for (const store of [window.localStorage, window.sessionStorage]) {
      if (!store) continue;
      for (const k of keys) {
        try { store.removeItem(k); } catch { /* ignore */ }
      }
    }
  }

  function clearClientSessionState() {
    clearTrackingStorage();
    const extraKeys = ['sited27-abstract-draft', 'cited27-abstract-draft', 'sited_conv_id', 'sited_conv_hist'];
    for (const store of [window.localStorage, window.sessionStorage]) {
      if (!store) continue;
      for (const k of extraKeys) {
        try { store.removeItem(k); } catch { /* ignore */ }
      }
      try {
        for (let i = store.length - 1; i >= 0; i--) {
          const key = store.key(i);
          if (key && (key.startsWith('sited_review_draft_') || key.startsWith('sited27-'))) {
            store.removeItem(key);
          }
        }
      } catch { /* ignore */ }
    }
  }

  return {
    escapeHtml, api, formatDate, formatSize, deadline, daysUntil, noticeHtml,
    FILE_LABELS, FEE_STATUS, pill, clearTrackingStorage, clearClientSessionState
  };
})();

document.addEventListener('DOMContentLoaded', () => {
  const page = document.body.dataset.page;
  document.querySelectorAll(`[data-nav="${page}"]`).forEach(link => link.setAttribute('aria-current', 'page'));

  const toggle = document.querySelector('.nav-toggle');
  const nav = document.getElementById('site-nav');
  toggle?.addEventListener('click', () => {
    const open = nav.classList.toggle('is-open');
    toggle.setAttribute('aria-expanded', String(open));
  });
  // close mobile nav when clicking outside or pressing Escape
  document.addEventListener('click', (e) => {
    if (nav?.classList.contains('is-open') && !nav.contains(e.target) && !toggle?.contains(e.target)) {
      nav.classList.remove('is-open');
      toggle?.setAttribute('aria-expanded', 'false');
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && nav?.classList.contains('is-open')) {
      nav.classList.remove('is-open');
      toggle?.setAttribute('aria-expanded', 'false');
      toggle?.focus();
    }
  });
  nav?.querySelectorAll('a').forEach(link => {
    link.addEventListener('click', () => {
      if (window.innerWidth <= 1180) {
        nav.classList.remove('is-open');
        toggle?.setAttribute('aria-expanded', 'false');
      }
    });
  });

  // "Abstracts close in 42 days" style labels.
  function refreshCountdowns() {
    document.querySelectorAll('[data-countdown]').forEach(el => {
      const days = SITED.daysUntil(el.dataset.countdown);
      const what = el.dataset.what || 'Deadline';
      el.textContent = days > 1 ? `${what} in ${days} days` : days === 1 ? `${what} tomorrow` : days === 0 ? `${what} today` : `${what} has passed`;
    });
  }
  refreshCountdowns();

  // Mark past and next milestones on each dates timeline.
  function refreshTimelines() {
    document.querySelectorAll('.timeline').forEach(list => {
      let nextFound = false;
      list.querySelectorAll('[data-date]').forEach(li => {
        li.classList.remove('is-past', 'is-next');
        if (SITED.deadline(li.dataset.date) < Date.now()) li.classList.add('is-past');
        else if (!nextFound) { li.classList.add('is-next'); nextFound = true; }
      });
    });
  }
  refreshTimelines();

  // Dynamically synchronize live conference dates from backend configuration
  (async function syncConferenceDates() {
    try {
      const meta = await SITED.api('/api/meta');
      const dates = meta?.dates || meta?.settings?.dates;
      if (!dates) return;

      if (dates.abstractDeadline) {
        document.querySelectorAll('[data-countdown]').forEach(el => {
          el.dataset.countdown = dates.abstractDeadline;
        });
        refreshCountdowns();
      }

      // Update timeline elements dynamically
      const dateMap = {
        '2026-12-31': dates.abstractDeadline,
        '2027-01-07': dates.abstractDecisions,
        '2027-01-31': dates.fullPaperDeadline,
        '2027-02-10': dates.earlyBird,
        '2027-02-14': dates.paperDecisions,
        '2027-02-27': dates.cameraReadyDeadline,
        '2027-04-08': dates.onsiteRegistration,
        '2027-04-09': dates.conferenceEnd
      };

      document.querySelectorAll('.timeline li[data-date]').forEach(li => {
        const currentVal = li.dataset.date;
        if (dateMap[currentVal] && dateMap[currentVal] !== currentVal) {
          li.dataset.date = dateMap[currentVal];
          const time = li.querySelector('time');
          if (time) {
            time.setAttribute('datetime', dateMap[currentVal]);
            time.textContent = SITED.formatDate(dateMap[currentVal]);
          }
        }
      });
      refreshTimelines();
    } catch (_) {
      // Graceful fallback to initial static markup
    }
  })();

  const header = document.querySelector('.site-header');
  const onScroll = () => header?.classList.toggle('is-scrolled', window.scrollY > 8);
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // Scroll reveal. Siblings in a grid get a small stagger; the class is removed afterwards so hover transitions stay snappy.
  if (document.documentElement.classList.contains('js-motion')) {
    const targets = document.querySelectorAll('main .section__head, main .card, main .theme-card, main .fee-tile, main .fact, main .route, main .sight, main .download, main .timeline li, main .note-card, main .cta-band, main .prose > h2, main .table-wrap, main .map-frame');
    const seen = new Map();
    targets.forEach(el => {
      const index = seen.get(el.parentElement) || 0;
      seen.set(el.parentElement, index + 1);
      el.style.setProperty('--delay', `${Math.min(index, 6) * 70}ms`);
      el.classList.add('reveal');
    });
    const observer = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        const el = entry.target;
        observer.unobserve(el);
        el.classList.add('is-visible');
        const done = event => {
          if (event.target !== el) return; // ignore transitions bubbling up from children
          el.removeEventListener('transitionend', done);
          el.classList.remove('reveal', 'is-visible');
          el.style.removeProperty('--delay');
        };
        el.addEventListener('transitionend', done);
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    targets.forEach(el => observer.observe(el));
  }

  // Highlight the section currently being read in the guidelines contents list.
  const tocLinks = [...document.querySelectorAll('.toc a[href^="#"]')];
  if (tocLinks.length && window.IntersectionObserver) {
    const byId = new Map(tocLinks.map(a => [a.getAttribute('href').slice(1), a]));
    const spy = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        tocLinks.forEach(a => a.classList.remove('is-active'));
        byId.get(entry.target.id)?.classList.add('is-active');
      });
    }, { rootMargin: '-20% 0px -70% 0px' });
    byId.forEach((link, id) => { const target = document.getElementById(id); if (target) spy.observe(target); });
  }

  // Menu bar: one indicator bar glides to the hovered link and settles back on the current page.
  const siteNav = document.getElementById('site-nav');
  const navLinksContainer = siteNav ? siteNav.querySelector('.nav-links') || siteNav : null;
  if (navLinksContainer) {
    const bar = document.createElement('span');
    bar.className = 'nav-indicator is-instant';
    bar.setAttribute('aria-hidden', 'true');
    navLinksContainer.appendChild(bar);
    navLinksContainer.classList.add('has-indicator');
    const current = navLinksContainer.querySelector('a[aria-current="page"]:not(.btn)');
    const PAD = 12; // matches the links' horizontal padding (0.75rem = 12px)
    const moveTo = link => {
      if (!link || window.innerWidth <= 1180) { bar.style.opacity = '0'; return; }
      bar.style.opacity = '1';
      bar.style.width = `${link.offsetWidth - PAD * 2}px`;
      bar.style.transform = `translateX(${link.offsetLeft + PAD}px)`;
    };
    navLinksContainer.querySelectorAll('a:not(.btn)').forEach(link => {
      link.addEventListener('mouseenter', () => moveTo(link));
      link.addEventListener('focus', () => moveTo(link));
    });
    navLinksContainer.addEventListener('mouseleave', () => moveTo(current));
    navLinksContainer.addEventListener('focusout', event => { if (!navLinksContainer.contains(event.relatedTarget)) moveTo(current); });
    window.addEventListener('resize', () => moveTo(current));
    moveTo(current);
    // Re-measure once web fonts have loaded, then enable the glide.
    (document.fonts?.ready || Promise.resolve()).then(() => {
      moveTo(current);
      requestAnimationFrame(() => bar.classList.remove('is-instant'));
    });
  }

  // Conference tracks: each card opens a panel that slides up with its topics.
  const tracks = [...document.querySelectorAll('.theme-card[data-track]')];
  if (!tracks.length) return;
  const setTrack = (card, open) => {
    card.classList.toggle('is-open', open);
    card.querySelector('.theme-card__open').setAttribute('aria-expanded', String(open));
    const panel = card.querySelector('.theme-card__panel');
    panel.inert = !open;
    if (open) panel.querySelector('.theme-card__close').focus({ preventScroll: true });
  };
  tracks.forEach(card => {
    card.querySelector('.theme-card__open').addEventListener('click', () => {
      tracks.forEach(other => { if (other !== card && other.classList.contains('is-open')) setTrack(other, false); });
      setTrack(card, !card.classList.contains('is-open'));
    });
    card.querySelector('.theme-card__close').addEventListener('click', () => {
      setTrack(card, false);
      card.querySelector('.theme-card__open').focus({ preventScroll: true });
    });
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const open = tracks.find(card => card.classList.contains('is-open'));
    if (!open) return;
    setTrack(open, false);
    open.querySelector('.theme-card__open').focus({ preventScroll: true });
  });
});
