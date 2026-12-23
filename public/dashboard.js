// SITED 2027 Unified Multi-Role Conference Portal Dashboard
// Supports: Admin, Track Chair, Reviewer, and Author roles.
// Changes: Added consolidated/filtered reports, Admin multi-track/multi-chair UI, Track Chair consolidated vs individual switcher, accessible password reset modal, client pagination & search debouncing, cached API lookups, and next Track No auto-fill preventing Track 12/13 collisions.
document.addEventListener('DOMContentLoaded', async () => {
  const { api, escapeHtml: e, formatDate, formatSize, noticeHtml, FILE_LABELS, FEE_STATUS, pill, clearClientSessionState } = window.SITED;
  const notice = document.getElementById('dashNotice');
  const toastContainer = document.getElementById('toastContainer');

  function showToast(message, tone = 'info', duration = 4500) {
    if (!toastContainer) {
      if (notice) {
        notice.className = `notice notice--${tone === 'ok' ? 'ok' : tone === 'warn' ? 'warn' : 'bad'}`;
        notice.textContent = message;
        notice.hidden = false;
      }
      return;
    }
    const toast = document.createElement('div');
    toast.className = `toast-banner${tone === 'ok' ? ' toast-banner--ok' : tone === 'bad' ? ' toast-banner--bad' : tone === 'warn' ? ' toast-banner--warn' : ''}`;
    toast.setAttribute('role', tone === 'bad' ? 'alert' : 'status');
    toast.innerHTML = `<span>${e(message)}</span><button type="button" class="toast-banner__close" aria-label="Dismiss">&times;</button>`;
    toast.querySelector('.toast-banner__close').addEventListener('click', () => toast.remove());
    toastContainer.appendChild(toast);
    if (duration > 0) setTimeout(() => toast.remove(), duration);
  }

  function showFieldError(fieldOrId, msg) {
    const id = typeof fieldOrId === 'string' ? fieldOrId : fieldOrId?.id;
    const el = id ? document.getElementById(id) : null;
    if (el) el.setAttribute('aria-invalid', 'true');
    const errEl = document.getElementById(`err-${id}`);
    if (errEl) errEl.textContent = msg || '';
  }

  function clearFieldErrors(rootEl) {
    if (!rootEl) return;
    rootEl.querySelectorAll('.field-error').forEach(el => { el.textContent = ''; });
    rootEl.querySelectorAll('[aria-invalid="true"]').forEach(el => { el.removeAttribute('aria-invalid'); });
  }

  function fmtMetaDate(ymd, fallback = '') {
    if (!ymd) return fallback;
    const d = new Date(`${ymd}T12:00:00Z`);
    return isNaN(d.getTime()) ? ymd : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  }
  const drawer = document.getElementById('drawer');
  const screeningModal = document.getElementById('screeningModal');
  const reviewModal = document.getElementById('reviewModal');
  const assignReviewerModal = document.getElementById('assignReviewerModal');
  const tcAddReviewerModal = document.getElementById('tcAddReviewerModal');
  const tcReviewersListModal = document.getElementById('tcReviewersListModal');
  const trackReportModal = document.getElementById('trackReportModal');
  const consolidatedReportModal = document.getElementById('consolidatedReportModal');
  const shareTrackReportModal = document.getElementById('shareTrackReportModal');
  const resetPasswordModal = document.getElementById('resetPasswordModal');
  const reminderModal = document.getElementById('reminderModal');
  const authorDrawer = document.getElementById('authorDrawer');
  const notifModal = document.getElementById('notifModal');
  const profileModal = document.getElementById('profileModal');
  const addUserModal = document.getElementById('addUserModal');
  const deleteUserModal = document.getElementById('deleteUserModal');
  const editUserModal = document.getElementById('editUserModal');
  const addTrackModal = document.getElementById('addTrackModal');
  const committeeModal = document.getElementById('committeeModal');
  const deleteCommitteeModal = document.getElementById('deleteCommitteeModal');
  const queryDetailModal = document.getElementById('queryDetailModal');
  const cbUploadModal = document.getElementById('cbUploadModal');
  const cbUrlModal = document.getElementById('cbUrlModal');
  const cbChunksModal = document.getElementById('cbChunksModal');
  const cbConvModal = document.getElementById('cbConvModal');
  const cbEditProviderModal = document.getElementById('cbEditProviderModal');

  let me;
  let meta;
  let items = [];
  let reviewers = [];
  const FORMAL_REVIEW_ELIGIBLE_STATUSES = ['under_review', 'minor_revision', 'major_revision', 'full_paper_due'];
  function getFormalReviewIneligibleReason(status) {
    if (status === 'abstract_review') {
      return 'Formal review is unavailable while this submission is in Abstract Review. The Track Chair must approve the abstract or request the full paper first.';
    }
    if (['accepted', 'camera_ready_track_check', 'camera_ready_admin_check', 'camera_ready_check', 'confirmed'].includes(status)) {
      return 'Formal review is closed because an editorial acceptance decision has already been issued for this paper.';
    }
    if (['rejected', 'abstract_declined'].includes(status)) {
      return 'Formal review is closed because this submission was declined or rejected.';
    }
    return 'Formal reviews can only be submitted while the paper is under review, awaiting full paper, or awaiting revision.';
  }
  const initialParams = new URLSearchParams(window.location.search);
  const ALLOWED_ADMIN_TABS = new Set(['submissions', 'overview', 'users', 'tracks', 'reports', 'committee', 'logs', 'queries', 'chatbot', 'settings', 'content']);
  const requestedAdminTab = (initialParams.get('tab') || '').trim();
  const requestedTcSection = (initialParams.get('tcSection') || '').trim();
  let activeAdminTab = ALLOWED_ADMIN_TABS.has(requestedAdminTab) ? requestedAdminTab : 'submissions';
  let pendingOAuthFeedback = ['success', 'error'].includes(initialParams.get('oauth') || '')
    ? {
        oauth: initialParams.get('oauth'),
        smtpVerified: initialParams.get('smtpVerified') === '1',
        oauthError: (initialParams.get('oauthError') || '').trim()
      }
    : null;
  let activeChatbotSubtab = 'overview';
  let openId = null;

  const showError = error => {
    if (error.status === 401) return location.replace('/login');
    notice.innerHTML = noticeHtml(error);
    notice.hidden = false;
  };

  try {
    me = await api('/api/auth/me');
  } catch {
    return location.replace('/login');
  }

  // Header display
  document.getElementById('whoami').textContent = `Signed in as ${me.name || me.username} (${me.role.replace('_', ' ')})`;
  document.getElementById('logout').addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => { });
    clearClientSessionState();
    location.replace('/login');
  });

  let checkNotifsFn = null;
  let currentAuthorSubId = null;
  let tcListenersSetup = false;

  const refreshBtn = document.getElementById('refresh');
  refreshBtn?.addEventListener('click', async () => {
    const origHtml = refreshBtn.innerHTML;
    refreshBtn.disabled = true;
    refreshBtn.innerHTML = `
      <svg class="spin-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="animation:spin 0.8s linear infinite;display:inline-block;vertical-align:middle;margin-right:4px;">
        <path d="M21 12a9 9 0 1 1-6.219-8.56"/>
      </svg>
      <span>Refreshing...</span>
    `;

    try {
      meta = await api('/api/meta').catch(() => meta);

      if (typeof checkNotifsFn === 'function') {
        await checkNotifsFn().catch(() => { });
      }

      if (me.role === 'author') {
        items = await api('/api/staff/my-submissions');
        renderAuthor();
        if (authorDrawer && authorDrawer.open && currentAuthorSubId) {
          openAuthorDrawer(currentAuthorSubId);
        }
      } else if (me.role === 'track_chair') {
        [items, reviewers] = await Promise.all([
          api('/api/staff/track-chair/submissions'),
          api('/api/staff/reviewers').catch(() => [])
        ]);
        renderTrackChair();
        if (activeTcSection === 'report') {
          await loadTrackChairMyReport();
        }
        if (drawer && drawer.open && openId) {
          openTrackChairDrawer(openId);
        }
      } else if (me.role === 'reviewer') {
        items = await api('/api/staff/reviewer/assignments');
        renderReviewer();
      } else if (me.role === 'admin') {
        [items, reviewers] = await Promise.all([
          api('/api/staff/submissions'),
          api('/api/staff/reviewers').catch(() => [])
        ]);
        renderAdmin();
        if (activeAdminTab === 'chatbot') {
          await loadChatbotSubtab(activeChatbotSubtab);
        } else if (activeAdminTab === 'overview') {
          await loadAdminOverview();
        } else if (activeAdminTab === 'users') {
          await loadAdminUsers();
        } else if (activeAdminTab === 'tracks') {
          await loadAdminTracks();
        } else if (activeAdminTab === 'reports') {
          await loadAdminTrackReports();
        } else if (activeAdminTab === 'committee') {
          await loadAdminCommittee();
        } else if (activeAdminTab === 'logs') {
          await loadActivityLogs();
        } else if (activeAdminTab === 'queries') {
          await loadContactQueries();
        } else if (activeAdminTab === 'content') {
          await loadSiteContent();
        } else if (activeAdminTab === 'submissions') {
          renderAdminSubmissionsRows();
          if (drawer && drawer.open && openId) {
            openAdminDrawer(openId);
          }
        }
        await refreshOpenQueriesBadge().catch(() => { });
      }

      refreshBtn.innerHTML = `
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="display:inline-block;vertical-align:middle;margin-right:4px;color:var(--ok);">
          <polyline points="20 6 9 17 4 12"></polyline>
        </svg>
        <span>Refreshed</span>
      `;
      setTimeout(() => {
        refreshBtn.innerHTML = origHtml;
        refreshBtn.disabled = false;
      }, 1000);
    } catch (err) {
      console.error('Refresh error:', err);
      showError(err);
      refreshBtn.innerHTML = origHtml;
      refreshBtn.disabled = false;
    }
  });

  // Dialog backdrop close & data-close buttons
  document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => b.closest('dialog')?.close()));
  const allDialogs = [
    drawer, screeningModal, reviewModal, assignReviewerModal, tcAddReviewerModal, tcReviewersListModal,
    trackReportModal, shareTrackReportModal, reminderModal,
    authorDrawer, notifModal, profileModal, addUserModal, deleteUserModal, editUserModal,
    addTrackModal, committeeModal, deleteCommitteeModal, queryDetailModal,
    cbUploadModal, cbUrlModal, cbChunksModal, cbConvModal, cbEditProviderModal
  ].filter(Boolean);
  for (const dialog of allDialogs) {
    dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  }

  drawer?.addEventListener('close', () => { openId = null; });
  authorDrawer?.addEventListener('close', () => { currentAuthorSubId = null; });

  // Setup Notifications & Profile
  setupNotifications();
  setupProfileModal();
  setupReminderModal();

  let reviewersLoaded = false;
  async function ensureReviewersLoaded(force = false) {
    if (reviewersLoaded && !force && reviewers.length) return reviewers;
    reviewers = await api('/api/staff/reviewers').catch(() => []);
    reviewersLoaded = true;
    return reviewers;
  }

  function debounce(fn, wait = 180) {
    let timer = null;
    return (...args) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => fn(...args), wait);
    };
  }

  function renderPaginationBar(containerId, { page, totalPages, total, pageSize }, onPageChange) {
    const el = document.getElementById(containerId);
    if (!el) return;
    if (!total || totalPages <= 1) {
      el.innerHTML = total ? `<span class="muted small">Showing ${total} ${total === 1 ? 'record' : 'records'}</span>` : '';
      return;
    }
    const startIdx = (page - 1) * pageSize + 1;
    const endIdx = Math.min(total, page * pageSize);
    el.innerHTML = `
      <span class="muted small">Showing <strong>${startIdx}–${endIdx}</strong> of <strong>${total}</strong> records (Page ${page} of ${totalPages})</span>
      <div style="display:flex;gap:0.35rem;align-items:center;">
        <button type="button" class="btn btn--ghost btn--sm" data-page="1"${page <= 1 ? ' disabled' : ''}>&laquo; First</button>
        <button type="button" class="btn btn--ghost btn--sm" data-page="${page - 1}"${page <= 1 ? ' disabled' : ''}>&lsaquo; Prev</button>
        <button type="button" class="btn btn--ghost btn--sm" data-page="${page + 1}"${page >= totalPages ? ' disabled' : ''}>Next &rsaquo;</button>
        <button type="button" class="btn btn--ghost btn--sm" data-page="${totalPages}"${page >= totalPages ? ' disabled' : ''}>Last &raquo;</button>
      </div>`;
    el.querySelectorAll('[data-page]').forEach(btn => {
      btn.addEventListener('click', () => {
        const nextP = Number(btn.dataset.page);
        if (Number.isFinite(nextP) && nextP >= 1 && nextP <= totalPages && nextP !== page) {
          onPageChange(nextP);
        }
      });
    });
  }

  function paginateClient(list, page, pageSize = 25) {
    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(totalPages, Math.max(1, page || 1));
    const start = (safePage - 1) * pageSize;
    return {
      slice: list.slice(start, start + pageSize),
      page: safePage,
      totalPages,
      total,
      pageSize
    };
  }

  // Load appropriate role view
  async function load({ refreshOpenDrawer = false } = {}) {
    notice.hidden = true;
    try {
      meta = meta || await api('/api/meta');

      if (me.role === 'author') {
        items = await api('/api/staff/my-submissions');
        renderAuthor();
      } else if (me.role === 'track_chair') {
        [items, reviewers] = await Promise.all([
          api('/api/staff/track-chair/submissions'),
          api('/api/staff/reviewers').catch(() => [])
        ]);
        reviewersLoaded = true;
        renderTrackChair();
      } else if (me.role === 'reviewer') {
        items = await api('/api/staff/reviewer/assignments');
        renderReviewer();
      } else if (me.role === 'admin') {
        items = await api('/api/staff/submissions');
        renderAdmin();
        if (drawer?.open && openId) {
          await openAdminDrawer(openId);
        }
      }
    } catch (error) {
      showError(error);
    }
  }

  // ========================================================
  // NOTIFICATIONS SYSTEM
  // ========================================================
  async function setupNotifications() {
    const btn = document.getElementById('btnNotifications');
    const badge = document.getElementById('notifBadge');
    if (!btn) return;

    async function checkNotifs() {
      try {
        const notifs = await api('/api/auth/notifications');
        const unread = notifs.filter(n => !n.read).length;
        if (unread > 0) {
          badge.textContent = unread;
          badge.hidden = false;
        } else {
          badge.hidden = true;
        }
      } catch { /* ignore */ }
    }
    checkNotifsFn = checkNotifs;
    await checkNotifs();

    btn.addEventListener('click', async () => {
      try {
        const notifs = await api('/api/auth/notifications');
        const listEl = document.getElementById('notifList');
        if (!notifs.length) {
          listEl.innerHTML = '<p class="muted small text-center" style="padding:1.5rem 0;">No notifications yet.</p>';
        } else {
          listEl.innerHTML = notifs.map(n => `
            <div class="card card--flat" style="padding:0.75rem;border-left:3px solid ${n.read ? 'var(--line)' : 'var(--warm)'};background:${n.read ? 'var(--bg)' : 'var(--tint)'};">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.25rem;">
                <strong style="font-size:0.9rem;">${e(n.title)}</strong>
                <time class="muted small">${formatDate(n.createdAt)}</time>
              </div>
              <p style="margin:0 0 0.5rem;font-size:0.85rem;">${e(n.message)}</p>
              <div style="display:flex;justify-content:space-between;align-items:center;">
                ${n.link ? `<a href="${e(n.link)}" class="small btn-link">View details &rarr;</a>` : '<span></span>'}
                ${!n.read ? `<button type="button" class="btn-link small" data-mark-notif="${e(n.id)}">Mark as read</button>` : ''}
              </div>
            </div>
          `).join('');

          listEl.querySelectorAll('[data-mark-notif]').forEach(b => {
            b.addEventListener('click', async () => {
              await api(`/api/auth/notifications/${encodeURIComponent(b.dataset.markNotif)}/read`, { method: 'POST' });
              b.closest('.card').style.background = 'var(--bg)';
              b.remove();
              checkNotifs();
            });
          });
        }
        notifModal.showModal();
      } catch (err) {
        showToast(err.message, 'bad');
      }
    });

    document.getElementById('btnMarkAllNotifsRead')?.addEventListener('click', async () => {
      await api('/api/auth/notifications/read-all', { method: 'POST' }).catch(() => { });
      checkNotifs();
      notifModal.close();
    });

    checkNotifs();
  }

  // ========================================================
  // PROFILE & SECURITY SETTINGS
  // ========================================================
  function setupProfileModal() {
    const btn = document.getElementById('btnProfile');
    if (!btn) return;

    function renderAvatar(avatarUrl, displayName) {
      const img = document.getElementById('profAvatarImg');
      const initials = document.getElementById('profAvatarInitials');
      const btnRemove = document.getElementById('btnRemoveAvatar');
      const name = displayName || me?.name || me?.username || 'U';
      if (avatarUrl) {
        if (img) { img.src = avatarUrl; img.style.display = 'block'; }
        if (initials) initials.style.display = 'none';
        if (btnRemove) btnRemove.style.display = 'inline-block';
      } else {
        if (img) { img.src = ''; img.style.display = 'none'; }
        if (initials) {
          initials.textContent = name.charAt(0).toUpperCase();
          initials.style.display = 'block';
        }
        if (btnRemove) btnRemove.style.display = 'none';
      }
    }

    btn.addEventListener('click', async () => {
      try {
        const prof = await api('/api/auth/profile');
        document.getElementById('profHeadingName').textContent = prof.name || prof.username;
        document.getElementById('profUsernameCode').textContent = prof.username;
        document.getElementById('profRoleBadge').textContent = (prof.role || '').replace('_', ' ').toUpperCase();

        document.getElementById('profTitle').value = prof.title || '';
        document.getElementById('profName').value = prof.name || '';
        document.getElementById('profEmail').value = prof.email || '';
        document.getElementById('profAffiliation').value = prof.affiliation || '';
        document.getElementById('profDepartment').value = prof.department || '';
        document.getElementById('profCountry').value = prof.country || 'Pakistan';
        document.getElementById('profScholarUrl').value = prof.scholarUrl || '';

        renderAvatar(prof.avatar, prof.name || prof.username);

        // Assigned tracks if track_chair or reviewer
        const trkWraps = document.getElementById('profAssignedTracksWrap');
        const trkList = document.getElementById('profAssignedTracksList');
        const tracks = prof.tracks || (prof.track ? [prof.track] : []);
        if (tracks.length > 0 && ['track_chair', 'reviewer'].includes(prof.role)) {
          trkList.innerHTML = tracks.map(t => `<span class="pill pill--info small" style="margin:2px 4px 2px 0;">${e(t)}</span>`).join('');
          trkWraps.hidden = false;
        } else {
          trkWraps.hidden = true;
        }

        document.getElementById('profileNotice').hidden = true;
        document.getElementById('passwordNotice').hidden = true;
        document.getElementById('changePasswordForm')?.reset();
        profileModal.showModal();
      } catch (err) {
        showToast(err.message, 'bad');
      }
    });

    // Avatar upload
    const avatarInput = document.getElementById('profAvatarInput');
    const btnUpload = document.getElementById('btnUploadAvatar');
    const btnRemove = document.getElementById('btnRemoveAvatar');

    btnUpload?.addEventListener('click', () => avatarInput?.click());

    avatarInput?.addEventListener('change', async () => {
      const file = avatarInput.files?.[0];
      if (!file) return;
      const pNotice = document.getElementById('profileNotice');
      const formData = new FormData();
      formData.append('picture', file);

      btnUpload.disabled = true;
      btnUpload.textContent = 'Uploading...';
      try {
        const res = await fetch('/api/auth/profile/picture', {
          method: 'POST',
          body: formData
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to upload profile picture.');

        renderAvatar(data.avatar, me?.name || me?.username);
        me = { ...me, avatar: data.avatar };
        pNotice.className = 'notice notice--ok';
        pNotice.textContent = 'Profile picture updated successfully.';
        pNotice.hidden = false;
      } catch (err) {
        pNotice.className = 'notice notice--bad';
        pNotice.textContent = err.message;
        pNotice.hidden = false;
      } finally {
        btnUpload.disabled = false;
        btnUpload.textContent = 'Change Photo';
        avatarInput.value = '';
      }
    });

    btnRemove?.addEventListener('click', async () => {
      const pNotice = document.getElementById('profileNotice');
      try {
        const res = await api('/api/auth/profile/picture', { method: 'DELETE' });
        renderAvatar('', me?.name || me?.username);
        me = { ...me, avatar: '' };
        pNotice.className = 'notice notice--ok';
        pNotice.textContent = 'Profile picture removed.';
        pNotice.hidden = false;
      } catch (err) {
        pNotice.className = 'notice notice--bad';
        pNotice.textContent = err.message;
        pNotice.hidden = false;
      }
    });

    document.getElementById('profileForm')?.addEventListener('submit', async event => {
      event.preventDefault();
      const formEl = event.currentTarget;
      clearFieldErrors(formEl);
      const pNotice = document.getElementById('profileNotice');
      const saveBtn = document.getElementById('btnSaveProfile');
      const nameVal = document.getElementById('profName').value.trim();
      const emailVal = document.getElementById('profEmail').value.trim();

      let hasErr = false;
      if (!nameVal || nameVal.length < 2) {
        showFieldError('profName', 'Please enter your full name.');
        hasErr = true;
      }
      if (!emailVal || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailVal)) {
        showFieldError('profEmail', 'Please enter a valid email address.');
        hasErr = true;
      }
      if (hasErr) {
        pNotice.className = 'notice notice--bad';
        pNotice.textContent = 'Please fix the highlighted profile fields.';
        pNotice.hidden = false;
        return;
      }

      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving...';
      try {
        const body = {
          title: document.getElementById('profTitle').value.trim(),
          name: nameVal,
          email: emailVal,
          affiliation: document.getElementById('profAffiliation').value.trim(),
          department: document.getElementById('profDepartment').value.trim(),
          country: document.getElementById('profCountry').value.trim(),
          scholarUrl: document.getElementById('profScholarUrl').value.trim()
        };
        const updated = await api('/api/auth/profile', { method: 'PUT', body });
        me = { ...me, ...updated };
        document.getElementById('profHeadingName').textContent = me.name || me.username;
        pNotice.className = 'notice notice--ok';
        pNotice.textContent = 'Profile details updated and saved successfully.';
        pNotice.hidden = false;
        const whoami = document.getElementById('whoami');
        if (whoami) whoami.textContent = `Signed in as ${me.name || me.username}`;
      } catch (err) {
        pNotice.className = 'notice notice--bad';
        pNotice.textContent = err.message;
        pNotice.hidden = false;
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save Profile Changes';
      }
    });

    document.getElementById('changePasswordForm')?.addEventListener('submit', async event => {
      event.preventDefault();
      clearFieldErrors(event.currentTarget);
      const pwdNotice = document.getElementById('passwordNotice');
      const oldPassword = document.getElementById('oldPassword').value;
      const newPassword = document.getElementById('newPassword').value;
      const confirmNewPassword = document.getElementById('confirmNewPassword').value;
      const updateBtn = document.getElementById('btnUpdatePassword');

      let hasErr = false;
      if (!oldPassword) {
        showFieldError('oldPassword', 'Enter your current password.');
        hasErr = true;
      }
      if (!newPassword || newPassword.length < 6) {
        showFieldError('newPassword', 'New password must be at least 6 characters.');
        hasErr = true;
      }
      if (newPassword !== confirmNewPassword) {
        showFieldError('confirmNewPassword', 'New passwords do not match.');
        hasErr = true;
      }
      if (hasErr) {
        pwdNotice.className = 'notice notice--bad';
        pwdNotice.textContent = 'Please correct the password fields below.';
        pwdNotice.hidden = false;
        return;
      }

      updateBtn.disabled = true;
      updateBtn.textContent = 'Updating...';
      try {
        await api('/api/auth/change-password', { method: 'POST', body: { oldPassword, newPassword } });
        pwdNotice.className = 'notice notice--ok';
        pwdNotice.textContent = 'Password updated successfully.';
        pwdNotice.hidden = false;
        event.target.reset();
      } catch (err) {
        pwdNotice.className = 'notice notice--bad';
        pwdNotice.textContent = err.message;
        pwdNotice.hidden = false;
      } finally {
        updateBtn.disabled = false;
        updateBtn.textContent = 'Update Password';
      }
    });
  }

  // ========================================================
  // ROLE 1: ADMIN DASHBOARD
  // ========================================================
  let adminTabsSetup = false;
  let adminUsersCache = [];
  let adminTracksCache = [];
  let adminTrackReportsCache = [];
  let activeTrackReportModalId = null;
  let adminCommitteeCache = [];
  let adminQueriesCache = [];
  let adminLogsCache = [];
  let activeQueryId = null;
  let adminSubPage = 1;
  let adminUsersPage = 1;
  let adminLogsPage = 1;
  let adminQueriesPage = 1;
  let selectedAdminReportTrackIds = new Set();

  async function getAdminTracksCached(force = false) {
    if (!force && Array.isArray(adminTracksCache) && adminTracksCache.length) return adminTracksCache;
    adminTracksCache = await api('/api/staff/tracks').catch(() => []);
    return adminTracksCache;
  }

  async function getAdminUsersCached(force = false) {
    if (!force && Array.isArray(adminUsersCache) && adminUsersCache.length) return adminUsersCache;
    adminUsersCache = await api('/api/staff/users').catch(() => []);
    return adminUsersCache;
  }

  function renderTrackCheckboxList(containerEl, trks = [], selectedValues = [], nameAttr = 'trackPick') {
    if (!containerEl) return;
    const normSet = new Set(
      (Array.isArray(selectedValues) ? selectedValues : [selectedValues])
        .map(v => String(v || '').trim().toLowerCase())
        .filter(Boolean)
    );
    if (!trks.length) {
      containerEl.innerHTML = '<span class="muted small">No conference tracks configured yet.</span>';
      return;
    }
    containerEl.innerHTML = trks.map(t => {
      const idLow = String(t.id || '').trim().toLowerCase();
      const titleLow = String(t.title || '').trim().toLowerCase();
      const slugLow = String(t.slug || '').trim().toLowerCase();
      const isChecked = normSet.has(idLow) || normSet.has(titleLow) || (slugLow && normSet.has(slugLow));
      return `<label class="check" style="display:flex;align-items:flex-start;gap:0.45rem;cursor:pointer;font-size:0.86rem;line-height:1.3;">
        <input type="checkbox" name="${e(nameAttr)}" value="${e(t.id)}" data-title="${e(t.title)}"${isChecked ? ' checked' : ''} style="margin-top:0.15rem;width:auto;">
        <span>${t.no ? `<strong>${e(t.no)}</strong> · ` : ''}${e(t.title)}${t.archived ? ' <span class="muted small">(Archived)</span>' : ''}</span>
      </label>`;
    }).join('');
  }

  function readSelectedTracksFromBox(containerEl) {
    if (!containerEl) return { trackIds: [], tracks: [] };
    const checked = Array.from(containerEl.querySelectorAll('input[type="checkbox"]:checked'));
    return {
      trackIds: checked.map(cb => cb.value).filter(Boolean),
      tracks: checked.map(cb => cb.dataset.title || cb.value).filter(Boolean)
    };
  }

  function renderChairUsersCheckboxes(containerEl, chairs = [], selectedUsernames = []) {
    if (!containerEl) return;
    const sel = new Set((selectedUsernames || []).map(u => String(u || '').trim().toLowerCase()).filter(Boolean));
    if (!chairs.length) {
      containerEl.innerHTML = '<span class="muted small">No Track Chair or Admin user accounts found.</span>';
      return;
    }
    containerEl.innerHTML = chairs.map(c => {
      const uLow = String(c.username || '').trim().toLowerCase();
      return `<label class="check" style="display:flex;align-items:center;gap:0.45rem;cursor:pointer;font-size:0.86rem;">
        <input type="checkbox" name="trackChairAccountPick" value="${e(c.username)}" data-name="${e(c.name || c.username)}"${sel.has(uLow) ? ' checked' : ''} style="width:auto;">
        <span><strong>${e(c.name || c.username)}</strong> <code class="small">@${e(c.username)}</code>${c.email ? ` · <span class="muted small">${e(c.email)}</span>` : ''}</span>
      </label>`;
    }).join('');
  }

  function renderAdmin() {
    document.getElementById('dashTitle').textContent = 'Conference Administration';
    document.getElementById('roleLabel').textContent = 'Administrator';
    document.getElementById('adminContainer').hidden = false;
    document.getElementById('trackChairContainer').hidden = true;
    document.getElementById('reviewerContainer').hidden = true;
    document.getElementById('authorContainer').hidden = true;

    setupAdminTabsNav();
    switchAdminTab(activeAdminTab);
    refreshOpenQueriesBadge();
  }

  function setupAdminTabsNav() {
    if (adminTabsSetup) return;
    document.querySelectorAll('.admin-tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.adminTab;
        activeAdminTab = tab;
        switchAdminTab(tab);
      });
    });

    // Submissions search & filters
    const status = document.getElementById('statusFilter');
    const theme = document.getElementById('themeFilter');
    if (status && !status.children.length) {
      status.innerHTML = '<option value="">All Statuses</option><option value="ready">Ready for Decision</option>' +
        Object.entries(meta.statuses).map(([key, s]) => `<option value="${key}">${e(s.label)}</option>`).join('');
      theme.innerHTML = '<option value="">All Tracks</option>' + meta.themes.map(t => `<option value="${e(t)}">${e(t)}</option>`).join('');
      const onSubFilter = debounce(() => {
        adminSubPage = 1;
        renderAdminSubmissionsRows();
      }, 160);
      status.addEventListener('change', () => { adminSubPage = 1; renderAdminSubmissionsRows(); });
      theme.addEventListener('change', () => { adminSubPage = 1; renderAdminSubmissionsRows(); });
      document.getElementById('search')?.addEventListener('input', onSubFilter);
    }

    // Refresh logs & contact queries
    document.getElementById('btnRefreshLogs')?.addEventListener('click', loadActivityLogs);
    document.getElementById('btnRefreshQueries')?.addEventListener('click', loadContactQueries);

    // Add user modal
    document.getElementById('btnOpenAddUserModal')?.addEventListener('click', async () => {
      document.getElementById('addUserNotice').hidden = true;
      document.getElementById('addUserForm').reset();
      const titleEl = document.getElementById('addUserModalTitle');
      if (titleEl) titleEl.textContent = 'Add New User Account';
      const roleSelect = document.getElementById('newUserRole');
      if (roleSelect) roleSelect.value = 'author';
      const trks = await getAdminTracksCached();
      renderTrackCheckboxList(document.getElementById('newUserTracks'), trks, [], 'newUserTrackPick');
      addUserModal.showModal();
    });

    // Register reviewer modal
    document.getElementById('btnOpenAddReviewerModal')?.addEventListener('click', async () => {
      document.getElementById('addUserNotice').hidden = true;
      document.getElementById('addUserForm').reset();
      const titleEl = document.getElementById('addUserModalTitle');
      if (titleEl) titleEl.textContent = 'Register Academic Peer Reviewer';
      const roleSelect = document.getElementById('newUserRole');
      if (roleSelect) roleSelect.value = 'reviewer';
      const trks = await getAdminTracksCached();
      renderTrackCheckboxList(document.getElementById('newUserTracks'), trks, [], 'newUserTrackPick');
      addUserModal.showModal();
    });

    document.getElementById('addUserForm')?.addEventListener('submit', async event => {
      event.preventDefault();
      clearFieldErrors(event.currentTarget);
      const nBox = document.getElementById('addUserNotice');
      nBox.hidden = true;
      const username = document.getElementById('newUsername').value.trim();
      const name = document.getElementById('newUserName').value.trim();
      const email = document.getElementById('newUserEmail').value.trim();
      const password = document.getElementById('newUserPassword').value;

      let hasErr = false;
      if (!username) { showFieldError('newUsername', 'Username is required.'); hasErr = true; }
      if (!name) { showFieldError('newUserName', 'Full name is required.'); hasErr = true; }
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { showFieldError('newUserEmail', 'Valid email is required.'); hasErr = true; }
      if (!password || password.length < 6) { showFieldError('newUserPassword', 'Password must be at least 6 characters.'); hasErr = true; }
      if (hasErr) {
        nBox.textContent = 'Please fix the highlighted fields.';
        nBox.hidden = false;
        return;
      }

      try {
        const picked = readSelectedTracksFromBox(document.getElementById('newUserTracks'));
        const body = {
          username,
          role: document.getElementById('newUserRole').value,
          name,
          email,
          password,
          affiliation: document.getElementById('newUserAffiliation').value.trim(),
          department: document.getElementById('newUserDept').value.trim(),
          trackIds: picked.trackIds,
          tracks: picked.tracks,
          track: picked.tracks[0] || ''
        };
        await api('/api/staff/users', { method: 'POST', body });
        addUserModal.close();
        showToast('User account created successfully.', 'ok');
        adminTracksCache = [];
        loadAdminUsers();
      } catch (err) {
        nBox.textContent = err.message;
        nBox.hidden = false;
      }
    });

    document.getElementById('btnClearEditUserTracks')?.addEventListener('click', () => {
      document.querySelectorAll('#editUserTracks input[type="checkbox"]').forEach(cb => { cb.checked = false; });
    });

    document.getElementById('resetPasswordForm')?.addEventListener('submit', async event => {
      event.preventDefault();
      const username = (document.getElementById('resetPwUsername')?.value || '').trim();
      const newPassword = document.getElementById('resetPwNewPassword')?.value || '';
      const confirmPw = document.getElementById('resetPwConfirmPassword')?.value || '';
      const nBox = document.getElementById('resetPwNotice');
      const submitBtn = document.getElementById('btnConfirmResetPw');
      if (nBox) nBox.hidden = true;
      if (!newPassword || newPassword.length < 6) {
        if (nBox) { nBox.textContent = 'New password must be at least 6 characters long.'; nBox.hidden = false; }
        return;
      }
      if (newPassword !== confirmPw) {
        if (nBox) { nBox.textContent = 'Passwords do not match.'; nBox.hidden = false; }
        return;
      }
      if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Updating...'; }
      try {
        await api(`/api/staff/users/${encodeURIComponent(username)}/reset-password`, {
          method: 'POST',
          body: { newPassword }
        });
        resetPasswordModal?.close();
        showToast(`Password for ${username} has been updated.`, 'ok');
      } catch (err) {
        if (nBox) { nBox.textContent = err.message || 'Failed to update password.'; nBox.hidden = false; }
        else showToast(err.message, 'bad');
      } finally {
        if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Update Password'; }
      }
    });

    // Add track modal
    const trackImgFileInput = document.getElementById('trackImgFileInput');
    const trackImgPreview = document.getElementById('trackImgPreview');
    const trackImgPlaceholder = document.getElementById('trackImgPlaceholder');
    const btnRemoveTrackImg = document.getElementById('btnRemoveTrackImg');
    const currentTrackImgUrl = document.getElementById('currentTrackImgUrl');

    trackImgFileInput?.addEventListener('change', () => {
      const file = trackImgFileInput.files[0];
      if (file) {
        trackImgPreview.src = URL.createObjectURL(file);
        trackImgPreview.style.display = 'block';
        if (trackImgPlaceholder) trackImgPlaceholder.style.display = 'none';
        if (btnRemoveTrackImg) btnRemoveTrackImg.style.display = 'inline-block';
      }
    });

    btnRemoveTrackImg?.addEventListener('click', () => {
      if (trackImgFileInput) trackImgFileInput.value = '';
      if (currentTrackImgUrl) currentTrackImgUrl.value = '';
      if (trackImgPreview) { trackImgPreview.src = ''; trackImgPreview.style.display = 'none'; }
      if (trackImgPlaceholder) trackImgPlaceholder.style.display = 'block';
      if (btnRemoveTrackImg) btnRemoveTrackImg.style.display = 'none';
    });

    document.getElementById('btnOpenAddTrackModal')?.addEventListener('click', async () => {
      document.getElementById('addTrackNotice').hidden = true;
      document.getElementById('addTrackForm').reset();
      document.getElementById('editTrackId').value = '';
      if (currentTrackImgUrl) currentTrackImgUrl.value = '';
      if (trackImgPreview) { trackImgPreview.src = ''; trackImgPreview.style.display = 'none'; }
      if (trackImgPlaceholder) trackImgPlaceholder.style.display = 'block';
      if (btnRemoveTrackImg) btnRemoveTrackImg.style.display = 'none';
      document.getElementById('trackModalHeading').textContent = 'Create New Conference Track';

      const [trks, usersList] = await Promise.all([
        getAdminTracksCached(),
        getAdminUsersCached()
      ]);
      const nextNoNum = trks.reduce((max, t) => Math.max(max, parseInt(t.no, 10) || 0), 0) + 1;
      const nextNoStr = String(nextNoNum).padStart(2, '0');
      const trackNoEl = document.getElementById('trackNo');
      if (trackNoEl) {
        trackNoEl.value = nextNoStr;
        trackNoEl.placeholder = nextNoStr;
      }

      const chairs = usersList.filter(u => u.role === 'track_chair' || u.role === 'admin');
      const chairSelect = document.getElementById('trackChairUser');
      chairSelect.innerHTML = '<option value="">-- None Appointed Yet --</option>' + chairs.map(c => `<option value="${e(c.username)}">${e(c.name || c.username)} (${c.username})</option>`).join('');
      renderChairUsersCheckboxes(document.getElementById('trackChairUsersBox'), chairs, []);

      addTrackModal.showModal();
    });

    document.getElementById('addTrackForm')?.addEventListener('submit', async event => {
      event.preventDefault();
      const nBox = document.getElementById('addTrackNotice');
      const trackId = document.getElementById('editTrackId').value;
      const saveBtn = document.getElementById('btnSaveTrack');
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving...';
      try {
        const rawNo = document.getElementById('trackNo').value.trim();
        const formattedNo = rawNo ? rawNo.padStart(2, '0') : '';
        const cleanTitleInput = document.getElementById('trackTitle').value.trim().replace(/^track\s*\d+[\.\:\-]?\s*/i, '').replace(/^\d+[\.\:\-]?\s*/, '').trim();
        const chairVal = document.getElementById('trackChairName').value.trim();
        const chairUserVal = document.getElementById('trackChairUser').value;
        const checkedChairs = Array.from(document.querySelectorAll('#trackChairUsersBox input[type="checkbox"]:checked')).map(cb => cb.value).filter(Boolean);
        const mergedChairUsernames = Array.from(new Set([...(chairUserVal ? [chairUserVal] : []), ...checkedChairs]));
        const summaryVal = document.getElementById('trackSummary').value.trim();
        const overviewVal = document.getElementById('trackOverview').value.trim();
        const topicsVal = document.getElementById('trackTopics').value.split('\n').map(t => t.trim()).filter(Boolean);
        const imgUrlVal = (document.getElementById('currentTrackImgUrl')?.value || '').trim();

        const body = {
          no: formattedNo,
          trackNo: formattedNo,
          number: formattedNo,
          title: cleanTitleInput,
          chair: chairVal,
          chairName: chairVal,
          chairUsername: mergedChairUsernames[0] || chairUserVal || '',
          chairUsernames: mergedChairUsernames,
          chairAccount: mergedChairUsernames[0] || chairUserVal || '',
          summary: summaryVal,
          overview: overviewVal,
          description: overviewVal,
          topics: topicsVal,
          image: imgUrlVal
        };
        let savedTrack;
        if (trackId) {
          savedTrack = await api(`/api/staff/tracks/${encodeURIComponent(trackId)}`, { method: 'PUT', body });
        } else {
          savedTrack = await api('/api/staff/tracks', { method: 'POST', body });
        }

        const targetId = savedTrack?.id || trackId;

        // Handle image upload if a file was selected
        if (trackImgFileInput?.files?.[0]) {
          const imgData = new FormData();
          imgData.append('picture', trackImgFileInput.files[0]);
          const picRes = await fetch(`/api/staff/tracks/${encodeURIComponent(targetId)}/picture`, {
            method: 'POST',
            body: imgData,
            credentials: 'same-origin'
          });
          if (!picRes.ok) {
            const errData = await picRes.json().catch(() => ({}));
            throw new Error(errData.error || 'Failed to upload track picture.');
          }
        } else if (currentTrackImgUrl && currentTrackImgUrl.value === '' && trackId) {
          await api(`/api/staff/tracks/${encodeURIComponent(targetId)}/picture`, { method: 'DELETE' }).catch(() => { });
        }

        adminUsersCache = [];
        adminTracksCache = [];
        adminTrackReportsCache = [];
        meta = await api('/api/meta').catch(() => meta);
        addTrackModal.close();
        showToast(trackId ? 'Track updated successfully.' : 'New conference track created successfully.', 'ok');
        loadAdminTracks();
      } catch (err) {
        nBox.textContent = err.message;
        nBox.hidden = false;
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save Track';
      }
    });

    // Edit user form
    document.getElementById('editUserForm')?.addEventListener('submit', async event => {
      event.preventDefault();
      clearFieldErrors(event.currentTarget);
      const nBox = document.getElementById('editUserNotice');
      const saveBtn = document.getElementById('btnSaveEditUser');
      if (nBox) nBox.hidden = true;

      const origUsername = document.getElementById('editUserOrigUsername').value.trim();
      const username = document.getElementById('editUserUsername').value.trim();
      const name = document.getElementById('editUserName').value.trim();
      const email = document.getElementById('editUserEmail').value.trim();
      const password = document.getElementById('editUserPassword').value;

      let hasErr = false;
      if (!username) { showFieldError('editUserUsername', 'Username is required.'); hasErr = true; }
      if (!name) { showFieldError('editUserName', 'Full name is required.'); hasErr = true; }
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { showFieldError('editUserEmail', 'Valid email is required.'); hasErr = true; }
      if (password && password.length < 6) { showFieldError('editUserPassword', 'Password must be at least 6 characters.'); hasErr = true; }
      if (hasErr) {
        if (nBox) {
          nBox.textContent = 'Please fix the highlighted fields.';
          nBox.hidden = false;
        }
        return;
      }

      if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving...';
      }

      try {
        const picked = readSelectedTracksFromBox(document.getElementById('editUserTracks'));
        const body = {
          username,
          role: document.getElementById('editUserRole').value,
          title: document.getElementById('editUserTitle').value.trim(),
          name,
          email,
          affiliation: document.getElementById('editUserAffiliation').value.trim(),
          department: document.getElementById('editUserDept').value.trim(),
          country: document.getElementById('editUserCountry').value.trim(),
          scholarUrl: document.getElementById('editUserScholarUrl').value.trim(),
          trackIds: picked.trackIds,
          tracks: picked.tracks,
          track: picked.tracks[0] || '',
          active: Boolean(document.getElementById('editUserActive').checked)
        };
        if (password) body.password = password;

        const updated = await api(`/api/staff/users/${encodeURIComponent(origUsername)}`, { method: 'PUT', body });
        if (me && origUsername.toLowerCase() === String(me.username || '').toLowerCase()) {
          me = { ...me, ...updated };
          const whoamiEl = document.getElementById('whoami');
          if (whoamiEl) whoamiEl.textContent = `Signed in as ${me.name || me.username} (${me.role.replace('_', ' ')})`;
        }
        adminTracksCache = [];
        editUserModal?.close();
        showToast(`User "${updated.username}" updated successfully.`, 'ok');
        loadAdminUsers();
      } catch (err) {
        if (nBox) {
          nBox.textContent = err.message;
          nBox.hidden = false;
        } else {
          showToast(err.message, 'bad');
        }
      } finally {
        if (saveBtn) {
          saveBtn.disabled = false;
          saveBtn.textContent = 'Save User Changes';
        }
      }
    });

    // User filters (debounced search + page reset)
    const onUserFilter = debounce(() => { adminUsersPage = 1; renderAdminUserRows(); }, 160);
    document.getElementById('userSearch')?.addEventListener('input', onUserFilter);
    document.getElementById('userRoleFilter')?.addEventListener('change', () => { adminUsersPage = 1; renderAdminUserRows(); });
    document.getElementById('userTrackFilter')?.addEventListener('change', () => { adminUsersPage = 1; renderAdminUserRows(); });
    document.getElementById('userStatusFilter')?.addEventListener('change', () => { adminUsersPage = 1; renderAdminUserRows(); });

    // Organizing Committee modal & filters
    const cmImgFileInput = document.getElementById('cmImgFileInput');
    const cmImgPreview = document.getElementById('cmImgPreview');
    const cmImgPlaceholder = document.getElementById('cmImgPlaceholder');
    const btnRemoveCmImg = document.getElementById('btnRemoveCmImg');
    const currentCmImgUrl = document.getElementById('currentCmImgUrl');

    cmImgFileInput?.addEventListener('change', () => {
      const file = cmImgFileInput.files?.[0];
      if (file) {
        if (cmImgPreview) {
          cmImgPreview.src = URL.createObjectURL(file);
          cmImgPreview.style.display = 'block';
        }
        if (cmImgPlaceholder) cmImgPlaceholder.style.display = 'none';
        if (btnRemoveCmImg) btnRemoveCmImg.style.display = 'inline-block';
      }
    });

    btnRemoveCmImg?.addEventListener('click', () => {
      if (cmImgFileInput) cmImgFileInput.value = '';
      if (currentCmImgUrl) currentCmImgUrl.value = '';
      if (cmImgPreview) { cmImgPreview.src = ''; cmImgPreview.style.display = 'none'; }
      if (cmImgPlaceholder) cmImgPlaceholder.style.display = 'block';
      if (btnRemoveCmImg) btnRemoveCmImg.style.display = 'none';
    });

    document.getElementById('btnOpenAddCommitteeModal')?.addEventListener('click', () => {
      const formEl = document.getElementById('committeeForm');
      clearFieldErrors(formEl);
      formEl?.reset();
      document.getElementById('committeeNotice').hidden = true;
      document.getElementById('editCommitteeId').value = '';
      document.getElementById('committeeModalHeading').textContent = 'Add Committee Member';
      const nextOrder = adminCommitteeCache.reduce((m, c) => Math.max(m, Number(c.order) || 0), 0) + 1;
      document.getElementById('cmOrder').value = String(nextOrder);
      document.getElementById('cmDepartment').value = 'PTUT Lahore';
      document.getElementById('cmBadge').value = 'Member';
      document.getElementById('cmBadgeStyle').value = 'default';
      document.getElementById('cmFeatured').checked = false;
      document.getElementById('cmActive').checked = true;
      if (cmImgFileInput) cmImgFileInput.value = '';
      if (currentCmImgUrl) currentCmImgUrl.value = '';
      if (cmImgPreview) { cmImgPreview.src = ''; cmImgPreview.style.display = 'none'; }
      if (cmImgPlaceholder) cmImgPlaceholder.style.display = 'block';
      if (btnRemoveCmImg) btnRemoveCmImg.style.display = 'none';
      committeeModal?.showModal();
    });

    document.getElementById('committeeForm')?.addEventListener('submit', async event => {
      event.preventDefault();
      clearFieldErrors(event.currentTarget);
      const nBox = document.getElementById('committeeNotice');
      const saveBtn = document.getElementById('btnSaveCommittee');
      if (nBox) nBox.hidden = true;

      const memberId = document.getElementById('editCommitteeId').value.trim();
      const name = document.getElementById('cmName').value.trim();
      const badge = document.getElementById('cmBadge').value.trim();

      let hasErr = false;
      if (!name || name.length < 2) { showFieldError('cmName', 'Full name is required (at least 2 characters).'); hasErr = true; }
      if (!badge) { showFieldError('cmBadge', 'Committee role/badge is required.'); hasErr = true; }
      if (hasErr) {
        if (nBox) {
          nBox.textContent = 'Please fix the highlighted fields.';
          nBox.hidden = false;
        }
        return;
      }

      if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving...';
      }

      try {
        const orderVal = document.getElementById('cmOrder').value.trim();
        const body = {
          order: orderVal === '' ? undefined : Number(orderVal),
          name,
          badge,
          badgeStyle: document.getElementById('cmBadgeStyle').value,
          role: document.getElementById('cmRole').value.trim(),
          department: document.getElementById('cmDepartment').value.trim(),
          trackTitle: document.getElementById('cmTrackTitle').value.trim(),
          email: document.getElementById('cmEmail').value.trim(),
          credentials: document.getElementById('cmCredentials').value.trim(),
          quote: document.getElementById('cmQuote').value.trim(),
          featured: Boolean(document.getElementById('cmFeatured').checked),
          active: Boolean(document.getElementById('cmActive').checked),
          photo: (currentCmImgUrl?.value || '').trim()
        };

        let saved;
        if (memberId) {
          saved = await api(`/api/staff/committee/${encodeURIComponent(memberId)}`, { method: 'PUT', body });
        } else {
          saved = await api('/api/staff/committee', { method: 'POST', body });
        }

        const targetId = saved?.id || memberId;
        if (cmImgFileInput?.files?.[0]) {
          const imgData = new FormData();
          imgData.append('picture', cmImgFileInput.files[0]);
          const picRes = await fetch(`/api/staff/committee/${encodeURIComponent(targetId)}/picture`, {
            method: 'POST',
            body: imgData,
            credentials: 'same-origin'
          });
          if (!picRes.ok) {
            const errData = await picRes.json().catch(() => ({}));
            throw new Error(errData.error || 'Failed to upload committee photo.');
          }
        } else if (currentCmImgUrl && currentCmImgUrl.value === '' && memberId) {
          await api(`/api/staff/committee/${encodeURIComponent(targetId)}/picture`, { method: 'DELETE' }).catch(() => { });
        }

        committeeModal?.close();
        showToast(`Organizing committee member ${memberId ? 'updated' : 'added'} successfully.`, 'ok');
        loadAdminCommittee();
      } catch (err) {
        if (nBox) {
          nBox.textContent = err.message;
          nBox.hidden = false;
        } else {
          showToast(err.message, 'bad');
        }
      } finally {
        if (saveBtn) {
          saveBtn.disabled = false;
          saveBtn.textContent = 'Save Member';
        }
      }
    });

    document.getElementById('committeeSearch')?.addEventListener('input', renderAdminCommitteeRows);
    document.getElementById('committeeTypeFilter')?.addEventListener('change', renderAdminCommitteeRows);

    // Contact Queries filters & issue handling modal actions
    document.getElementById('querySearch')?.addEventListener('input', renderContactQueryRows);
    document.getElementById('queryStatusFilter')?.addEventListener('change', renderContactQueryRows);
    document.getElementById('queryCategoryFilter')?.addEventListener('change', renderContactQueryRows);

    document.getElementById('btnViewQuerySubmission')?.addEventListener('click', () => {
      const subId = document.getElementById('btnViewQuerySubmission')?.dataset.subId;
      if (!subId) return;
      queryDetailModal?.close();
      activeAdminTab = 'submissions';
      switchAdminTab('submissions');
      openAdminDrawer(subId);
    });

    document.getElementById('queryReplyForm')?.addEventListener('submit', async event => {
      event.preventDefault();
      clearFieldErrors(event.currentTarget);
      const qdNotice = document.getElementById('qdNotice');
      const btn = document.getElementById('btnSendQueryReply');
      if (qdNotice) qdNotice.hidden = true;
      if (!activeQueryId) return;

      const replyMessage = document.getElementById('queryReplyMessage').value.trim();
      const status = document.getElementById('queryReplyStatus').value;
      if (!replyMessage || replyMessage.length < 5) {
        showFieldError('queryReplyMessage', 'Please enter a response of at least 5 characters.');
        return;
      }

      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Sending...';
      }
      try {
        const res = await api(`/api/contact/queries/${encodeURIComponent(activeQueryId)}/reply`, {
          method: 'POST',
          body: { replyMessage, status }
        });
        document.getElementById('queryReplyMessage').value = '';
        await loadContactQueries();
        openQueryDetailModal(activeQueryId);
        const noticeEl = document.getElementById('qdNotice');
        if (noticeEl) {
          noticeEl.className = 'notice notice--ok';
          noticeEl.textContent = res.emailSent
            ? 'Reply logged and emailed to the sender.'
            : 'Reply logged and status updated (email dispatch skipped/unavailable).';
          noticeEl.hidden = false;
        }
        showToast('Query response recorded.', 'ok');
      } catch (err) {
        if (qdNotice) {
          qdNotice.className = 'notice notice--bad';
          qdNotice.textContent = err.message;
          qdNotice.hidden = false;
        } else {
          showToast(err.message, 'bad');
        }
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = 'Send Reply & Update';
        }
      }
    });

    document.getElementById('queryUpdateForm')?.addEventListener('submit', async event => {
      event.preventDefault();
      const qdNotice = document.getElementById('qdNotice');
      const btn = document.getElementById('btnSaveQueryUpdate');
      if (qdNotice) qdNotice.hidden = true;
      if (!activeQueryId) return;

      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Saving...';
      }
      try {
        const body = {
          status: document.getElementById('queryEditStatus').value,
          priority: document.getElementById('queryEditPriority').value,
          adminNotes: document.getElementById('queryEditNotes').value.trim()
        };
        await api(`/api/contact/queries/${encodeURIComponent(activeQueryId)}`, { method: 'PUT', body });
        await loadContactQueries();
        openQueryDetailModal(activeQueryId);
        const noticeEl = document.getElementById('qdNotice');
        if (noticeEl) {
          noticeEl.className = 'notice notice--ok';
          noticeEl.textContent = 'Issue status and internal notes saved.';
          noticeEl.hidden = false;
        }
        showToast('Query updated.', 'ok');
      } catch (err) {
        if (qdNotice) {
          qdNotice.className = 'notice notice--bad';
          qdNotice.textContent = err.message;
          qdNotice.hidden = false;
        }
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = 'Save Status & Notes';
        }
      }
    });

    document.getElementById('btnDeleteQueryStep1')?.addEventListener('click', () => {
      document.getElementById('queryDeleteConfirmBar').hidden = false;
      document.getElementById('btnDeleteQueryStep1').hidden = true;
    });
    document.getElementById('btnDeleteQueryCancel')?.addEventListener('click', () => {
      document.getElementById('queryDeleteConfirmBar').hidden = true;
      document.getElementById('btnDeleteQueryStep1').hidden = false;
    });
    document.getElementById('btnDeleteQueryConfirm')?.addEventListener('click', async () => {
      if (!activeQueryId) return;
      const btn = document.getElementById('btnDeleteQueryConfirm');
      btn.disabled = true;
      try {
        await api(`/api/contact/queries/${encodeURIComponent(activeQueryId)}`, { method: 'DELETE' });
        queryDetailModal?.close();
        activeQueryId = null;
        showToast('Query deleted.', 'ok');
        loadContactQueries();
      } catch (err) {
        showToast(err.message, 'bad');
      } finally {
        btn.disabled = false;
      }
    });

    initChatbotAdmin();
    initSiteContentAdmin();
    setupTrackReportsAdminListeners();
    adminTabsSetup = true;
  }

  function switchAdminTab(tab) {
    document.querySelectorAll('.admin-tab-btn').forEach(btn => {
      const isCurrent = btn.dataset.adminTab === tab;
      btn.className = isCurrent ? 'btn btn--sm btn--primary admin-tab-btn' : 'btn btn--sm btn--ghost admin-tab-btn';
    });
    document.querySelectorAll('.admin-tab-view').forEach(v => { v.hidden = true; });
    const viewEl = document.getElementById(`adminView_${tab}`);
    if (viewEl) viewEl.hidden = false;

    if (tab === 'submissions') renderAdminSubmissionsRows();
    else if (tab === 'overview') loadAdminOverview();
    else if (tab === 'users') loadAdminUsers();
    else if (tab === 'tracks') loadAdminTracks();
    else if (tab === 'reports') loadAdminTrackReports();
    else if (tab === 'committee') loadAdminCommittee();
    else if (tab === 'logs') loadActivityLogs();
    else if (tab === 'queries') loadContactQueries();
    else if (tab === 'chatbot') loadChatbotSubtab(activeChatbotSubtab);
    else if (tab === 'content') loadSiteContent();
    else if (tab === 'settings') {
      loadConferenceSettings();
      loadAdminSmtpSettings();
    }
  }

  function showSmtpNotice(message, tone = 'info') {
    const smtpNotice = document.getElementById('smtpSettingsNotice');
    if (!smtpNotice) return;
    if (!message) {
      smtpNotice.hidden = true;
      smtpNotice.textContent = '';
      return;
    }
    const cls = tone === 'ok' ? 'notice--ok' : tone === 'warn' ? 'notice--warn' : tone === 'bad' ? 'notice--bad' : 'notice--info';
    smtpNotice.className = `notice ${cls}`;
    smtpNotice.textContent = message;
    smtpNotice.hidden = false;
  }

  function setSmtpBadge(text, tone = '') {
    const badgeWrap = document.getElementById('smtpConnectionBadge');
    if (!badgeWrap) return;
    badgeWrap.innerHTML = pill(text, tone);
  }

  function renderSmtpConfigSummary(cfg = {}, { verified = null } = {}) {
    const authModeEl = document.getElementById('smtpAuthMode');
    const authEmailEl = document.getElementById('smtpAuthorizedEmail');
    const serverEl = document.getElementById('smtpServerHost');
    const fromEl = document.getElementById('smtpFromAddr');
    const credsEl = document.getElementById('smtpOAuthCreds');
    const metaEl = document.getElementById('smtpStatusMeta');

    if (authModeEl) {
      authModeEl.textContent = cfg.authMode === 'oauth2'
        ? 'Gmail OAuth2 (XOAUTH2)'
        : (cfg.authMode === 'password' ? 'SMTP Password / App Password' : 'Not Configured');
    }
    if (authEmailEl) {
      authEmailEl.textContent = cfg.oauthAuthorizedEmail
        || (cfg.hasOAuthRefreshToken ? (cfg.user || 'Authorized') : 'Not connected');
    }
    if (serverEl) {
      serverEl.textContent = cfg.host
        ? `${cfg.host}:${cfg.port || 465} (${cfg.secure ? 'SSL/TLS' : 'STARTTLS'})`
        : 'Not set';
    }
    if (fromEl) {
      fromEl.textContent = cfg.from || cfg.user || 'Not set';
    }
    if (credsEl) {
      if (cfg.hasOAuthClient && cfg.hasOAuthRefreshToken) {
        credsEl.textContent = 'OAuth client ready · Refresh token saved';
      } else if (cfg.hasOAuthClient) {
        credsEl.textContent = 'OAuth client ready · Authorization pending';
      } else {
        credsEl.textContent = 'OAuth client not configured';
      }
    }
    if (metaEl) {
      const parts = [];
      if (cfg.oauthRedirectUri) parts.push(`Callback URI: ${cfg.oauthRedirectUri}`);
      if (cfg.oauthUpdatedAt) parts.push(`Authorized: ${formatDate(cfg.oauthUpdatedAt, true)}`);
      if (cfg.disabled) parts.push('SMTP_DISABLED is enabled');
      if (cfg.isTestMode) parts.push('Test mode active');
      metaEl.textContent = parts.join(' · ');
    }

    if (verified === true) {
      setSmtpBadge('Connected & Verified', 'ok');
    } else if (verified === false) {
      setSmtpBadge('Connection Failed', 'bad');
    } else if (cfg.disabled) {
      setSmtpBadge('SMTP Disabled', 'warn');
    } else if (!cfg.configured) {
      setSmtpBadge('Not Configured', 'bad');
    } else if (cfg.authMode === 'oauth2') {
      setSmtpBadge('OAuth2 Configured', 'ok');
    } else {
      setSmtpBadge('Password Auth (Unverified)', 'warn');
    }

    const setSmtpField = (id, v) => { const el = document.getElementById(id); if (el) el.value = v ?? ''; };
    setSmtpField('smtpCfgHost', cfg.host || 'smtp.gmail.com');
    setSmtpField('smtpCfgPort', cfg.port || 465);
    const secEl = document.getElementById('smtpCfgSecure');
    if (secEl) secEl.value = cfg.secure === false ? 'false' : 'true';
    setSmtpField('smtpCfgUser', cfg.user || '');
    setSmtpField('smtpCfgFrom', cfg.from || '');
    setSmtpField('smtpCfgOAuthClientId', cfg.oauthClientId || '');
    setSmtpField('smtpCfgOAuthRedirectUri', cfg.oauthRedirectUri || '');
    const disEl = document.getElementById('smtpCfgDisabled');
    if (disEl) disEl.checked = Boolean(cfg.disabled);
    const passEl = document.getElementById('smtpCfgPass');
    if (passEl) {
      passEl.value = '';
      passEl.placeholder = cfg.hasPassword ? 'Saved (leave blank to keep existing)' : 'Enter SMTP password or Gmail App Password';
    }
    const secInputEl = document.getElementById('smtpCfgOAuthSecret');
    if (secInputEl) {
      secInputEl.value = '';
      secInputEl.placeholder = cfg.hasOAuthClient ? 'Saved (leave blank to keep existing)' : 'Enter Google OAuth Client Secret';
    }
    const testToEl = document.getElementById('smtpTestEmailTo');
    if (testToEl && !testToEl.value) testToEl.value = me?.email || cfg.user || '';
  }

  async function verifySmtpConnection({ fromOAuthReturn = false } = {}) {
    if (!me || me.role !== 'admin') return;
    const verifyBtn = document.getElementById('btnVerifySmtp');
    const origText = verifyBtn?.textContent || 'Verify SMTP Connection';
    if (verifyBtn) {
      verifyBtn.disabled = true;
      verifyBtn.textContent = 'Verifying…';
    }
    setSmtpBadge('Verifying…', 'info');

    try {
      const res = await api('/api/staff/smtp/verify', { method: 'POST', body: { force: true } });
      if (res?.config) {
        renderSmtpConfigSummary(res.config, { verified: Boolean(res.ok) });
      }
      if (res?.ok) {
        const msg = fromOAuthReturn
          ? 'Gmail OAuth2 connected and live SMTP connection verified successfully.'
          : 'SMTP connection verified successfully.';
        showSmtpNotice(msg, 'ok');
        showToast(msg, 'ok');
      } else if (res?.skipped) {
        setSmtpBadge(`Skipped (${res.reason || 'disabled'})`, 'warn');
        const msg = res.reason === 'smtp_not_configured'
          ? 'SMTP is not configured yet. Enter your SMTP host, email, and App Password below (or authorize Gmail OAuth2) and click Save & Verify SMTP.'
          : `SMTP verification skipped (${res.reason || 'disabled'}).`;
        showSmtpNotice(msg, 'warn');
        showToast(msg, 'warn');
      } else {
        setSmtpBadge('Connection Failed', 'bad');
        const detail = res?.error || res?.reason || 'Could not verify SMTP connection.';
        const msg = fromOAuthReturn
          ? `Gmail OAuth2 was saved, but SMTP verification failed: ${detail}`
          : `SMTP verification failed: ${detail}`;
        showSmtpNotice(msg, 'bad');
        showToast(msg, 'bad');
      }
    } catch (err) {
      setSmtpBadge('Verification Error', 'bad');
      const msg = `SMTP verification request failed: ${err.message}`;
      showSmtpNotice(msg, 'bad');
      showToast(msg, 'bad');
    } finally {
      if (verifyBtn) {
        verifyBtn.disabled = false;
        verifyBtn.textContent = origText;
      }
    }
  }

  async function loadSmtpStatus({ autoVerify = false } = {}) {
    if (!me || me.role !== 'admin') return;
    try {
      const data = await api('/api/staff/smtp/status');
      const cfg = data?.config || {};
      renderSmtpConfigSummary(cfg);
      if (autoVerify) {
        await verifySmtpConnection({ fromOAuthReturn: true });
      }
    } catch (err) {
      setSmtpBadge('Status Unavailable', 'bad');
      showSmtpNotice(`Failed to load SMTP status: ${err.message}`, 'bad');
    }
  }

  async function loadAdminSmtpSettings() {
    if (!me || me.role !== 'admin') return;
    const feedback = pendingOAuthFeedback;
    pendingOAuthFeedback = null;

    if (feedback) {
      try {
        window.history?.replaceState?.(null, '', '/dashboard?tab=settings');
      } catch { /* ignore history errors */ }

      if (feedback.oauth === 'success') {
        showSmtpNotice('Gmail OAuth2 authorization completed. Checking live SMTP connection…', 'info');
        await loadSmtpStatus({ autoVerify: true });
        return;
      }

      const errMsg = feedback.oauthError || 'Gmail OAuth2 authorization failed. Please try connecting again.';
      showSmtpNotice(errMsg, 'bad');
      showToast(errMsg, 'bad');
    }

    await loadSmtpStatus({ autoVerify: false });
  }

  async function connectGmailOAuth() {
    if (!me || me.role !== 'admin') return;
    const connectBtn = document.getElementById('btnConnectGmail');
    const verifyBtn = document.getElementById('btnVerifySmtp');
    const origText = connectBtn?.textContent || 'Connect Gmail';

    if (connectBtn) {
      connectBtn.disabled = true;
      connectBtn.textContent = 'Connecting…';
    }
    if (verifyBtn) verifyBtn.disabled = true;
    showSmtpNotice('Starting Google OAuth 2.0 authorization…', 'info');

    try {
      const res = await api('/api/staff/smtp/oauth-start', { method: 'POST', body: {} });
      let parsedUrl;
      try {
        parsedUrl = new URL(String(res?.authUrl || ''));
      } catch {
        throw new Error('Server returned an invalid Google OAuth URL.');
      }
      if (parsedUrl.protocol !== 'https:' || parsedUrl.hostname !== 'accounts.google.com') {
        throw new Error('Unexpected OAuth authorization host returned by server.');
      }
      window.location.assign(parsedUrl.toString());
    } catch (err) {
      showSmtpNotice(`Could not start Gmail OAuth: ${err.message}`, 'bad');
      showToast(err.message, 'bad');
      if (connectBtn) {
        connectBtn.disabled = false;
        connectBtn.textContent = origText;
      }
      if (verifyBtn) verifyBtn.disabled = false;
    }
  }

  document.getElementById('btnConnectGmail')?.addEventListener('click', connectGmailOAuth);
  document.getElementById('btnVerifySmtp')?.addEventListener('click', () => verifySmtpConnection({ fromOAuthReturn: false }));

  document.getElementById('btnToggleSmtpPass')?.addEventListener('click', () => {
    const inp = document.getElementById('smtpCfgPass');
    const btn = document.getElementById('btnToggleSmtpPass');
    if (!inp || !btn) return;
    const isPass = inp.type === 'password';
    inp.type = isPass ? 'text' : 'password';
    btn.textContent = isPass ? 'Hide' : 'Show';
  });

  document.getElementById('smtpCfgSecure')?.addEventListener('change', event => {
    const portEl = document.getElementById('smtpCfgPort');
    if (!portEl) return;
    if (event.target.value === 'true' && portEl.value === '587') portEl.value = '465';
    else if (event.target.value === 'false' && portEl.value === '465') portEl.value = '587';
  });

  document.getElementById('smtpConfigForm')?.addEventListener('submit', async event => {
    event.preventDefault();
    const saveBtn = document.getElementById('btnSaveSmtpConfig');
    const origText = saveBtn?.textContent || 'Save & Verify SMTP';
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Saving & Verifying...'; }
    showSmtpNotice('Saving SMTP configuration and verifying connection…', 'info');

    try {
      const body = {
        host: document.getElementById('smtpCfgHost')?.value.trim() || '',
        port: Number(document.getElementById('smtpCfgPort')?.value) || 465,
        secure: document.getElementById('smtpCfgSecure')?.value === 'true',
        user: document.getElementById('smtpCfgUser')?.value.trim() || '',
        from: document.getElementById('smtpCfgFrom')?.value.trim() || '',
        disabled: Boolean(document.getElementById('smtpCfgDisabled')?.checked),
        clientId: document.getElementById('smtpCfgOAuthClientId')?.value.trim() || '',
        redirectUri: document.getElementById('smtpCfgOAuthRedirectUri')?.value.trim() || '',
        verify: true
      };
      const passVal = document.getElementById('smtpCfgPass')?.value || '';
      if (passVal) body.pass = passVal;
      const secretVal = document.getElementById('smtpCfgOAuthSecret')?.value.trim() || '';
      if (secretVal) body.clientSecret = secretVal;

      const res = await api('/api/staff/smtp/config', { method: 'PUT', body });
      const vr = res?.verifyResult;
      if (res?.config) {
        renderSmtpConfigSummary(res.config, { verified: vr ? Boolean(vr.ok) : null });
      }
      if (vr?.ok) {
        showSmtpNotice('SMTP settings saved and live SMTP connection verified!', 'ok');
        showToast('SMTP configured and verified!', 'ok');
      } else if (vr && !vr.skipped) {
        const detail = vr.error || vr.reason || 'Could not authenticate with SMTP server.';
        showSmtpNotice(`SMTP settings saved, but connection failed: ${detail}`, 'bad');
        showToast(`SMTP connection failed: ${detail}`, 'bad');
      } else {
        showSmtpNotice('SMTP settings saved.', res?.config?.configured ? 'info' : 'warn');
        showToast('SMTP settings saved.', 'ok');
      }
    } catch (err) {
      showSmtpNotice(`Failed to save SMTP settings: ${err.message}`, 'bad');
      showToast(err.message, 'bad');
    } finally {
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = origText; }
    }
  });

  document.getElementById('btnSendTestEmail')?.addEventListener('click', async () => {
    const btn = document.getElementById('btnSendTestEmail');
    const to = document.getElementById('smtpTestEmailTo')?.value.trim() || '';
    if (btn) { btn.disabled = true; btn.textContent = 'Sending...'; }
    try {
      const res = await api('/api/staff/smtp/test-email', { method: 'POST', body: { to } });
      if (res?.ok) {
        showSmtpNotice(`Test email sent successfully to ${to || 'recipient'}.`, 'ok');
        showToast('Test email sent!', 'ok');
      } else {
        const reason = res?.result?.error || res?.result?.reason || 'SMTP is not configured or rejected the email.';
        showSmtpNotice(`Could not send test email: ${reason}`, 'bad');
        showToast(`Test email failed: ${reason}`, 'bad');
      }
    } catch (err) {
      showSmtpNotice(`Test email error: ${err.message}`, 'bad');
      showToast(err.message, 'bad');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Send Test Email'; }
    }
  });

  async function loadConferenceSettings() {
    const notice = document.getElementById('confSettingsNotice');
    if (notice) notice.hidden = true;
    try {
      const data = await api('/api/staff/conference/settings');
      if (data) {
        if (data.conferenceName) document.getElementById('confSettingName').value = data.conferenceName;
        if (data.venue) document.getElementById('confSettingVenue').value = data.venue;
        const d = data.dates || {};
        if (d.abstractDeadline) document.getElementById('confAbstractDeadline').value = d.abstractDeadline;
        if (d.abstractDecisions) document.getElementById('confAbstractDecisions').value = d.abstractDecisions;
        if (d.fullPaperDeadline) document.getElementById('confFullPaperDeadline').value = d.fullPaperDeadline;
        if (d.paperDecisions) document.getElementById('confPaperDecisions').value = d.paperDecisions;
        if (d.earlyBird) document.getElementById('confEarlyBird').value = d.earlyBird;
        if (d.cameraReadyDeadline) document.getElementById('confCameraReadyDeadline').value = d.cameraReadyDeadline;
        if (d.conferenceStart) document.getElementById('confStartDate').value = d.conferenceStart;
        if (d.conferenceEnd) document.getElementById('confEndDate').value = d.conferenceEnd;
      }
    } catch (err) {
      if (notice) {
        notice.className = 'notice notice--bad';
        notice.textContent = 'Failed to load conference settings: ' + err.message;
        notice.hidden = false;
      }
    }
  }

  async function saveConferenceSettings(event) {
    if (event) event.preventDefault();
    const formEl = document.getElementById('confSettingsForm');
    clearFieldErrors(formEl);
    const notice = document.getElementById('confSettingsNotice');
    if (notice) notice.hidden = true;

    const confName = document.getElementById('confSettingName')?.value.trim();
    const confVenue = document.getElementById('confSettingVenue')?.value.trim();
    const dateIds = [
      ['confAbstractDeadline', 'abstractDeadline'],
      ['confAbstractDecisions', 'abstractDecisions'],
      ['confFullPaperDeadline', 'fullPaperDeadline'],
      ['confPaperDecisions', 'paperDecisions'],
      ['confEarlyBird', 'earlyBird'],
      ['confCameraReadyDeadline', 'cameraReadyDeadline'],
      ['confStartDate', 'conferenceStart'],
      ['confEndDate', 'conferenceEnd']
    ];
    let hasErr = false;
    if (!confName) { showFieldError('confSettingName', 'Conference name is required.'); hasErr = true; }
    if (!confVenue) { showFieldError('confSettingVenue', 'Venue is required.'); hasErr = true; }
    const datesPayload = {};
    for (const [id, key] of dateIds) {
      const val = document.getElementById(id)?.value;
      if (!val || !/^\d{4}-\d{2}-\d{2}$/.test(val)) {
        showFieldError(id, 'Select a valid YYYY-MM-DD date.');
        hasErr = true;
      } else {
        datesPayload[key] = val;
      }
    }
    if (hasErr) {
      if (notice) {
        notice.className = 'notice notice--bad';
        notice.textContent = 'Please fix the highlighted settings fields.';
        notice.hidden = false;
      }
      return;
    }

    const body = {
      conferenceName: confName,
      venue: confVenue,
      dates: datesPayload
    };
    try {
      const res = await api('/api/staff/conference/settings', { method: 'PUT', body });
      if (res?.settings?.dates && meta) meta.dates = res.settings.dates;
      if (notice) {
        notice.className = 'notice notice--ok';
        notice.textContent = 'Conference settings and deadlines saved successfully.';
        notice.hidden = false;
        notice.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
      showToast('Conference settings updated.', 'ok');
    } catch (err) {
      if (notice) {
        notice.className = 'notice notice--bad';
        notice.textContent = err.message;
        notice.hidden = false;
        notice.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }
  }

  document.getElementById('confSettingsForm')?.addEventListener('submit', saveConferenceSettings);
  document.getElementById('btnSaveConfSettingsTop')?.addEventListener('click', saveConferenceSettings);

  // Admin Submissions Rows
  const reviewsThisRound = s => (s.reviews || []).filter(r => r.round === (s.round || 1));
  const readyForDecision = s => s.status === 'under_review' && (
    reviewsThisRound(s).length >= 1 ||
    (s.reviews || []).length >= 1 ||
    Boolean(s.trackChairRecommendation?.recommendation || (s.trackChairRecommendations && s.trackChairRecommendations.length > 0) || s.trackChairRecommendation)
  );

  function renderAdminSubmissionsRows() {
    const statusVal = document.getElementById('statusFilter')?.value || '';
    const themeVal = document.getElementById('themeFilter')?.value || '';
    const query = (document.getElementById('search')?.value || '').trim().toLowerCase();

    // Stats
    const STAT_FILTERS = [
      { value: '', label: 'All submissions', test: () => true },
      { value: 'abstract_review', label: 'Abstracts to screen', test: s => s.status === 'abstract_review' },
      { value: 'under_review', label: 'In peer review', test: s => s.status === 'under_review' },
      { value: 'ready', label: 'Ready for decision', test: readyForDecision },
      { value: 'camera_ready_check', label: 'Camera-ready check', test: s => ['camera_ready_check', 'camera_ready_track_check', 'camera_ready_admin_check'].includes(s.status) }
    ];
    document.getElementById('stats').innerHTML = STAT_FILTERS.map(f =>
      `<button type="button" class="stat" data-admin-filter="${f.value}" aria-pressed="${f.value === statusVal}"><strong>${items.filter(f.test).length}</strong><span>${f.label}</span></button>`
    ).join('');
    document.querySelectorAll('[data-admin-filter]').forEach(b => b.addEventListener('click', () => {
      document.getElementById('statusFilter').value = b.dataset.adminFilter;
      renderAdminSubmissionsRows();
    }));

    const shown = items
      .filter(s => !statusVal || (statusVal === 'ready' ? readyForDecision(s) : (statusVal === 'camera_ready_check' ? ['camera_ready_check', 'camera_ready_track_check', 'camera_ready_admin_check'].includes(s.status) : s.status === statusVal)))
      .filter(s => !themeVal || s.theme === themeVal)
      .filter(s => !query || [s.id, s.title, s.authors, s.contact?.name, s.contact?.email].join(' ').toLowerCase().includes(query))
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));

    const tbody = document.getElementById('rows');
    if (!shown.length) {
      tbody.innerHTML = `<tr><td colspan="8" class="empty">${items.length ? 'No submissions match current filters.' : 'No submissions received yet.'}</td></tr>`;
      renderPaginationBar('adminSubmissionsPager', { page: 1, totalPages: 1, total: 0, pageSize: 25 }, () => {});
      return;
    }

    const pager = paginateClient(shown, adminSubPage, 25);
    adminSubPage = pager.page;

    tbody.innerHTML = pager.slice.map(s => {
      const fee = FEE_STATUS[s.fee?.status] || { text: 'Unpaid', tone: 'warn' };
      const count = reviewsThisRound(s).length;
      const reviewCell = s.round ? `${count} of ${Math.max(meta?.minReviews || 2, (s.reviewers || []).length)}${readyForDecision(s) ? ' ' + pill('ready', 'ok') : ''}` : '<span class="muted">—</span>';
      return `<tr>
        <td><span class="id-chip">${e(s.id)}</span><br><span class="muted small">${formatDate(s.createdAt)}</span></td>
        <td><button type="button" class="row-link" data-open="${e(s.id)}"><strong>${e(s.title)}</strong></button><br><span class="muted small">${e(s.paperType || '')} &middot; ${e(s.format || '')}</span></td>
        <td>${e(s.contact?.name || s.authors || '')}<br><span class="muted small">${e(s.country || '')}</span></td>
        <td class="small">${e(s.theme || '')}</td>
        <td>${pill(s.label || s.status, s.tone || '')}</td>
        <td class="small">${reviewCell}</td>
        <td>${pill(fee.text, fee.tone)}</td>
        <td style="text-align:right;white-space:nowrap;"><button type="button" class="btn btn--ghost btn--sm" data-open="${e(s.id)}">Manage &rarr;</button></td>
      </tr>`;
    }).join('');

    tbody.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', () => openAdminDrawer(b.dataset.open)));
    renderPaginationBar('adminSubmissionsPager', pager, nextP => {
      adminSubPage = nextP;
      renderAdminSubmissionsRows();
    });
  }

  // Admin Overview & KPIs
  async function loadAdminOverview() {
    try {
      const stats = await api('/api/staff/admin-stats');
      const grid = document.getElementById('adminKpiGrid');
      grid.innerHTML = [
        { label: 'Registered Authors', count: stats.totalRegisteredAuthors },
        { label: 'Track Chairs', count: stats.totalTrackChairs },
        { label: 'Peer Reviewers', count: stats.totalReviewers },
        { label: 'Total Submissions', count: stats.totalSubmissions },
        { label: 'Pending Abstract Screening', count: stats.pendingAbstractScreening },
        { label: 'Abstracts Approved', count: stats.abstractsApproved },
        { label: 'Full Papers Received', count: stats.totalFullPapers },
        { label: 'Papers Assigned to Reviewers', count: stats.papersAssignedToReviewers },
        { label: 'Completed Reviews', count: stats.papersReviewed },
        { label: 'Awaiting Reviews', count: stats.papersAwaitingReview },
        { label: 'Final Decisions Completed', count: stats.completedDecisions },
        { label: 'Active Conference Tracks', count: stats.totalTracks }
      ].map(k => `
        <div class="card card--flat" style="padding:1rem;background:var(--tint);border-radius:8px;">
          <strong style="font-size:1.75rem;display:block;color:var(--warm);">${k.count}</strong>
          <span class="muted small" style="font-weight:600;">${e(k.label)}</span>
        </div>
      `).join('');
    } catch (err) {
      document.getElementById('adminKpiGrid').innerHTML = `<p class="notice notice--bad">${e(err.message)}</p>`;
    }
  }

  // Admin User Management
  async function loadAdminUsers() {
    const tbody = document.getElementById('userRows');
    if (tbody) tbody.innerHTML = '<tr><td colspan="9" class="empty">Loading users...</td></tr>';
    try {
      const [usersList, trks] = await Promise.all([
        api('/api/staff/users'),
        getAdminTracksCached()
      ]);
      adminUsersCache = usersList;
      const trackFilter = document.getElementById('userTrackFilter');
      if (trackFilter) {
        const prev = trackFilter.value;
        trackFilter.innerHTML = '<option value="">All Tracks</option>' +
          trks.map(t => `<option value="${e(t.id)}">${t.no ? `Track ${e(t.no)}: ` : ''}${e(t.title)}</option>`).join('');
        if (prev && trks.some(t => t.id === prev || t.title === prev)) trackFilter.value = prev;
      }
      renderAdminUserRows();
    } catch (err) {
      if (tbody) tbody.innerHTML = `<tr><td colspan="9" class="notice notice--bad">${e(err.message)}</td></tr>`;
    }
  }

  function renderAdminUserRows() {
    const search = (document.getElementById('userSearch')?.value || '').trim().toLowerCase();
    const roleVal = document.getElementById('userRoleFilter')?.value || '';
    const trackVal = document.getElementById('userTrackFilter')?.value || '';
    const statusVal = document.getElementById('userStatusFilter')?.value || '';

    const selectedTrackObj = trackVal ? (adminTracksCache || []).find(t => t.id === trackVal || t.title === trackVal) : null;

    const filtered = adminUsersCache.filter(u => {
      if (roleVal && u.role !== roleVal) return false;
      if (statusVal === 'active' && u.active === false) return false;
      if (statusVal === 'inactive' && u.active !== false) return false;
      if (trackVal) {
        const uTrackIds = (u.trackIds || []).map(x => String(x).toLowerCase());
        const uTracks = (u.tracks || (u.track ? [u.track] : [])).map(x => String(x).toLowerCase());
        const matchesId = uTrackIds.includes(trackVal.toLowerCase());
        const matchesTitle = selectedTrackObj && uTracks.includes(String(selectedTrackObj.title || '').toLowerCase());
        if (!matchesId && !matchesTitle) return false;
      }
      if (!search) return true;
      return [u.username, u.name, u.email, u.affiliation, ...(u.tracks || [])].join(' ').toLowerCase().includes(search);
    });

    const tbody = document.getElementById('userRows');
    if (!filtered.length) {
      tbody.innerHTML = '<tr><td colspan="9" class="empty">No users match the criteria.</td></tr>';
      renderPaginationBar('adminUsersPager', { page: 1, totalPages: 1, total: 0, pageSize: 25 }, () => {});
      return;
    }

    const pager = paginateClient(filtered, adminUsersPage, 25);
    adminUsersPage = pager.page;

    tbody.innerHTML = pager.slice.map(u => {
      const rolePill = {
        admin: '<span class="pill pill--bad">Admin</span>',
        track_chair: '<span class="pill pill--ok">Track Chair</span>',
        reviewer: '<span class="pill pill--info">Reviewer</span>',
        author: '<span class="pill">Author</span>'
      }[u.role] || `<span class="pill">${e(u.role)}</span>`;

      const workload = u.workload || {};
      let workloadText = '—';
      if (u.role === 'reviewer') workloadText = `${workload.completedReviews || 0} / ${workload.assignedCount || 0} reviewed`;
      else if (u.role === 'track_chair' || u.role === 'author') workloadText = `${workload.submissionCount || 0} papers`;

      const uTrackList = (u.tracks && u.tracks.length) ? u.tracks : (u.track ? [u.track] : []);
      const tracksHtml = uTrackList.length
        ? (uTrackList.length > 1
            ? `<span class="pill pill--info small" style="margin-bottom:2px;">${uTrackList.length} Tracks</span><div class="muted small">${e(uTrackList.join(' · '))}</div>`
            : e(uTrackList[0]))
        : '<span class="muted">—</span>';
      const isSelf = me && String(u.username || '').toLowerCase() === String(me.username || '').toLowerCase();

      return `<tr>
        <td style="max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${e(u.username)}"><strong>${e(u.username)}</strong></td>
        <td style="max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${e(u.name || u.username)}">${e(u.name || u.username)}</td>
        <td>${rolePill}</td>
        <td style="max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${e(u.email)}"><a href="mailto:${e(u.email)}" class="small muted">${e(u.email)}</a></td>
        <td class="small" style="max-width:140px;overflow:hidden;text-overflow:ellipsis;" title="${e(u.affiliation || '')}">${e(u.affiliation || '—')}</td>
        <td class="small">${tracksHtml}</td>
        <td class="small">${workloadText}</td>
        <td>${u.active !== false ? '<span class="pill pill--ok">Active</span>' : '<span class="pill pill--warn">Inactive</span>'}</td>
        <td style="text-align:right;white-space:nowrap;">
          <div style="display:inline-flex;gap:0.35rem;justify-content:flex-end;">
            <button type="button" class="btn btn--ghost btn--sm btn-edit-user" data-user="${e(u.username)}">Edit</button>
            <button type="button" class="btn btn--ghost btn--sm btn-toggle-user" data-user="${e(u.username)}" data-active="${u.active !== false}">
              ${u.active !== false ? 'Deactivate' : 'Activate'}
            </button>
            <button type="button" class="btn btn--ghost btn--sm btn-reset-pw" data-user="${e(u.username)}">Reset PW</button>
            <button type="button" class="btn btn--ghost btn--sm btn-delete-user" data-user="${e(u.username)}" style="color:var(--red);"${isSelf ? ' disabled title="Cannot delete your own active account"' : ''}>Delete</button>
          </div>
        </td>
      </tr>`;
    }).join('');

    renderPaginationBar('adminUsersPager', pager, nextP => {
      adminUsersPage = nextP;
      renderAdminUserRows();
    });

    tbody.querySelectorAll('.btn-edit-user').forEach(b => {
      b.addEventListener('click', async () => {
        const username = b.dataset.user;
        const u = adminUsersCache.find(item => item.username === username);
        if (!u || !editUserModal) return;

        const formEl = document.getElementById('editUserForm');
        clearFieldErrors(formEl);
        formEl?.reset();
        const nBox = document.getElementById('editUserNotice');
        if (nBox) nBox.hidden = true;

        document.getElementById('editUserOrigUsername').value = u.username;
        document.getElementById('editUserChip').textContent = u.username;
        document.getElementById('editUserModalTitle').textContent = `Edit User: ${u.name || u.username}`;
        document.getElementById('editUserUsername').value = u.username || '';
        document.getElementById('editUserRole').value = u.role || 'author';
        document.getElementById('editUserTitle').value = u.title || '';
        document.getElementById('editUserName').value = u.name || '';
        document.getElementById('editUserEmail').value = u.email || '';
        document.getElementById('editUserAffiliation').value = u.affiliation || '';
        document.getElementById('editUserDept').value = u.department || '';
        document.getElementById('editUserCountry').value = u.country || 'Pakistan';
        document.getElementById('editUserScholarUrl').value = u.scholarUrl || '';
        document.getElementById('editUserPassword').value = '';
        document.getElementById('editUserActive').checked = u.active !== false;

        const trks = await getAdminTracksCached();
        const selectedVals = [...(u.trackIds || []), ...(u.tracks || (u.track ? [u.track] : []))];
        renderTrackCheckboxList(document.getElementById('editUserTracks'), trks, selectedVals, 'editUserTrackPick');

        editUserModal.showModal();
      });
    });

    tbody.querySelectorAll('.btn-toggle-user').forEach(b => {
      b.addEventListener('click', async () => {
        const username = b.dataset.user;
        const currentActive = b.dataset.active === 'true';
        try {
          await api(`/api/staff/users/${encodeURIComponent(username)}`, { method: 'PUT', body: { active: !currentActive } });
          showToast(`Account ${username} ${currentActive ? 'deactivated' : 'activated'}.`, 'ok');
          loadAdminUsers();
        } catch (err) { showToast(err.message, 'bad'); }
      });
    });

    tbody.querySelectorAll('.btn-reset-pw').forEach(b => {
      b.addEventListener('click', () => {
        const username = b.dataset.user;
        if (!resetPasswordModal) return;
        document.getElementById('resetPwUsername').value = username;
        document.getElementById('resetPwUsernameChip').textContent = username;
        document.getElementById('resetPwNewPassword').value = '';
        document.getElementById('resetPwConfirmPassword').value = '';
        const nBox = document.getElementById('resetPwNotice');
        if (nBox) nBox.hidden = true;
        resetPasswordModal.showModal();
      });
    });

    tbody.querySelectorAll('.btn-delete-user').forEach(b => {
      b.addEventListener('click', () => {
        const username = b.dataset.user;
        const u = adminUsersCache.find(item => item.username === username);
        if (!u || !deleteUserModal) return;

        const summaryEl = document.getElementById('deleteUserSummary');
        const noticeEl = document.getElementById('deleteUserNotice');
        const confirmBtn = document.getElementById('btnConfirmDeleteUser');

        if (noticeEl) {
          noticeEl.hidden = true;
          noticeEl.textContent = '';
        }

        const workload = u.workload || {};
        const extraNote = u.role === 'reviewer' && workload.assignedCount
          ? `<div class="small muted" style="margin-top:0.35rem;">Assigned papers: ${workload.assignedCount} (${workload.completedReviews || 0} reviewed)</div>`
          : (u.role === 'author' || u.role === 'track_chair') && workload.submissionCount
            ? `<div class="small muted" style="margin-top:0.35rem;">Associated papers: ${workload.submissionCount}</div>`
            : '';

        if (summaryEl) {
          summaryEl.innerHTML = `
            <div><strong>${e(u.name || u.username)}</strong> <code class="small">${e(u.username)}</code></div>
            <div class="small muted" style="margin-top:0.2rem;">${e((u.role || '').replace('_', ' '))} &middot; ${e(u.email || '—')}</div>
            ${extraNote}
          `;
        }

        if (confirmBtn) {
          confirmBtn.dataset.user = username;
          confirmBtn.disabled = false;
          confirmBtn.textContent = 'Delete User';
        }
        deleteUserModal.showModal();
      });
    });
  }

  document.getElementById('btnConfirmDeleteUser')?.addEventListener('click', async event => {
    const confirmBtn = event.currentTarget;
    const username = confirmBtn.dataset.user;
    if (!username) return;

    const noticeEl = document.getElementById('deleteUserNotice');
    if (noticeEl) noticeEl.hidden = true;
    confirmBtn.disabled = true;
    confirmBtn.textContent = 'Deleting...';

    try {
      await api(`/api/staff/users/${encodeURIComponent(username)}`, { method: 'DELETE' });
      deleteUserModal?.close();
      showToast(`User "${username}" has been deleted.`, 'ok');
      loadAdminUsers();
    } catch (err) {
      if (noticeEl) {
        noticeEl.textContent = err.message;
        noticeEl.hidden = false;
      } else {
        showToast(err.message, 'bad');
      }
      confirmBtn.disabled = false;
      confirmBtn.textContent = 'Delete User';
    }
  });

  // Admin Dynamic Track Management
  async function loadAdminTracks() {
    try {
      adminTracksCache = await api('/api/staff/tracks');
      const tbody = document.getElementById('trackRows');
      if (!adminTracksCache.length) {
        tbody.innerHTML = '<tr><td colspan="8" class="empty">No tracks configured yet.</td></tr>';
        return;
      }

      tbody.innerHTML = adminTracksCache.map(t => {
        const chairAccounts = (Array.isArray(t.chairUsernames) && t.chairUsernames.length)
          ? t.chairUsernames
          : (t.chairUsername ? [t.chairUsername] : []);
        return `
        <tr>
          <td><strong>${e(t.no || '')}</strong></td>
          <td>
            <div style="width:48px;height:32px;border-radius:4px;overflow:hidden;background:#e2e8f0;border:1px solid var(--line);display:flex;align-items:center;justify-content:center;">
              ${t.image ? `<img src="${e(t.image)}" alt="" style="width:100%;height:100%;object-fit:cover;">` : '<span style="font-size:0.65rem;color:var(--muted);">No Pic</span>'}
            </div>
          </td>
          <td><strong>${e((t.title || '').replace(/^track\s*\d+[\.\:\-]?\s*/i, '').replace(/^\d+[\.\:\-]?\s*/, '').trim())}</strong><br><span class="muted small">${e(t.summary || '')}</span></td>
          <td>${e(t.chair || t.chairName || '—')}</td>
          <td>${chairAccounts.length ? chairAccounts.map(u => `<code>@${e(u)}</code>`).join(' ') : '<span class="muted">—</span>'}</td>
          <td><strong>${t.submissionCount || 0}</strong></td>
          <td>${t.archived ? '<span class="pill pill--warn">Archived</span>' : '<span class="pill pill--ok">Active</span>'}</td>
          <td style="text-align:right;white-space:nowrap;">
            <div style="display:inline-flex;gap:0.35rem;justify-content:flex-end;white-space:nowrap;">
              <button type="button" class="btn btn--ghost btn--sm btn-edit-track" data-id="${e(t.id)}">Edit</button>
              <button type="button" class="btn btn--ghost btn--sm btn-archive-track" data-id="${e(t.id)}" data-archived="${Boolean(t.archived)}">
                ${t.archived ? 'Restore' : 'Archive'}
              </button>
              <button type="button" class="btn btn--ghost btn--sm btn-delete-track" data-id="${e(t.id)}" style="color:var(--red);">Delete</button>
            </div>
          </td>
        </tr>`;
      }).join('');

      tbody.querySelectorAll('.btn-edit-track').forEach(b => {
        b.addEventListener('click', async () => {
          const track = adminTracksCache.find(t => t.id === b.dataset.id);
          if (!track) return;
          const cleanTrackTitle = (track.title || '').replace(/^track\s*\d+[\.\:\-]?\s*/i, '').replace(/^\d+[\.\:\-]?\s*/, '').trim();
          document.getElementById('editTrackId').value = track.id;
          document.getElementById('trackNo').value = track.no || '';
          document.getElementById('trackTitle').value = cleanTrackTitle;
          document.getElementById('trackChairName').value = track.chair || track.chairName || '';
          document.getElementById('trackSummary').value = track.summary || '';
          document.getElementById('trackOverview').value = track.overview || '';
          document.getElementById('trackTopics').value = (track.topics || []).join('\n');
          document.getElementById('trackModalHeading').textContent = `Edit Track ${track.no || ''}: ${cleanTrackTitle}`;

          const preview = document.getElementById('trackImgPreview');
          const placeholder = document.getElementById('trackImgPlaceholder');
          const removeBtn = document.getElementById('btnRemoveTrackImg');
          const fileInput = document.getElementById('trackImgFileInput');
          const urlInput = document.getElementById('currentTrackImgUrl');
          if (fileInput) fileInput.value = '';
          if (urlInput) urlInput.value = track.image || '';
          if (track.image) {
            if (preview) { preview.src = track.image; preview.style.display = 'block'; }
            if (placeholder) placeholder.style.display = 'none';
            if (removeBtn) removeBtn.style.display = 'inline-block';
          } else {
            if (preview) { preview.src = ''; preview.style.display = 'none'; }
            if (placeholder) placeholder.style.display = 'block';
            if (removeBtn) removeBtn.style.display = 'none';
          }

          const usersList = await getAdminUsersCached();
          const chairs = usersList.filter(u => u.role === 'track_chair' || u.role === 'admin');
          const chairSelect = document.getElementById('trackChairUser');
          chairSelect.innerHTML = '<option value="">-- None Appointed --</option>' + chairs.map(c => `<option value="${e(c.username)}"${c.username === track.chairUsername ? ' selected' : ''}>${e(c.name || c.username)} (${c.username})</option>`).join('');
          const selectedChairUsers = Array.isArray(track.chairUsernames) && track.chairUsernames.length
            ? track.chairUsernames
            : (track.chairUsername ? [track.chairUsername] : []);
          renderChairUsersCheckboxes(document.getElementById('trackChairUsersBox'), chairs, selectedChairUsers);

          addTrackModal.showModal();
        });
      });

      tbody.querySelectorAll('.btn-archive-track').forEach(b => {
        b.addEventListener('click', async () => {
          const id = b.dataset.id;
          const isArchived = b.dataset.archived === 'true';
          try {
            await api(`/api/staff/tracks/${encodeURIComponent(id)}`, { method: 'PUT', body: { archived: !isArchived } });
            showToast(`Track ${isArchived ? 'restored' : 'archived'}.`, 'ok');
            loadAdminTracks();
          } catch (err) { showToast(err.message, 'bad'); }
        });
      });

      tbody.querySelectorAll('.btn-delete-track').forEach(b => {
        b.addEventListener('click', async () => {
          const id = b.dataset.id;
          const track = adminTracksCache.find(t => t.id === id);
          if (!confirm(`Are you sure you want to permanently delete track "${track?.title || id}"? This action cannot be undone.`)) return;
          try {
            await api(`/api/staff/tracks/${encodeURIComponent(id)}?permanent=true`, { method: 'DELETE' });
            showToast('Track deleted.', 'ok');
            loadAdminTracks();
          } catch (err) { showToast(err.message, 'bad'); }
        });
      });
    } catch (err) {
      document.getElementById('trackRows').innerHTML = `<tr><td colspan="8" class="notice notice--bad">${e(err.message)}</td></tr>`;
    }
  }

  // ========================================================
  // ADMIN & SHARED: TRACK REPORTS & SHARING
  // ========================================================
  function buildReportKpiCardsHtml(st = {}) {
    const kpis = [
      { label: 'Total Authors', count: st.totalAuthors ?? 0, tone: 'var(--warm)' },
      { label: 'Total Papers', count: st.totalPapers ?? 0, tone: 'var(--base)' },
      { label: 'Abstracts', count: st.totalAbstracts ?? 0, tone: 'var(--blue)' },
      { label: 'Full Papers', count: st.totalFullPapers ?? 0, tone: 'var(--blue)' },
      { label: 'Pending', count: st.pendingPapers ?? 0, tone: '#b45309' },
      { label: 'Under Review', count: st.underReviewPapers ?? 0, tone: 'var(--blue)' },
      { label: 'Approved', count: st.approvedPapers ?? 0, tone: 'var(--green)' },
      { label: 'Rejected', count: st.rejectedPapers ?? 0, tone: 'var(--red)' },
      { label: 'Reviewers', count: st.totalReviewers ?? 0, tone: 'var(--base)' },
      { label: 'Completed Reviews', count: st.completedReviews ?? 0, tone: 'var(--green)' },
      { label: 'Pending Reviews', count: st.pendingReviews ?? 0, tone: '#b45309' }
    ];
    return kpis.map(k => `
      <div class="card card--flat" style="padding:0.85rem 0.95rem;background:var(--tint);border-radius:8px;border:1px solid var(--line);">
        <strong style="font-size:1.5rem;display:block;color:${k.tone};">${k.count}</strong>
        <span class="muted small" style="font-weight:600;">${e(k.label)}</span>
      </div>
    `).join('');
  }

  function buildReportPapersRowsHtml(papers = [], emptyCols = 6, { showTrackCol = false } = {}) {
    if (!papers.length) {
      return `<tr><td colspan="${emptyCols}" class="empty">No papers match this filter.</td></tr>`;
    }
    return papers.map(p => {
      const revHtml = (p.reviewers || []).length
        ? p.reviewers.map(r => {
            const cls = r.completed ? 'pill--ok' : (r.declined ? 'pill--bad' : 'pill--warn');
            const stateTxt = r.completed ? 'Completed' : (r.declined ? 'Declined' : 'Pending');
            return `<span class="pill small ${cls}" style="margin:2px 2px 2px 0;">${e(r.name || r.username)} (${stateTxt})</span>`;
          }).join('')
        : '<span class="muted small">None assigned</span>';
      const trackBadge = p.trackNo ? `Track ${p.trackNo}: ${p.trackTitle || p.theme || ''}` : (p.trackTitle || p.theme || '—');

      return `<tr>
        <td><span class="id-chip">${e(p.id)}</span></td>
        <td>
          <strong>${e(p.title)}</strong>
          <div class="muted small">${p.hasFullPaper ? 'Full Paper Uploaded' : 'Abstract / Initial Stage'}</div>
        </td>
        ${showTrackCol ? `<td class="small"><strong>${e(trackBadge)}</strong></td>` : ''}
        <td>
          <strong>${e(p.authorName || 'Author')}</strong>
          ${p.authorEmail ? `<div class="muted small"><a href="mailto:${e(p.authorEmail)}">${e(p.authorEmail)}</a></div>` : ''}
          ${p.country ? `<div class="muted small">${e(p.country)}</div>` : ''}
        </td>
        <td><time class="muted small">${formatDate(p.createdAt)}</time></td>
        <td>${pill(p.statusLabel || p.status, p.tone || '')}</td>
        <td>${revHtml}</td>
      </tr>`;
    }).join('');
  }

  function buildReportAuthorsRowsHtml(authors = [], emptyCols = 4) {
    if (!authors.length) {
      return `<tr><td colspan="${emptyCols}" class="empty">No authors have submitted to this track yet.</td></tr>`;
    }
    return authors.map(a => `<tr>
      <td><strong>${e(a.name || 'Author')}</strong></td>
      <td>${a.email ? `<a href="mailto:${e(a.email)}">${e(a.email)}</a>` : '<span class="muted">—</span>'}</td>
      <td>
        <span class="small">${e((a.roles || []).join(', ') || 'Author')}</span>
        ${(a.affiliation || a.country) ? `<div class="muted small">${e([a.affiliation, a.country].filter(Boolean).join(' · '))}</div>` : ''}
      </td>
      <td>${(a.paperIds || []).map(pid => `<span class="id-chip" style="margin:2px;">${e(pid)}</span>`).join('')}</td>
    </tr>`).join('');
  }

  function buildReportReviewersRowsHtml(reviewersList = [], emptyCols = 5) {
    if (!reviewersList.length) {
      return `<tr><td colspan="${emptyCols}" class="empty">No reviewers assigned to this track yet.</td></tr>`;
    }
    return reviewersList.map(r => `<tr>
      <td><strong>${e(r.name || r.username)}</strong><div class="muted small"><code>@${e(r.username)}</code>${r.email ? ` · ${e(r.email)}` : ''}</div></td>
      <td><span class="small">${e([r.affiliation, r.department].filter(Boolean).join(' · ') || '—')}</span></td>
      <td style="text-align:center;"><strong>${r.assignedCount ?? 0}</strong></td>
      <td style="text-align:center;"><span class="pill small pill--ok">${r.completedReviews ?? 0}</span></td>
      <td style="text-align:center;"><span class="pill small pill--warn">${r.pendingReviews ?? 0}</span></td>
    </tr>`).join('');
  }

  function getAdminReportExportQueryString() {
    const params = new URLSearchParams();
    if (selectedAdminReportTrackIds.size > 0 && selectedAdminReportTrackIds.size < (adminTrackReportsCache || []).length) {
      params.set('trackIds', Array.from(selectedAdminReportTrackIds).join(','));
    }
    const statusVal = document.getElementById('reportStatusFilter')?.value || '';
    const revStatusVal = document.getElementById('reportReviewerStatusFilter')?.value || '';
    const fullPaperVal = document.getElementById('reportFullPaperFilter')?.value || '';
    const qVal = (document.getElementById('reportTrackSearch')?.value || '').trim();
    if (statusVal) params.set('status', statusVal);
    if (revStatusVal) params.set('reviewerStatus', revStatusVal);
    if (fullPaperVal) params.set('hasFullPaper', fullPaperVal);
    if (qVal) params.set('q', qVal);
    return params.toString();
  }

  function syncAdminConsolidatedExportLinks() {
    const qs = getAdminReportExportQueryString();
    const pdfBtn = document.getElementById('btnExportConsolidatedPdf');
    const xlsxBtn = document.getElementById('btnExportConsolidatedXlsx');
    if (pdfBtn) pdfBtn.href = `/api/staff/reports/export?format=pdf${qs ? `&${qs}` : ''}`;
    if (xlsxBtn) xlsxBtn.href = `/api/staff/reports/export?format=xlsx${qs ? `&${qs}` : ''}`;

    const sumEl = document.getElementById('reportSelectedTracksSummary');
    if (sumEl) {
      const totalTracks = (adminTrackReportsCache || []).length;
      if (!selectedAdminReportTrackIds.size || selectedAdminReportTrackIds.size === totalTracks) {
        sumEl.textContent = `All Tracks (${totalTracks})`;
      } else {
        sumEl.textContent = `${selectedAdminReportTrackIds.size} of ${totalTracks} Tracks Selected`;
      }
    }
  }

  function renderReportTrackFilterCheckboxes() {
    const wrap = document.getElementById('reportTrackCheckboxes');
    if (!wrap) return;
    wrap.innerHTML = (adminTrackReportsCache || []).map(r => {
      const isChecked = selectedAdminReportTrackIds.has(r.trackId);
      return `<label class="pill small" style="cursor:pointer;display:inline-flex;align-items:center;gap:0.35rem;background:var(--paper);border:1px solid var(--line);padding:0.25rem 0.55rem;border-radius:999px;">
        <input type="checkbox" class="chk-filter-track" value="${e(r.trackId)}"${isChecked ? ' checked' : ''} style="width:auto;margin:0;">
        <span>${r.trackNo ? `T${e(r.trackNo)}: ` : ''}${e(r.trackTitle)}</span>
      </label>`;
    }).join('');
    wrap.querySelectorAll('.chk-filter-track').forEach(cb => {
      cb.addEventListener('change', () => {
        if (cb.checked) selectedAdminReportTrackIds.add(cb.value);
        else selectedAdminReportTrackIds.delete(cb.value);
        syncAdminConsolidatedExportLinks();
        renderAdminTrackReportRows();
      });
    });
  }

  async function openConsolidatedReportPreviewModal() {
    if (!consolidatedReportModal) return;
    const qs = getAdminReportExportQueryString();
    const pdfHref = `/api/staff/reports/export?format=pdf${qs ? `&${qs}` : ''}`;
    const xlsxHref = `/api/staff/reports/export?format=xlsx${qs ? `&${qs}` : ''}`;
    document.getElementById('btnCrDownloadPdf').href = pdfHref;
    document.getElementById('btnCrDownloadXlsx').href = xlsxHref;
    document.getElementById('crModalBody').innerHTML = '<p class="muted small">Building consolidated summary...</p>';
    consolidatedReportModal.showModal();
    try {
      const rep = await api(`/api/staff/reports/summary${qs ? `?${qs}` : ''}`);
      document.getElementById('crModalScopeBadge').textContent = `${rep.stats?.totalTracks ?? 0} Tracks · ${rep.stats?.totalPapers ?? 0} Papers`;
      document.getElementById('crModalTitle').textContent = rep.title || 'Consolidated Conference Report';
      document.getElementById('crModalMeta').textContent = `Filtered View · ${rep.stats?.totalAuthors ?? 0} Unique Authors · ${rep.stats?.totalFullPapers ?? 0} Full Papers`;
      document.getElementById('crModalGeneratedAt').textContent = `Generated ${formatDate(rep.generatedAt, true)}`;

      const trackRowsHtml = (rep.tracks || []).length
        ? rep.tracks.map(t => `<tr>
            <td><strong>${t.trackNo ? `Track ${e(t.trackNo)}: ` : ''}${e(t.trackTitle)}</strong><div class="muted small">${e(t.chairName || 'Unassigned')}</div></td>
            <td style="text-align:center;"><strong>${t.stats?.totalPapers ?? 0}</strong></td>
            <td style="text-align:center;">${t.stats?.totalFullPapers ?? 0}</td>
            <td style="text-align:center;">${t.stats?.totalAuthors ?? 0}</td>
            <td style="text-align:center;">${t.stats?.underReviewPapers ?? 0}</td>
            <td style="text-align:center;">${t.stats?.approvedPapers ?? 0}</td>
            <td style="text-align:center;">${t.stats?.completedReviews ?? 0} / ${t.stats?.pendingReviews ?? 0}</td>
          </tr>`).join('')
        : '<tr><td colspan="7" class="empty">No tracks in consolidated summary.</td></tr>';

      document.getElementById('crModalBody').innerHTML = `
        <div class="stats" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(135px,1fr));gap:0.65rem;margin-bottom:1.25rem;">
          ${buildReportKpiCardsHtml(rep.stats)}
        </div>
        <h3 style="margin:0 0 0.5rem;">Track-by-Track Breakdown (${(rep.tracks || []).length})</h3>
        <div class="table-wrap" style="margin-bottom:1.25rem;">
          <table class="table">
            <thead>
              <tr>
                <th style="min-width:200px;">Track &amp; Chair</th>
                <th style="text-align:center;">Papers</th>
                <th style="text-align:center;">Full Papers</th>
                <th style="text-align:center;">Authors</th>
                <th style="text-align:center;">Under Review</th>
                <th style="text-align:center;">Approved</th>
                <th style="text-align:center;">Reviews Done / Pending</th>
              </tr>
            </thead>
            <tbody>${trackRowsHtml}</tbody>
          </table>
        </div>
        <h3 style="margin:0 0 0.5rem;">Filtered Submissions (${(rep.papers || []).length})</h3>
        <div class="table-wrap" style="margin-bottom:1.25rem;">
          <table class="table">
            <thead>
              <tr>
                <th style="width:100px;">Paper ID</th>
                <th style="min-width:170px;">Paper Title</th>
                <th style="width:140px;">Track</th>
                <th style="min-width:150px;">Author &amp; Email</th>
                <th style="width:95px;">Submitted</th>
                <th style="width:115px;">Status</th>
                <th style="min-width:155px;">Reviewers</th>
              </tr>
            </thead>
            <tbody>${buildReportPapersRowsHtml(rep.papers, 7, { showTrackCol: true })}</tbody>
          </table>
        </div>
      `;
    } catch (err) {
      document.getElementById('crModalBody').innerHTML = `<div class="notice notice--bad">${e(err.message)}</div>`;
    }
  }

  function setupTrackReportsAdminListeners() {
    document.getElementById('btnRefreshTrackReports')?.addEventListener('click', loadAdminTrackReports);
    const onReportFilter = debounce(() => {
      syncAdminConsolidatedExportLinks();
      renderAdminTrackReportRows();
    }, 150);
    document.getElementById('reportTrackSearch')?.addEventListener('input', onReportFilter);
    document.getElementById('reportShareFilter')?.addEventListener('change', onReportFilter);
    document.getElementById('reportStatusFilter')?.addEventListener('change', syncAdminConsolidatedExportLinks);
    document.getElementById('reportReviewerStatusFilter')?.addEventListener('change', syncAdminConsolidatedExportLinks);
    document.getElementById('reportFullPaperFilter')?.addEventListener('change', syncAdminConsolidatedExportLinks);
    document.getElementById('btnPreviewConsolidatedReport')?.addEventListener('click', openConsolidatedReportPreviewModal);

    document.getElementById('btnSelectAllReportTracks')?.addEventListener('click', () => {
      selectedAdminReportTrackIds = new Set((adminTrackReportsCache || []).map(r => r.trackId));
      renderReportTrackFilterCheckboxes();
      syncAdminConsolidatedExportLinks();
      renderAdminTrackReportRows();
    });
    document.getElementById('btnClearReportTracks')?.addEventListener('click', () => {
      selectedAdminReportTrackIds.clear();
      renderReportTrackFilterCheckboxes();
      syncAdminConsolidatedExportLinks();
      renderAdminTrackReportRows();
    });
    document.getElementById('chkAllReportRows')?.addEventListener('change', ev => {
      const checked = ev.target.checked;
      if (checked) {
        selectedAdminReportTrackIds = new Set((adminTrackReportsCache || []).map(r => r.trackId));
      } else {
        selectedAdminReportTrackIds.clear();
      }
      renderReportTrackFilterCheckboxes();
      syncAdminConsolidatedExportLinks();
      renderAdminTrackReportRows();
    });

    document.getElementById('btnBulkShareReports')?.addEventListener('click', () => {
      if (!shareTrackReportModal) return;
      const targetIds = selectedAdminReportTrackIds.size
        ? Array.from(selectedAdminReportTrackIds)
        : (adminTrackReportsCache || []).map(r => r.trackId);
      document.getElementById('shareReportTrackId').value = '__BULK__';
      document.getElementById('shareReportBadge').textContent = 'Bulk Share Reports';
      document.getElementById('shareReportHeading').textContent = `Share ${targetIds.length} Track Report(s)`;
      document.getElementById('shareReportTargetLine').textContent = `Target: ${targetIds.length} selected conference track(s) and their assigned Track Chair(s).`;
      const prevInfo = document.getElementById('shareReportPrevInfo');
      if (prevInfo) prevInfo.hidden = true;
      const nBox = document.getElementById('shareReportNotice');
      if (nBox) nBox.hidden = true;
      document.getElementById('shareReportNote').value = '';
      document.getElementById('btnConfirmShareTrackReport').textContent = `Share ${targetIds.length} Report(s)`;
      shareTrackReportModal.showModal();
    });

    document.getElementById('btnModalShareTrackReport')?.addEventListener('click', () => {
      if (activeTrackReportModalId) openShareTrackReportModal(activeTrackReportModalId);
    });

    document.getElementById('shareTrackReportForm')?.addEventListener('submit', async event => {
      event.preventDefault();
      const trackId = (document.getElementById('shareReportTrackId')?.value || '').trim();
      const note = (document.getElementById('shareReportNote')?.value || '').trim();
      const nBox = document.getElementById('shareReportNotice');
      const submitBtn = document.getElementById('btnConfirmShareTrackReport');
      if (!trackId) return;
      if (nBox) nBox.hidden = true;
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Sharing...';
      }
      try {
        if (trackId === '__BULK__') {
          const trackIds = selectedAdminReportTrackIds.size
            ? Array.from(selectedAdminReportTrackIds)
            : (adminTrackReportsCache || []).map(r => r.trackId);
          const res = await api('/api/staff/track-reports/share-bulk', {
            method: 'POST',
            body: { trackIds, note }
          });
          shareTrackReportModal?.close();
          showToast(res.message || 'Bulk track reports shared.', 'ok');
          await loadAdminTrackReports();
        } else {
          const res = await api(`/api/staff/track-reports/${encodeURIComponent(trackId)}/share`, {
            method: 'POST',
            body: { note }
          });
          shareTrackReportModal?.close();
          showToast(res.message || 'Track report shared with Track Chair.', 'ok');
          await loadAdminTrackReports();
          if (trackReportModal?.open && activeTrackReportModalId === trackId) {
            await openTrackReportModal(trackId);
          }
        }
      } catch (err) {
        if (nBox) {
          nBox.textContent = err.message || 'Failed to share track report.';
          nBox.hidden = false;
        } else {
          showToast(err.message || 'Failed to share track report.', 'bad');
        }
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Share Report';
        }
      }
    });
  }

  async function loadAdminTrackReports() {
    const tbody = document.getElementById('trackReportsRows');
    if (!tbody) return;
    tbody.innerHTML = '<tr><td colspan="7" class="empty">Loading live track reports...</td></tr>';
    try {
      adminTrackReportsCache = await api('/api/staff/track-reports');
      const totals = adminTrackReportsCache.reduce((acc, r) => {
        const st = r.stats || {};
        acc.tracks += 1;
        acc.authors += Number(st.totalAuthors || 0);
        acc.papers += Number(st.totalPapers || 0);
        acc.fullPapers += Number(st.totalFullPapers || 0);
        acc.completedReviews += Number(st.completedReviews || 0);
        acc.pendingReviews += Number(st.pendingReviews || 0);
        if (r.isShared) acc.shared += 1;
        return acc;
      }, { tracks: 0, authors: 0, papers: 0, fullPapers: 0, completedReviews: 0, pendingReviews: 0, shared: 0 });

      const statsEl = document.getElementById('adminReportSummaryStats');
      if (statsEl) {
        statsEl.innerHTML = [
          { label: 'Total Tracks', val: totals.tracks },
          { label: 'Shared Reports', val: `${totals.shared} / ${totals.tracks}` },
          { label: 'Total Papers', val: totals.papers },
          { label: 'Full Papers', val: totals.fullPapers },
          { label: 'Author Records (Per-Track)', val: totals.authors },
          { label: 'Reviews Done / Pending', val: `${totals.completedReviews} / ${totals.pendingReviews}` }
        ].map(k => `
          <div class="card card--flat" style="padding:0.9rem;background:var(--tint);border-radius:8px;">
            <strong style="font-size:1.45rem;display:block;color:var(--warm);">${e(String(k.val))}</strong>
            <span class="muted small" style="font-weight:600;">${e(k.label)}</span>
          </div>
        `).join('');
      }

      renderReportTrackFilterCheckboxes();
      syncAdminConsolidatedExportLinks();
      renderAdminTrackReportRows();
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="7" class="notice notice--bad">${e(err.message)}</td></tr>`;
    }
  }

  function renderAdminTrackReportRows() {
    const tbody = document.getElementById('trackReportsRows');
    if (!tbody) return;
    const search = (document.getElementById('reportTrackSearch')?.value || '').trim().toLowerCase();
    const shareFilter = document.getElementById('reportShareFilter')?.value || '';

    const filtered = (adminTrackReportsCache || []).filter(r => {
      if (shareFilter === 'shared' && !r.isShared) return false;
      if (shareFilter === 'unshared' && r.isShared) return false;
      if (!search) return true;
      const hay = [
        r.trackId,
        r.trackNo,
        r.trackTitle,
        r.chairName,
        r.chairUsername,
        ...(r.chairUsernames || []),
        ...(r.papers || []).map(p => `${p.id} ${p.title} ${p.authorName} ${p.authorEmail}`),
        ...(r.authors || []).map(a => `${a.name} ${a.email}`)
      ].join(' ').toLowerCase();
      return hay.includes(search);
    });

    if (!filtered.length) {
      tbody.innerHTML = '<tr><td colspan="7" class="empty">No conference tracks match the current filter.</td></tr>';
      return;
    }

    tbody.innerHTML = filtered.map(r => {
      const st = r.stats || {};
      const share = r.share;
      const shareHtml = share
        ? `<span class="pill small pill--ok">${share.shareCount > 1 ? `Updated (${share.shareCount}x)` : 'Shared'}</span>
           <div class="muted small" style="margin-top:0.2rem;">${formatDate(share.updatedAt || share.sharedAt, true)}</div>`
        : '<span class="pill small pill--warn">Not Shared</span>';
      const pdfUrl = `/api/staff/track-reports/${encodeURIComponent(r.trackId)}/pdf`;
      const xlsxUrl = `/api/staff/track-reports/${encodeURIComponent(r.trackId)}/xlsx`;
      const isChecked = selectedAdminReportTrackIds.has(r.trackId);
      const chairsLabel = (r.chairUsernames || []).length ? r.chairUsernames.map(u => `@${u}`).join(', ') : (r.chairUsername ? `@${r.chairUsername}` : '');

      return `<tr>
        <td style="text-align:center;"><input type="checkbox" class="chk-report-row" value="${e(r.trackId)}"${isChecked ? ' checked' : ''} aria-label="Select track"></td>
        <td>
          <strong>${r.trackNo ? `Track ${e(r.trackNo)}: ` : ''}${e(r.trackTitle)}</strong>
          <div class="muted small">Chair: <strong>${e(r.chairName || 'Unassigned')}</strong>${chairsLabel ? ` (<code>${e(chairsLabel)}</code>)` : ''}</div>
        </td>
        <td>
          <div class="small"><strong>${st.totalAuthors ?? 0}</strong> Authors · <strong>${st.totalPapers ?? 0}</strong> Papers</div>
          <div class="muted small">Abstracts: ${st.totalAbstracts ?? 0} · Full Papers: ${st.totalFullPapers ?? 0}</div>
        </td>
        <td>
          <div class="small">
            <span class="pill small pill--warn" style="margin:1px;">Pending: ${st.pendingPapers ?? 0}</span>
            <span class="pill small pill--info" style="margin:1px;">Review: ${st.underReviewPapers ?? 0}</span>
            <span class="pill small pill--ok" style="margin:1px;">Approved: ${st.approvedPapers ?? 0}</span>
            <span class="pill small pill--bad" style="margin:1px;">Rejected: ${st.rejectedPapers ?? 0}</span>
          </div>
        </td>
        <td>
          <div class="small"><strong>${st.totalReviewers ?? 0}</strong> Track Reviewers</div>
          <div class="muted small">Done: <strong>${st.completedReviews ?? 0}</strong> · Pending: <strong>${st.pendingReviews ?? 0}</strong></div>
        </td>
        <td>${shareHtml}</td>
        <td style="text-align:right;white-space:nowrap;">
          <div style="display:inline-flex;flex-wrap:wrap;gap:0.35rem;justify-content:flex-end;">
            <button type="button" class="btn btn--primary btn--sm btn-view-track-report" data-track-id="${e(r.trackId)}">View Report</button>
            <button type="button" class="btn btn--ghost btn--sm btn-share-track-report" data-track-id="${e(r.trackId)}">${share ? 'Update &amp; Re-share' : 'Share'}</button>
            <a href="${pdfUrl}" class="btn btn--warm btn--sm" target="_blank">PDF</a>
            <a href="${xlsxUrl}" class="btn btn--ghost btn--sm" target="_blank">Excel</a>
          </div>
        </td>
      </tr>`;
    }).join('');

    tbody.querySelectorAll('.chk-report-row').forEach(cb => {
      cb.addEventListener('change', () => {
        if (cb.checked) selectedAdminReportTrackIds.add(cb.value);
        else selectedAdminReportTrackIds.delete(cb.value);
        renderReportTrackFilterCheckboxes();
        syncAdminConsolidatedExportLinks();
      });
    });

    tbody.querySelectorAll('.btn-view-track-report').forEach(b => {
      b.addEventListener('click', () => openTrackReportModal(b.dataset.trackId));
    });
    tbody.querySelectorAll('.btn-share-track-report').forEach(b => {
      b.addEventListener('click', () => openShareTrackReportModal(b.dataset.trackId));
    });
  }

  async function openTrackReportModal(trackId) {
    if (!trackReportModal || !trackId) return;
    activeTrackReportModalId = trackId;
    document.getElementById('trModalBody').innerHTML = '<p class="muted small">Loading live report data...</p>';
    trackReportModal.showModal();
    try {
      const r = await api(`/api/staff/track-reports/${encodeURIComponent(trackId)}`);
      document.getElementById('trModalTrackNoBadge').textContent = r.trackNo ? `Track ${r.trackNo}` : (r.trackId || 'Track Report');
      document.getElementById('trModalTitle').textContent = r.trackTitle || 'Track Report';
      document.getElementById('trModalChairLine').textContent = `Assigned Track Chair: ${r.chairName || 'Unassigned'}${r.chairUsername ? ` (@${r.chairUsername})` : ''}`;
      document.getElementById('trModalGeneratedAt').textContent = `Live snapshot · Generated ${formatDate(r.generatedAt, true)}`;

      const pdfBtn = document.getElementById('btnModalDownloadTrackReportPdf');
      if (pdfBtn) pdfBtn.href = `/api/staff/track-reports/${encodeURIComponent(r.trackId)}/pdf`;
      const xlsxBtn = document.getElementById('btnModalDownloadTrackReportXlsx');
      if (xlsxBtn) xlsxBtn.href = `/api/staff/track-reports/${encodeURIComponent(r.trackId)}/xlsx`;

      const shareBtn = document.getElementById('btnModalShareTrackReport');
      if (shareBtn) shareBtn.textContent = r.share ? 'Update & Re-share with Track Chair' : 'Share with Track Chair';

      const shareNotice = document.getElementById('trModalShareNotice');
      if (shareNotice) {
        if (r.share) {
          shareNotice.hidden = false;
          shareNotice.innerHTML = `<strong>Shared with Track Chair</strong> on ${formatDate(r.share.updatedAt || r.share.sharedAt, true)} (${r.share.shareCount || 1}x) by ${e(r.share.sharedByName || r.share.sharedBy)}${r.share.note ? `<br><strong>Note:</strong> ${e(r.share.note)}` : ''}`;
        } else {
          shareNotice.hidden = true;
          shareNotice.textContent = '';
        }
      }

      document.getElementById('trModalBody').innerHTML = `
        <div class="stats" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(135px,1fr));gap:0.65rem;margin-bottom:1.25rem;">
          ${buildReportKpiCardsHtml(r.stats)}
        </div>

        <h3 style="margin:0 0 0.5rem;">Submitted Papers &amp; Review Progress (${(r.papers || []).length})</h3>
        <div class="table-wrap" style="margin-bottom:1.25rem;">
          <table class="table">
            <thead>
              <tr>
                <th style="width:100px;">Paper ID</th>
                <th style="min-width:180px;">Paper Title</th>
                <th style="min-width:160px;">Author &amp; Email</th>
                <th style="width:95px;">Submitted</th>
                <th style="width:120px;">Status</th>
                <th style="min-width:165px;">Reviewers</th>
              </tr>
            </thead>
            <tbody>${buildReportPapersRowsHtml(r.papers, 6)}</tbody>
          </table>
        </div>

        <h3 style="margin:0 0 0.5rem;">Authors Directory (${(r.authors || []).length})</h3>
        <div class="table-wrap" style="margin-bottom:1.25rem;">
          <table class="table">
            <thead>
              <tr>
                <th style="min-width:140px;">Author Name</th>
                <th style="min-width:165px;">Email</th>
                <th style="min-width:155px;">Role &amp; Affiliation</th>
                <th style="min-width:135px;">Paper ID(s)</th>
              </tr>
            </thead>
            <tbody>${buildReportAuthorsRowsHtml(r.authors, 4)}</tbody>
          </table>
        </div>

        <h3 style="margin:0 0 0.5rem;">Track Reviewers (${(r.reviewers || []).length})</h3>
        <div class="table-wrap" style="margin-bottom:0;">
          <table class="table">
            <thead>
              <tr>
                <th style="min-width:150px;">Reviewer</th>
                <th style="min-width:150px;">Affiliation</th>
                <th style="width:85px;text-align:center;">Assigned</th>
                <th style="width:95px;text-align:center;">Completed</th>
                <th style="width:85px;text-align:center;">Pending</th>
              </tr>
            </thead>
            <tbody>${buildReportReviewersRowsHtml(r.reviewers, 5)}</tbody>
          </table>
        </div>
      `;
    } catch (err) {
      document.getElementById('trModalBody').innerHTML = `<div class="notice notice--bad">${e(err.message)}</div>`;
    }
  }

  function openShareTrackReportModal(trackId) {
    if (!shareTrackReportModal || !trackId) return;
    const report = adminTrackReportsCache.find(r => r.trackId === trackId);
    const isUpdate = Boolean(report?.share);

    document.getElementById('shareReportTrackId').value = trackId;
    document.getElementById('shareReportBadge').textContent = isUpdate ? 'Update & Re-share' : 'Share Report';
    document.getElementById('shareReportHeading').textContent = isUpdate
      ? 'Update & Re-share Track Report'
      : 'Share Track Report with Track Chair';
    document.getElementById('shareReportTargetLine').textContent = report
      ? `${report.trackNo ? `Track ${report.trackNo}: ` : ''}${report.trackTitle} → Chair: ${report.chairName || 'Unassigned'}`
      : trackId;

    const prevInfo = document.getElementById('shareReportPrevInfo');
    if (prevInfo) {
      if (isUpdate) {
        prevInfo.hidden = false;
        prevInfo.textContent = `Previously shared on ${formatDate(report.share.updatedAt || report.share.sharedAt, true)} (${report.share.shareCount || 1}x). Re-sharing will notify the Track Chair with fresh live statistics.`;
      } else {
        prevInfo.hidden = true;
        prevInfo.textContent = '';
      }
    }

    const nBox = document.getElementById('shareReportNotice');
    if (nBox) {
      if (report && (!report.chairs || !report.chairs.length)) {
        nBox.className = 'notice notice--warn small';
        nBox.textContent = 'Note: No active Track Chair user account is linked to this track yet. Appoint a Track Chair account in Track Management or User Management so they receive dashboard notifications.';
        nBox.hidden = false;
      } else {
        nBox.className = 'notice notice--bad small';
        nBox.hidden = true;
      }
    }

    const noteEl = document.getElementById('shareReportNote');
    if (noteEl) noteEl.value = report?.share?.note || '';

    const submitBtn = document.getElementById('btnConfirmShareTrackReport');
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = isUpdate ? 'Update & Re-share Report' : 'Share with Track Chair';
    }

    shareTrackReportModal.showModal();
  }

  // Admin Organizing Committee Management
  async function loadAdminCommittee() {
    const tbody = document.getElementById('committeeRows');
    if (!tbody) return;
    try {
      adminCommitteeCache = await api('/api/staff/committee');
      renderAdminCommitteeRows();
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="7" class="notice notice--bad">${e(err.message)}</td></tr>`;
    }
  }

  function renderAdminCommitteeRows() {
    const tbody = document.getElementById('committeeRows');
    if (!tbody) return;
    const search = (document.getElementById('committeeSearch')?.value || '').trim().toLowerCase();
    const typeFilter = document.getElementById('committeeTypeFilter')?.value || '';

    const filtered = adminCommitteeCache.filter(m => {
      if (typeFilter === 'featured' && !m.featured) return false;
      if (typeFilter === 'grid' && m.featured) return false;
      if (typeFilter === 'active' && m.active === false) return false;
      if (typeFilter === 'hidden' && m.active !== false) return false;
      if (!search) return true;
      return [m.name, m.badge, m.role, m.department, m.trackTitle, m.email].join(' ').toLowerCase().includes(search);
    });

    if (!filtered.length) {
      tbody.innerHTML = '<tr><td colspan="7" class="empty">No organizing committee members match the criteria.</td></tr>';
      return;
    }

    tbody.innerHTML = filtered.map(m => `
      <tr>
        <td><strong>${m.featured ? '★ ' : ''}${e(String(m.order ?? 0))}</strong></td>
        <td>
          <div style="width:42px;height:42px;border-radius:50%;overflow:hidden;background:#e2e8f0;border:1px solid var(--line);display:flex;align-items:center;justify-content:center;">
            ${m.photo ? `<img src="${e(m.photo)}" alt="" style="width:100%;height:100%;object-fit:cover;">` : `<span style="font-size:0.7rem;font-weight:700;color:var(--muted);">${e((m.name || 'OC').slice(0, 2).toUpperCase())}</span>`}
          </div>
        </td>
        <td>
          <strong>${e(m.name)}</strong>
          ${m.featured ? ' <span class="pill pill--info small">Featured</span>' : ''}
          ${m.role ? `<div class="muted small">${e(m.role)}</div>` : ''}
          ${m.department ? `<div class="muted small">${e(m.department)}</div>` : ''}
        </td>
        <td><span class="pill ${m.badgeStyle === 'chair' ? 'pill--ok' : ''} small">${e(m.badge || 'Member')}</span></td>
        <td class="small">${m.trackTitle ? e(m.trackTitle) : '<span class="muted">—</span>'}</td>
        <td>${m.active !== false ? '<span class="pill pill--ok">Visible</span>' : '<span class="pill pill--warn">Hidden</span>'}</td>
        <td style="text-align:right;white-space:nowrap;">
          <div style="display:inline-flex;gap:0.35rem;justify-content:flex-end;">
            <button type="button" class="btn btn--ghost btn--sm btn-edit-committee" data-id="${e(m.id)}">Edit</button>
            <button type="button" class="btn btn--ghost btn--sm btn-toggle-committee" data-id="${e(m.id)}" data-active="${m.active !== false}">
              ${m.active !== false ? 'Hide' : 'Show'}
            </button>
            <button type="button" class="btn btn--ghost btn--sm btn-delete-committee" data-id="${e(m.id)}" style="color:var(--red);">Delete</button>
          </div>
        </td>
      </tr>`).join('');

    tbody.querySelectorAll('.btn-edit-committee').forEach(b => {
      b.addEventListener('click', () => {
        const m = adminCommitteeCache.find(item => item.id === b.dataset.id);
        if (!m || !committeeModal) return;
        const formEl = document.getElementById('committeeForm');
        clearFieldErrors(formEl);
        document.getElementById('committeeNotice').hidden = true;
        document.getElementById('editCommitteeId').value = m.id;
        document.getElementById('committeeModalHeading').textContent = `Edit Member: ${m.name}`;
        document.getElementById('cmOrder').value = String(m.order ?? 0);
        document.getElementById('cmName').value = m.name || '';
        document.getElementById('cmBadge').value = m.badge || 'Member';
        document.getElementById('cmBadgeStyle').value = m.badgeStyle === 'chair' ? 'chair' : 'default';
        document.getElementById('cmRole').value = m.role || '';
        document.getElementById('cmDepartment').value = m.department || '';
        document.getElementById('cmTrackTitle').value = m.trackTitle || '';
        document.getElementById('cmEmail').value = m.email || '';
        document.getElementById('cmCredentials').value = m.credentials || '';
        document.getElementById('cmQuote').value = m.quote || '';
        document.getElementById('cmFeatured').checked = Boolean(m.featured);
        document.getElementById('cmActive').checked = m.active !== false;

        const fileInput = document.getElementById('cmImgFileInput');
        const urlInput = document.getElementById('currentCmImgUrl');
        const preview = document.getElementById('cmImgPreview');
        const placeholder = document.getElementById('cmImgPlaceholder');
        const removeBtn = document.getElementById('btnRemoveCmImg');
        if (fileInput) fileInput.value = '';
        if (urlInput) urlInput.value = m.photo || '';
        if (m.photo) {
          if (preview) { preview.src = m.photo; preview.style.display = 'block'; }
          if (placeholder) placeholder.style.display = 'none';
          if (removeBtn) removeBtn.style.display = 'inline-block';
        } else {
          if (preview) { preview.src = ''; preview.style.display = 'none'; }
          if (placeholder) placeholder.style.display = 'block';
          if (removeBtn) removeBtn.style.display = 'none';
        }

        committeeModal.showModal();
      });
    });

    tbody.querySelectorAll('.btn-toggle-committee').forEach(b => {
      b.addEventListener('click', async () => {
        const id = b.dataset.id;
        const currentActive = b.dataset.active === 'true';
        try {
          await api(`/api/staff/committee/${encodeURIComponent(id)}`, { method: 'PUT', body: { active: !currentActive } });
          showToast(`Committee member ${currentActive ? 'hidden' : 'shown'} on website.`, 'ok');
          loadAdminCommittee();
        } catch (err) { showToast(err.message, 'bad'); }
      });
    });

    tbody.querySelectorAll('.btn-delete-committee').forEach(b => {
      b.addEventListener('click', () => {
        const m = adminCommitteeCache.find(item => item.id === b.dataset.id);
        if (!m || !deleteCommitteeModal) return;
        const summaryEl = document.getElementById('deleteCommitteeSummary');
        const noticeEl = document.getElementById('deleteCommitteeNotice');
        const confirmBtn = document.getElementById('btnConfirmDeleteCommittee');
        if (noticeEl) { noticeEl.hidden = true; noticeEl.textContent = ''; }
        if (summaryEl) {
          summaryEl.innerHTML = `<strong>${e(m.name)}</strong><div class="small muted" style="margin-top:0.2rem;">${e(m.badge || 'Member')}${m.role ? ` &middot; ${e(m.role)}` : ''}</div>`;
        }
        if (confirmBtn) {
          confirmBtn.dataset.id = m.id;
          confirmBtn.disabled = false;
          confirmBtn.textContent = 'Delete Member';
        }
        deleteCommitteeModal.showModal();
      });
    });
  }

  document.getElementById('btnConfirmDeleteCommittee')?.addEventListener('click', async event => {
    const confirmBtn = event.currentTarget;
    const id = confirmBtn.dataset.id;
    if (!id) return;
    const noticeEl = document.getElementById('deleteCommitteeNotice');
    if (noticeEl) noticeEl.hidden = true;
    confirmBtn.disabled = true;
    confirmBtn.textContent = 'Deleting...';
    try {
      await api(`/api/staff/committee/${encodeURIComponent(id)}`, { method: 'DELETE' });
      deleteCommitteeModal?.close();
      showToast('Organizing committee member removed.', 'ok');
      loadAdminCommittee();
    } catch (err) {
      if (noticeEl) {
        noticeEl.textContent = err.message;
        noticeEl.hidden = false;
      } else {
        showToast(err.message, 'bad');
      }
      confirmBtn.disabled = false;
      confirmBtn.textContent = 'Delete Member';
    }
  });

  // Admin Activity Logs
  function renderActivityLogsRows() {
    const tbody = document.getElementById('activityLogRows');
    if (!tbody) return;
    if (!adminLogsCache.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="empty">No audit activity logged yet.</td></tr>';
      renderPaginationBar('adminLogsPager', { page: 1, totalPages: 1, total: 0, pageSize: 25 }, () => {});
      return;
    }
    const pager = paginateClient(adminLogsCache, adminLogsPage, 25);
    adminLogsPage = pager.page;
    tbody.innerHTML = pager.slice.map(l => {
      const rawDate = l.timestamp || l.createdAt || l.date || l.time;
      return `
      <tr>
        <td style="white-space:nowrap;"><time class="small muted">${formatDate(rawDate, true)}</time></td>
        <td style="max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${e(l.actor?.name || l.actor?.username || 'System')}"><strong>${e(l.actor?.name || l.actor?.username || 'System')}</strong></td>
        <td><span class="pill pill--info small">${e(l.actor?.role || 'system')}</span></td>
        <td style="white-space:nowrap;"><code>${e(l.action)}</code></td>
        <td style="white-space:nowrap;"><span class="id-chip small">${e(l.targetId || '—')}</span></td>
        <td class="small" style="word-break:break-word;">${e(l.details || '')}</td>
      </tr>`;
    }).join('');
    renderPaginationBar('adminLogsPager', pager, nextP => {
      adminLogsPage = nextP;
      renderActivityLogsRows();
    });
  }

  async function loadActivityLogs() {
    const tbody = document.getElementById('activityLogRows');
    if (tbody) tbody.innerHTML = '<tr><td colspan="6" class="empty">Loading audit logs...</td></tr>';
    try {
      adminLogsCache = await api('/api/staff/activity-logs?limit=200');
      adminLogsPage = 1;
      renderActivityLogsRows();
    } catch (err) {
      if (tbody) tbody.innerHTML = `<tr><td colspan="6" class="notice notice--bad">${e(err.message)}</td></tr>`;
    }
  }

  const QUERY_STATUS_META = {
    open: { label: 'Open', tone: 'warn' },
    in_progress: { label: 'In Progress', tone: 'info' },
    resolved: { label: 'Resolved', tone: 'ok' },
    closed: { label: 'Closed', tone: '' }
  };

  const QUERY_PRIORITY_META = {
    normal: { label: 'Normal', tone: '' },
    high: { label: 'High', tone: 'warn' },
    urgent: { label: 'Urgent', tone: 'bad' }
  };

  async function refreshOpenQueriesBadge() {
    const badge = document.getElementById('openQueriesBadge');
    if (!badge) return;
    try {
      const queries = await api('/api/contact/queries');
      adminQueriesCache = queries;
      const openCount = queries.filter(q => (q.status || 'open') === 'open' || q.status === 'in_progress').length;
      if (openCount > 0) {
        badge.textContent = String(openCount);
        badge.hidden = false;
      } else {
        badge.hidden = true;
      }
    } catch { /* ignore */ }
  }

  async function loadContactQueries() {
    const tbody = document.getElementById('contactQueryRows');
    if (!tbody) return;
    try {
      adminQueriesCache = await api('/api/contact/queries');
      const openCount = adminQueriesCache.filter(q => (q.status || 'open') === 'open' || q.status === 'in_progress').length;
      const badge = document.getElementById('openQueriesBadge');
      if (badge) {
        if (openCount > 0) { badge.textContent = String(openCount); badge.hidden = false; }
        else badge.hidden = true;
      }

      const catFilter = document.getElementById('queryCategoryFilter');
      if (catFilter) {
        const prev = catFilter.value;
        const cats = [...new Set(adminQueriesCache.map(q => q.category).filter(Boolean))];
        catFilter.innerHTML = '<option value="">All Categories</option>' + cats.map(c => `<option value="${e(c)}">${e(c)}</option>`).join('');
        if (cats.includes(prev)) catFilter.value = prev;
      }

      renderContactQueryRows();
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="8" class="notice notice--bad">${e(err.message)}</td></tr>`;
    }
  }

  function renderContactQueryRows() {
    const tbody = document.getElementById('contactQueryRows');
    if (!tbody) return;

    const statsEl = document.getElementById('queryStats');
    if (statsEl) {
      const openN = adminQueriesCache.filter(q => (q.status || 'open') === 'open').length;
      const inProgN = adminQueriesCache.filter(q => q.status === 'in_progress').length;
      const resolvedN = adminQueriesCache.filter(q => q.status === 'resolved' || q.status === 'closed').length;
      statsEl.innerHTML = [
        { label: 'Open Issues', val: openN, color: 'var(--warm)' },
        { label: 'In Progress', val: inProgN, color: 'var(--blue)' },
        { label: 'Resolved / Closed', val: resolvedN, color: 'var(--ok)' },
        { label: 'Total Queries', val: adminQueriesCache.length, color: 'var(--base)' }
      ].map(s => `
        <div class="card card--flat" style="padding:0.75rem 1rem;background:var(--tint);border-radius:8px;">
          <strong style="font-size:1.35rem;display:block;color:${s.color};">${s.val}</strong>
          <span class="muted small">${e(s.label)}</span>
        </div>`).join('');
    }

    const search = (document.getElementById('querySearch')?.value || '').trim().toLowerCase();
    const statusVal = document.getElementById('queryStatusFilter')?.value || '';
    const catVal = document.getElementById('queryCategoryFilter')?.value || '';

    const filtered = adminQueriesCache.filter(q => {
      const st = q.status || 'open';
      if (statusVal && st !== statusVal) return false;
      if (catVal && q.category !== catVal) return false;
      if (!search) return true;
      return [q.id, q.name, q.email, q.submissionId, q.category, q.message, q.adminNotes].join(' ').toLowerCase().includes(search);
    });

    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="8" class="empty">${adminQueriesCache.length ? 'No queries match the selected filters.' : 'No contact inquiries submitted yet.'}</td></tr>`;
      renderPaginationBar('adminQueriesPager', { page: 1, totalPages: 1, total: 0, pageSize: 25 }, () => {});
      return;
    }

    const pager = paginateClient(filtered, adminQueriesPage, 25);
    adminQueriesPage = pager.page;

    tbody.innerHTML = pager.slice.map(q => {
      const st = QUERY_STATUS_META[q.status || 'open'] || QUERY_STATUS_META.open;
      const pr = QUERY_PRIORITY_META[q.priority || 'normal'] || QUERY_PRIORITY_META.normal;
      const replyCount = (q.replies || []).length;
      const preview = String(q.message || '').length > 120 ? `${String(q.message).slice(0, 120)}...` : String(q.message || '');
      const isResolved = q.status === 'resolved' || q.status === 'closed';
      return `
        <tr>
          <td style="white-space:nowrap;"><time class="small muted">${formatDate(q.createdAt, true)}</time></td>
          <td style="white-space:nowrap;"><span class="id-chip small">${e(q.id)}</span></td>
          <td><strong>${e(q.name)}</strong><br><a class="small" href="mailto:${e(q.email)}">${e(q.email)}</a></td>
          <td style="white-space:nowrap;">${q.submissionId ? `<span class="id-chip small">${e(q.submissionId)}</span>` : '<span class="muted small">—</span>'}</td>
          <td class="small">
            <strong>${e(q.category)}</strong>
            ${q.priority && q.priority !== 'normal' ? `<div style="margin-top:0.2rem;">${pill(pr.label, pr.tone)}</div>` : ''}
          </td>
          <td class="small" style="white-space:pre-line;word-break:break-word;">
            ${e(preview)}
            ${replyCount ? `<div class="muted small" style="margin-top:0.25rem;">${replyCount} ${replyCount === 1 ? 'reply' : 'replies'} sent</div>` : ''}
          </td>
          <td>${pill(st.label, st.tone)}</td>
          <td style="text-align:right;white-space:nowrap;">
            <div style="display:inline-flex;gap:0.35rem;justify-content:flex-end;">
              <button type="button" class="btn btn--primary btn--sm btn-handle-query" data-id="${e(q.id)}">Handle</button>
              ${!isResolved ? `<button type="button" class="btn btn--ghost btn--sm btn-resolve-query" data-id="${e(q.id)}">Resolve</button>` : ''}
            </div>
          </td>
        </tr>`;
    }).join('');

    renderPaginationBar('adminQueriesPager', pager, nextP => {
      adminQueriesPage = nextP;
      renderContactQueryRows();
    });

    tbody.querySelectorAll('.btn-handle-query').forEach(b => {
      b.addEventListener('click', () => openQueryDetailModal(b.dataset.id));
    });

    tbody.querySelectorAll('.btn-resolve-query').forEach(b => {
      b.addEventListener('click', async () => {
        try {
          await api(`/api/contact/queries/${encodeURIComponent(b.dataset.id)}`, {
            method: 'PUT',
            body: { status: 'resolved' }
          });
          showToast(`Query ${b.dataset.id} marked as resolved.`, 'ok');
          loadContactQueries();
        } catch (err) {
          showToast(err.message, 'bad');
        }
      });
    });
  }

  function openQueryDetailModal(id) {
    const q = adminQueriesCache.find(item => item.id === id);
    if (!q || !queryDetailModal) return;
    activeQueryId = q.id;

    const st = QUERY_STATUS_META[q.status || 'open'] || QUERY_STATUS_META.open;
    const pr = QUERY_PRIORITY_META[q.priority || 'normal'] || QUERY_PRIORITY_META.normal;

    document.getElementById('qdIdChip').textContent = q.id;
    document.getElementById('qdStatusBadge').innerHTML = pill(st.label, st.tone);
    document.getElementById('qdPriorityBadge').innerHTML = pill(`Priority: ${pr.label}`, pr.tone);
    document.getElementById('qdTitle').textContent = q.category || 'Contact Query';
    document.getElementById('qdMeta').textContent = `Submitted ${formatDate(q.createdAt, true)} · Last updated ${formatDate(q.updatedAt || q.createdAt, true)}`;

    document.getElementById('qdSenderName').textContent = q.name;
    const emailEl = document.getElementById('qdSenderEmail');
    emailEl.textContent = q.email;
    emailEl.href = `mailto:${q.email}`;

    const subWrap = document.getElementById('qdSubIdWrap');
    const subIdEl = document.getElementById('qdSubmissionId');
    const viewSubBtn = document.getElementById('btnViewQuerySubmission');
    if (q.submissionId) {
      subWrap.hidden = false;
      subIdEl.textContent = q.submissionId;
      const matchedSub = items.find(s => String(s.id || '').toUpperCase() === String(q.submissionId || '').toUpperCase());
      if (matchedSub && viewSubBtn) {
        viewSubBtn.hidden = false;
        viewSubBtn.dataset.subId = matchedSub.id;
      } else if (viewSubBtn) {
        viewSubBtn.hidden = true;
      }
    } else {
      subWrap.hidden = true;
      if (viewSubBtn) viewSubBtn.hidden = true;
    }

    document.getElementById('qdCategory').textContent = q.category;
    document.getElementById('qdMessage').textContent = q.message;
    document.getElementById('qdNotice').hidden = true;

    clearFieldErrors(document.getElementById('queryReplyForm'));
    document.getElementById('queryReplyMessage').value = '';
    document.getElementById('queryReplyStatus').value = (q.status === 'resolved' || q.status === 'closed') ? q.status : 'resolved';

    document.getElementById('queryEditStatus').value = q.status || 'open';
    document.getElementById('queryEditPriority').value = q.priority || 'normal';
    document.getElementById('queryEditNotes').value = q.adminNotes || '';

    document.getElementById('queryDeleteConfirmBar').hidden = true;
    document.getElementById('btnDeleteQueryStep1').hidden = false;

    const histEl = document.getElementById('queryHistoryList');
    const entries = [];
    for (const r of (q.replies || [])) {
      entries.push({
        at: r.sentAt,
        title: `Email Reply by ${r.sentByName || r.sentBy}`,
        badge: r.emailed ? pill('Emailed', 'ok') : pill('Logged', 'info'),
        body: r.message
      });
    }
    for (const h of (q.history || [])) {
      entries.push({
        at: h.at,
        title: `${h.byName || h.by || 'System'} (${h.action || 'update'})`,
        badge: '',
        body: h.note || ''
      });
    }
    entries.sort((a, b) => new Date(b.at || 0) - new Date(a.at || 0));
    histEl.innerHTML = entries.length
      ? entries.map(en => `
        <div class="card card--flat" style="padding:0.65rem 0.85rem;background:var(--tint);border-radius:8px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;margin-bottom:0.25rem;">
            <strong class="small">${e(en.title)} ${en.badge}</strong>
            <time class="muted small">${formatDate(en.at, true)}</time>
          </div>
          <div class="small" style="white-space:pre-line;">${e(en.body)}</div>
        </div>`).join('')
      : '<p class="muted small">No activity recorded yet.</p>';

    if (!queryDetailModal.open) {
      queryDetailModal.showModal();
    }
  }

  // Admin Submission Drawer
  async function openAdminDrawer(id) {
    await ensureReviewersLoaded();
    const s = items.find(x => x.id === id);
    if (!s) return drawer.close();
    openId = id;
    document.getElementById('drawerId').textContent = s.id;
    document.getElementById('drawerTitle').textContent = s.title;

    const fee = FEE_STATUS[s.fee?.status] || { text: 'Unpaid', tone: 'warn' };
    const rounds = [...new Set((s.reviews || []).map(r => r.round))].sort((a, b) => b - a);

    const note = (nid, placeholder) => `<div class="field"><label for="${nid}">Note to Authors / History Log</label><textarea id="${nid}" rows="3" placeholder="${placeholder}"></textarea></div>`;
    const assign = `<div class="field"><span class="label">Assigned Peer Reviewers</span>
      ${reviewers.length ? `<div class="choice-group">${reviewers.map(r => {
      const uName = typeof r === 'string' ? r : r.username;
      const wl = r.workload ? ` [Assigned: ${r.workload.assignedCount}, Completed: ${r.workload.completedReviews}]` : '';
      const disp = typeof r === 'string' ? r : `${r.name || r.username} (${r.username})${r.track ? ' – ' + r.track : ''}${wl}`;
      return `<label class="choice"><input type="checkbox" name="assign" value="${e(uName)}"${(s.reviewers || []).includes(uName) ? ' checked' : ''}> ${e(disp)}</label>`;
    }).join('')}</div>
      <div class="btn-row" style="margin-top:0.5rem;"><button class="btn btn--ghost btn--sm" type="button" data-act="assign">Save Reviewers</button></div>`
        : '<p class="hint">No reviewer accounts found.</p>'}</div>`;

    let actionPanel = '';
    if (s.status === 'abstract_review') {
      actionPanel = `<div class="panel panel--action"><h3>Abstract Screening</h3><p class="small muted">Approve abstract to invite full paper submission, or decline.</p>
        ${note('decisionNote', 'Provide feedback or guidelines for full paper manuscript...')}
        <div class="btn-row"><button class="btn btn--ok btn--sm" type="button" data-act="abstract" data-value="accept">Accept Abstract</button><button class="btn btn--danger btn--sm" type="button" data-act="abstract" data-value="decline">Decline Abstract</button></div></div>`;
    } else if (s.status === 'full_paper_due') {
      const fullDue = fmtMetaDate(meta?.dates?.fullPaperDeadline, '31 January 2027');
      actionPanel = `<div class="panel panel--action"><h3>Awaiting Full Paper Manuscript</h3><p class="small muted">Due ${e(fullDue)}. Reviewers can be assigned now.</p>${assign}</div>`;
    } else if (s.status === 'under_review') {
      const count = reviewsThisRound(s).length;
      const hasReview = count >= 1 || (s.reviews || []).length >= 1;
      const hasChairRec = Boolean(s.trackChairRecommendation?.recommendation || (s.trackChairRecommendations && s.trackChairRecommendations.length > 0) || s.trackChairRecommendation);
      const ready = hasReview || hasChairRec;
      const recLabel = s.trackChairRecommendation?.recommendation || (s.trackChairRecommendations && s.trackChairRecommendations.length > 0 ? s.trackChairRecommendations[s.trackChairRecommendations.length - 1]?.recommendation : '');
      const statusMsg = ready
        ? `Ready for editorial decision.${hasChairRec && recLabel ? ` Track Chair recommended: ${e(recLabel)}.` : ''}`
        : 'Requires at least 1 review or Track Chair recommendation.';
      actionPanel = `<div class="panel panel--action"><h3>Peer Review (v${s.round || 1})</h3>
        <p class="small">${count} review${count === 1 ? '' : 's'} submitted. ${statusMsg}</p>
        ${assign}
        ${note('decisionNote', 'Summary of editorial decision for authors...')}
        <div class="btn-row">
          <button class="btn btn--ok btn--sm" type="button" data-act="decision" data-value="accept"${ready ? '' : ' disabled'}>Accept</button>
          <button class="btn btn--ghost btn--sm" type="button" data-act="decision" data-value="minor"${ready ? '' : ' disabled'}>Minor Revision</button>
          <button class="btn btn--ghost btn--sm" type="button" data-act="decision" data-value="major"${ready ? '' : ' disabled'}>Major Revision</button>
          <button class="btn btn--danger btn--sm" type="button" data-act="decision" data-value="reject"${ready ? '' : ' disabled'}>Reject</button>
        </div></div>`;
    } else if (['minor_revision', 'major_revision'].includes(s.status)) {
      actionPanel = `<div class="panel panel--action"><h3>Waiting for Revised Manuscript</h3><p class="small muted">Authors will upload their revision.</p>${assign}</div>`;
    } else if (s.status === 'accepted') {
      const camDue = fmtMetaDate(meta?.dates?.cameraReadyDeadline, '27 February 2027');
      actionPanel = `<div class="panel panel--action"><h3>Awaiting Camera-Ready Package</h3><p class="small muted">Due ${e(camDue)} with payment proof and copyright form.</p></div>`;
    } else if (s.status === 'camera_ready_track_check') {
      actionPanel = `<div class="panel panel--action"><h3>Awaiting Track Chair Verification</h3>
        <p class="small muted">Author has uploaded camera-ready files and payment proof. Track Chair must verify track formatting and metadata before Admin confirmation.</p></div>`;
    } else if (s.status === 'camera_ready_admin_check' || s.status === 'camera_ready_check') {
      const verified = s.fee?.status === 'verified';
      actionPanel = `<div class="panel panel--action"><h3>Verify Camera-Ready Submission</h3>
        <p class="small">1. Confirm payment matching <strong>${e(s.fee?.amount || '')}</strong>.</p>
        <div class="btn-row">${verified ? `${pill('Fee Verified', 'ok')} <button class="btn btn--ghost btn--sm" type="button" data-act="fee" data-value="false">Undo</button>` : '<button class="btn btn--ok btn--sm" type="button" data-act="fee" data-value="true">Mark Fee Verified</button>'}</div>
        <p class="small" style="margin-top:1rem">2. Confirm final camera-ready files.</p>
        ${note('decisionNote', 'Instructions if sending back for revisions...')}
        <div class="btn-row"><button class="btn btn--ok btn--sm" type="button" data-act="camera" data-value="confirm"${verified ? '' : ' disabled'}>Confirm for Proceedings</button><button class="btn btn--ghost btn--sm" type="button" data-act="camera" data-value="request_revision">Request Revision</button></div></div>`;
    } else if (s.status === 'confirmed') {
      const conf = s.proceedingsConfirmed;
      actionPanel = `<div class="panel panel--action" style="border-left:3px solid var(--ok);"><h3>Confirmed for Proceedings</h3>
        <p class="small muted">Paper has been accepted, camera-ready files approved, and registration fee verified. Submission is in terminal confirmed proceedings state.</p>
        ${conf ? `<p class="small muted"><strong>Confirmed by:</strong> ${e(conf.confirmedByName || conf.confirmedBy || 'Admin')} on ${e(new Date(conf.confirmedAt).toLocaleDateString())}${conf.note ? `<br><strong>Note:</strong> ${e(conf.note)}` : ''}</p>` : ''}
      </div>`;
    }

    document.getElementById('drawerBody').innerHTML = `
      <div class="btn-row" style="margin:0">${pill(s.label || s.status, s.tone || '')} ${pill(`Fee: ${fee.text}`, fee.tone)}</div>
      <div id="drawerNotice" class="notice" role="alert" hidden></div>
      ${actionPanel}
      <div class="panel">
        <h3>Abstract</h3>
        <p style="white-space:pre-line">${e(s.abstract || '')}</p>
        <p class="small"><strong>Keywords:</strong> ${(s.keywords || []).map(e).join('; ')}</p>
      </div>
      <div class="panel">
        <h3>Submission Metadata</h3>
        <dl class="kv">
          <dt>Authors</dt><dd style="white-space:pre-line">${e(s.authors || '')}</dd>
          <dt>Contact</dt><dd>${e(s.contact?.name || '')} &middot; <a href="mailto:${e(s.contact?.email || '')}">${e(s.contact?.email || '')}</a></dd>
          <dt>Track</dt><dd>${e(s.theme || '')}</dd>
          <dt>Type &amp; Format</dt><dd>${e(s.paperType || '')} &middot; ${e(s.format || '')}, ${e((s.mode || '').toLowerCase())}</dd>
          <dt>Registration Fee</dt><dd>${e(s.fee?.label || '')} (${e(s.fee?.amount || '')})</dd>
          <dt>Submitted</dt><dd>${formatDate(s.createdAt, true)}</dd>
        </dl>
      </div>
      ${rounds.length ? `<div class="panel"><h3>Submitted Peer Reviews</h3>${rounds.map(rnd => (s.reviews || []).filter(r => r.round === rnd).map(r => `
        <div class="card card--flat" style="padding:1rem;margin-bottom:0.75rem;background:var(--tint);">
          <p style="margin:0 0 0.5rem;"><strong>Reviewer ${r.slot || ''} (${e(r.reviewer)})</strong> &middot; <span class="muted small">v${r.round} &middot; ${formatDate(r.at, true)}</span></p>
          <div class="scores" style="display:flex;flex-wrap:wrap;gap:0.5rem;margin-bottom:0.5rem;">
            ${(meta?.criteria || []).map(c => `<span class="score" style="background:#fff;padding:0.2rem 0.5rem;border-radius:4px;font-size:0.8rem;">${e(c.label)}: <strong>${r.scores?.[c.key] ?? '—'}</strong></span>`).join('')}
            <span class="score" style="background:var(--warm-soft);padding:0.2rem 0.5rem;border-radius:4px;font-size:0.8rem;">Average: <strong>${r.average}</strong></span>
          </div>
          <p style="margin:0.25rem 0;"><strong>Recommendation:</strong> ${e(r.recommendation)}</p>
          <p style="white-space:pre-line;font-size:0.9rem;">${e(r.comments)}</p>
          ${r.confidential ? `<div class="notice notice--warn small" style="margin-top:0.5rem;"><strong>Confidential Committee Note:</strong> ${e(r.confidential)}</div>` : ''}
        </div>
      `).join('')).join('')}</div>` : ''}
      <div class="panel">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.5rem;flex-wrap:wrap;gap:0.5rem;">
          <h3 style="margin:0;">Associated Files</h3>
          <a href="/api/staff/submissions/${encodeURIComponent(s.id)}/blind-pdf" class="btn btn--ghost btn--sm" target="_blank">Download Blind Review PDF</a>
        </div>
        <ul class="file-list">${(s.files || []).map(f => `<li><a href="/api/staff/submissions/${encodeURIComponent(s.id)}/files/${encodeURIComponent(f.storedName)}" target="_blank">${e(FILE_LABELS[f.kind] || f.kind)}${f.round ? ` v${f.round}` : ''}</a><span class="muted small">${e(f.originalName || '')} &middot; ${formatSize(f.size || 0)}</span></li>`).join('')}</ul>
      </div>
      <div class="panel">
        <h3>Timeline &amp; Audit Log</h3>
        <ol class="history">${(s.history || []).slice().reverse().map(h => `<li><time>${formatDate(h.at, true)}</time>${e(h.text)}${h.note ? `<blockquote>${e(h.note)}</blockquote>` : ''}</li>`).join('')}</ol>
      </div>
    `;

    document.querySelectorAll('#drawerBody [data-act]').forEach(b => b.addEventListener('click', () => actAdmin(s, b.dataset.act, b.dataset.value)));
    if (!drawer.open) drawer.showModal();
  }

  async function actAdmin(s, action, value) {
    const note = document.getElementById('decisionNote')?.value.trim() || '';
    const base = `/api/staff/submissions/${encodeURIComponent(s.id)}`;
    const requests = {
      abstract: [`${base}/abstract`, { decision: value, note }],
      decision: [`${base}/decision`, { decision: value, note }],
      assign: [`${base}/reviewers`, { reviewers: [...document.querySelectorAll('[name="assign"]:checked')].map(c => c.value) }],
      fee: [`${base}/fee`, { verified: value === 'true' }],
      camera: [`${base}/camera-ready`, { action: value, note }]
    };

    if (value === 'reject' || value === 'decline') {
      if (!confirm(`Are you sure you want to ${value} this submission? Authors will be notified.`)) return;
    }

    const [url, body] = requests[action];
    try {
      const updated = await api(url, { method: 'POST', body });
      items = items.map(x => (x.id === updated.id ? updated : x));
      if (me.role === 'admin') renderAdminSubmissionsRows();
      else if (me.role === 'track_chair') renderTrackChairRows();
      openAdminDrawer(updated.id);
      const done = document.getElementById('drawerNotice');
      done.className = 'notice notice--ok';
      done.innerHTML = '<p>Action saved successfully.</p>';
      done.hidden = false;
    } catch (error) {
      if (error.status === 401) return location.replace('/login');
      const box = document.getElementById('drawerNotice');
      box.className = 'notice notice--bad';
      box.innerHTML = noticeHtml(error);
      box.hidden = false;
      box.scrollIntoView({ block: 'nearest' });
    }
  }

  // ========================================================
  // ROLE 2: TRACK CHAIR DASHBOARD
  // ========================================================
  let currentScreeningSubId = null;
  let currentAssignSubId = null;
  let activeTcSection = requestedTcSection === 'report' ? 'report' : 'workspace';
  let tcMyReportsCache = [];
  let tcConsolidatedCache = null;
  let selectedTcWorkspaceTrack = 'all';
  let selectedTcReportTrackId = 'all';

  function tcSubmissionMatchesTrack(submission, trackSelector) {
    if (!trackSelector || trackSelector === 'all') return true;
    const norm = v => String(v || '').trim().toLowerCase().replace(/^track\s*\d+[\.\:\-\s]*/i, '').trim();
    const rep = (tcMyReportsCache || []).find(r => r.trackId === trackSelector || r.trackTitle === trackSelector);
    if (rep) {
      return norm(submission.theme) === norm(rep.trackTitle);
    }
    return norm(submission.theme) === norm(trackSelector);
  }

  function getScopedTcWorkspaceItems() {
    if (!selectedTcWorkspaceTrack || selectedTcWorkspaceTrack === 'all') return items;
    return items.filter(s => tcSubmissionMatchesTrack(s, selectedTcWorkspaceTrack));
  }

  function updateTcScopeUi() {
    const scopeSelect = document.getElementById('tcScopeSelect');
    const chairTracks = (me.tracks && me.tracks.length) ? me.tracks : (me.track ? [me.track] : []);
    const repTracks = (tcMyReportsCache || []).length ? tcMyReportsCache : chairTracks.map(t => ({ trackId: t, trackTitle: t, trackNo: '' }));

    if (scopeSelect) {
      if (repTracks.length > 1) {
        scopeSelect.hidden = false;
        scopeSelect.innerHTML = `<option value="all">All Assigned Tracks (Consolidated · ${repTracks.length})</option>` +
          repTracks.map(r => `<option value="${e(r.trackId)}">${r.trackNo ? `Track ${e(r.trackNo)}: ` : ''}${e(r.trackTitle)}</option>`).join('');
        scopeSelect.value = (selectedTcWorkspaceTrack === 'all' || repTracks.some(r => r.trackId === selectedTcWorkspaceTrack))
          ? selectedTcWorkspaceTrack
          : 'all';
      } else {
        scopeSelect.hidden = true;
      }
    }

    const strip = document.getElementById('tcTrackSummaryStrip');
    if (strip) {
      if (repTracks.length > 1) {
        strip.hidden = false;
        strip.innerHTML = [
          `<button type="button" class="btn btn--sm ${selectedTcWorkspaceTrack === 'all' ? 'btn--primary' : 'btn--ghost'} tc-scope-chip" data-track="all">All (${items.length})</button>`,
          ...repTracks.map(r => {
            const cnt = items.filter(s => tcSubmissionMatchesTrack(s, r.trackId)).length;
            const active = selectedTcWorkspaceTrack === r.trackId;
            return `<button type="button" class="btn btn--sm ${active ? 'btn--primary' : 'btn--ghost'} tc-scope-chip" data-track="${e(r.trackId)}">${r.trackNo ? `T${e(r.trackNo)}: ` : ''}${e(r.trackTitle)} (${cnt})</button>`;
          })
        ].join('');
        strip.querySelectorAll('.tc-scope-chip').forEach(btn => {
          btn.addEventListener('click', () => {
            selectedTcWorkspaceTrack = btn.dataset.track || 'all';
            selectedTcReportTrackId = selectedTcWorkspaceTrack;
            renderTrackChairKpisAndRows();
          });
        });
      } else {
        strip.hidden = true;
      }
    }

    const trackBadgeEl = document.getElementById('tcTrackBadgeInfo');
    if (trackBadgeEl) {
      if (repTracks.length > 1 && selectedTcWorkspaceTrack === 'all') {
        trackBadgeEl.textContent = `Consolidated across ${repTracks.length} assigned tracks`;
      } else if (selectedTcWorkspaceTrack !== 'all') {
        const cur = repTracks.find(r => r.trackId === selectedTcWorkspaceTrack);
        trackBadgeEl.textContent = `Viewing: ${cur ? (cur.trackNo ? `Track ${cur.trackNo}: ${cur.trackTitle}` : cur.trackTitle) : selectedTcWorkspaceTrack}`;
      } else {
        trackBadgeEl.textContent = chairTracks.length ? `Scoped to Track: ${chairTracks.join(', ')}` : '';
      }
    }
  }

  function renderTrackChairKpisAndRows() {
    updateTcScopeUi();
    const scoped = getScopedTcWorkspaceItems();
    const total = scoped.length;
    const pendingScreening = scoped.filter(s => s.status === 'abstract_review').length;
    const fullPaperWaiting = scoped.filter(s => s.status === 'full_paper_due').length;
    const underReview = scoped.filter(s => s.status === 'under_review').length;
    const readyForRec = scoped.filter(s => s.status === 'under_review' && (s.reviews || []).length >= (meta?.minReviews || 2)).length;
    const decided = scoped.filter(s => ['accepted', 'rejected', 'confirmed'].includes(s.status)).length;

    document.getElementById('tcStats').innerHTML = [
      { label: selectedTcWorkspaceTrack === 'all' && ((me.tracks || []).length > 1) ? 'Total Papers (All Assigned)' : 'Total Track Papers', count: total },
      { label: 'Pending Abstract Screening', count: pendingScreening },
      { label: 'Waiting Full Paper', count: fullPaperWaiting },
      { label: 'Under Review', count: underReview },
      { label: 'Ready for Recommendation', count: readyForRec },
      { label: 'Decided', count: decided }
    ].map(k => `
      <div class="card card--flat" style="padding:1rem;background:var(--tint);border-radius:8px;">
        <strong style="font-size:1.75rem;display:block;color:var(--warm);">${k.count}</strong>
        <span class="muted small" style="font-weight:600;">${e(k.label)}</span>
      </div>
    `).join('');

    renderTrackChairRows();
  }

  function switchTcSection(section) {
    activeTcSection = section === 'report' ? 'report' : 'workspace';
    const btnWs = document.getElementById('btnTcTabWorkspace');
    const btnRep = document.getElementById('btnTcTabReport');
    const wsPanel = document.getElementById('tcWorkspacePanel');
    const repPanel = document.getElementById('tcReportPanel');

    if (btnWs) btnWs.className = activeTcSection === 'workspace' ? 'btn btn--primary btn--sm' : 'btn btn--ghost btn--sm';
    if (btnRep) btnRep.className = activeTcSection === 'report' ? 'btn btn--primary btn--sm' : 'btn btn--ghost btn--sm';
    if (wsPanel) wsPanel.hidden = activeTcSection !== 'workspace';
    if (repPanel) repPanel.hidden = activeTcSection !== 'report';

    if (activeTcSection === 'report') {
      loadTrackChairMyReport();
    }
  }

  function renderSelectedTcReport() {
    const kpiEl = document.getElementById('tcReportKpiGrid');
    const breakdownPanel = document.getElementById('tcReportTrackBreakdownPanel');
    const breakdownTbody = document.getElementById('tcReportTrackBreakdownRows');
    const papersTbody = document.getElementById('tcReportPapersRows');
    const authorsTbody = document.getElementById('tcReportAuthorsRows');
    const reviewersTbody = document.getElementById('tcReportReviewersRows');
    const metaEl = document.getElementById('tcReportMeta');
    const bannerEl = document.getElementById('tcReportShareBanner');
    const badgeEl = document.getElementById('tcReportShareBadge');
    const pdfBtn = document.getElementById('btnTcDownloadReportPdf');
    const xlsxBtn = document.getElementById('btnTcDownloadReportXlsx');
    const selectEl = document.getElementById('tcReportTrackSelect');

    if (!tcMyReportsCache.length) {
      if (badgeEl) badgeEl.hidden = true;
      if (bannerEl) bannerEl.hidden = true;
      if (breakdownPanel) breakdownPanel.hidden = true;
      if (kpiEl) kpiEl.innerHTML = '';
      if (papersTbody) papersTbody.innerHTML = '<tr><td colspan="7" class="empty">No conference track is currently assigned to your account.</td></tr>';
      if (authorsTbody) authorsTbody.innerHTML = '<tr><td colspan="4" class="empty">No author records available.</td></tr>';
      if (reviewersTbody) reviewersTbody.innerHTML = '<tr><td colspan="5" class="empty">No track reviewers available.</td></tr>';
      if (pdfBtn) pdfBtn.href = '#';
      if (xlsxBtn) xlsxBtn.href = '#';
      return;
    }

    if (selectEl) {
      if (tcMyReportsCache.length > 1) {
        selectEl.hidden = false;
        selectEl.innerHTML = `<option value="all">All Assigned Tracks (Consolidated · ${tcMyReportsCache.length})</option>` +
          tcMyReportsCache.map(r => `<option value="${e(r.trackId)}">${r.trackNo ? `Track ${e(r.trackNo)}: ` : ''}${e(r.trackTitle)}</option>`).join('');
        if (!selectedTcReportTrackId || (selectedTcReportTrackId !== 'all' && !tcMyReportsCache.some(r => r.trackId === selectedTcReportTrackId))) {
          selectedTcReportTrackId = 'all';
        }
        selectEl.value = selectedTcReportTrackId;
      } else {
        selectEl.hidden = true;
        selectedTcReportTrackId = tcMyReportsCache[0].trackId;
      }
    }

    const sharedTrack = tcMyReportsCache.find(x => x.share);
    if (badgeEl) {
      if (sharedTrack) {
        badgeEl.hidden = false;
        badgeEl.textContent = sharedTrack.share.shareCount > 1 ? 'Updated by Admin' : 'Shared by Admin';
        badgeEl.className = 'pill pill--ok small';
      } else {
        badgeEl.hidden = true;
      }
    }

    const search = (document.getElementById('tcReportPaperSearch')?.value || '').trim().toLowerCase();
    const isConsolidated = selectedTcReportTrackId === 'all' && tcMyReportsCache.length > 1;
    const activeReport = isConsolidated
      ? tcConsolidatedCache
      : (tcMyReportsCache.find(x => x.trackId === selectedTcReportTrackId) || tcMyReportsCache[0]);

    if (!activeReport) {
      if (kpiEl) kpiEl.innerHTML = '<p class="muted small">Loading consolidated track report...</p>';
      return;
    }

    if (breakdownPanel) {
      if (isConsolidated && Array.isArray(activeReport.tracks)) {
        breakdownPanel.hidden = false;
        if (breakdownTbody) {
          breakdownTbody.innerHTML = activeReport.tracks.map(t => `<tr>
            <td><strong>${t.trackNo ? `Track ${e(t.trackNo)}: ` : ''}${e(t.trackTitle)}</strong></td>
            <td style="text-align:center;"><strong>${t.stats?.totalPapers ?? 0}</strong></td>
            <td style="text-align:center;">${t.stats?.totalFullPapers ?? 0}</td>
            <td style="text-align:center;">${t.stats?.totalAuthors ?? 0}</td>
            <td style="text-align:center;">${t.stats?.underReviewPapers ?? 0}</td>
            <td style="text-align:center;">${t.stats?.approvedPapers ?? 0}</td>
            <td style="text-align:center;">${t.stats?.completedReviews ?? 0} / ${t.stats?.pendingReviews ?? 0}</td>
          </tr>`).join('');
        }
      } else {
        breakdownPanel.hidden = true;
      }
    }

    if (metaEl) {
      metaEl.textContent = isConsolidated
        ? `Consolidated View (${tcMyReportsCache.length} Assigned Tracks) · Track Chair: ${me.name || me.username} · Live Snapshot (${formatDate(activeReport.generatedAt, true)})`
        : `${activeReport.trackNo ? `Track ${activeReport.trackNo}: ` : ''}${activeReport.trackTitle} · Track Chair: ${activeReport.chairName || me.name || me.username} · Live Snapshot (${formatDate(activeReport.generatedAt, true)})`;
    }

    if (bannerEl) {
      if (isConsolidated) {
        bannerEl.hidden = false;
        bannerEl.className = sharedTrack ? 'notice notice--ok' : 'notice notice--info';
        bannerEl.innerHTML = sharedTrack
          ? `<strong>Consolidated Assigned Tracks View:</strong> Showing combined &amp; track-wise live statistics across all ${tcMyReportsCache.length} tracks assigned to your account. Switch the dropdown above to inspect or download any single track.`
          : `Viewing combined live statistics across all ${tcMyReportsCache.length} tracks assigned to your account. Track-specific papers and workload remain distinguishable below.`;
      } else if (activeReport.share) {
        bannerEl.hidden = false;
        bannerEl.className = 'notice notice--ok';
        bannerEl.innerHTML = `<strong>${activeReport.share.shareCount > 1 ? 'Updated Report Shared by Admin' : 'Report Shared by Conference Admin'}</strong> on ${formatDate(activeReport.share.updatedAt || activeReport.share.sharedAt, true)} by ${e(activeReport.share.sharedByName || activeReport.share.sharedBy)}.${activeReport.share.note ? `<br><strong>Admin Note:</strong> ${e(activeReport.share.note)}` : ''}`;
      } else {
        bannerEl.hidden = false;
        bannerEl.className = 'notice notice--info';
        bannerEl.textContent = 'Viewing live statistics for your assigned track. Admin has not pushed a formal share note for this track yet — all figures and tables below reflect real-time portal submissions and reviews.';
      }
    }

    if (pdfBtn) {
      pdfBtn.href = isConsolidated
        ? '/api/staff/reports/export?format=pdf'
        : `/api/staff/track-reports/${encodeURIComponent(activeReport.trackId)}/pdf`;
    }
    if (xlsxBtn) {
      xlsxBtn.href = isConsolidated
        ? '/api/staff/reports/export?format=xlsx'
        : `/api/staff/track-reports/${encodeURIComponent(activeReport.trackId)}/xlsx`;
    }

    if (kpiEl) kpiEl.innerHTML = buildReportKpiCardsHtml(activeReport.stats);

    const filteredPapers = (activeReport.papers || []).filter(p => {
      if (!search) return true;
      return [p.id, p.title, p.trackTitle, p.trackNo, p.authorName, p.authorEmail, p.statusLabel, p.status, ...(p.reviewers || []).map(rv => `${rv.name} ${rv.username}`)]
        .join(' ')
        .toLowerCase()
        .includes(search);
    });
    const filteredAuthors = (activeReport.authors || []).filter(a => {
      if (!search) return true;
      return [a.name, a.email, a.affiliation, a.country, ...(a.paperIds || [])]
        .join(' ')
        .toLowerCase()
        .includes(search);
    });

    if (papersTbody) papersTbody.innerHTML = buildReportPapersRowsHtml(filteredPapers, 7, { showTrackCol: true });
    if (authorsTbody) authorsTbody.innerHTML = buildReportAuthorsRowsHtml(filteredAuthors, 4);
    if (reviewersTbody) reviewersTbody.innerHTML = buildReportReviewersRowsHtml(activeReport.reviewers, 5);
  }

  async function loadTrackChairMyReport() {
    try {
      const [reportsList, consolidatedRep] = await Promise.all([
        api('/api/staff/track-chair/my-reports'),
        api('/api/staff/track-chair/consolidated-report').catch(() => null)
      ]);
      tcMyReportsCache = reportsList || [];
      tcConsolidatedCache = consolidatedRep;
      if (tcMyReportsCache.length === 1) {
        selectedTcReportTrackId = tcMyReportsCache[0].trackId;
      } else if (!selectedTcReportTrackId) {
        selectedTcReportTrackId = 'all';
      }
      updateTcScopeUi();
      renderSelectedTcReport();
    } catch (err) {
      const bannerEl = document.getElementById('tcReportShareBanner');
      if (bannerEl) {
        bannerEl.hidden = false;
        bannerEl.className = 'notice notice--bad';
        bannerEl.textContent = err.message || 'Unable to load track report.';
      }
    }
  }

  function renderTrackChair() {
    const chairTracks = (me.tracks && me.tracks.length) ? me.tracks : (me.track ? [me.track] : []);
    document.getElementById('dashTitle').textContent = chairTracks.length > 1
      ? `Track Chair Workspace – ${chairTracks.length} Assigned Tracks`
      : `Track Chair Workspace – ${chairTracks.join(', ') || 'Assigned Tracks'}`;
    document.getElementById('roleLabel').textContent = 'Track Chair';
    document.getElementById('adminContainer').hidden = true;
    document.getElementById('trackChairContainer').hidden = false;
    document.getElementById('reviewerContainer').hidden = true;
    document.getElementById('authorContainer').hidden = true;

    renderTrackChairKpisAndRows();

    // Search, filter, and modal listeners
    if (!tcListenersSetup) {
      document.getElementById('tcSearch')?.addEventListener('input', debounce(renderTrackChairRows, 150));
      document.getElementById('tcFilterStage')?.addEventListener('change', renderTrackChairRows);
      document.getElementById('tcScopeSelect')?.addEventListener('change', ev => {
        selectedTcWorkspaceTrack = ev.target.value || 'all';
        selectedTcReportTrackId = selectedTcWorkspaceTrack;
        renderTrackChairKpisAndRows();
        if (activeTcSection === 'report') renderSelectedTcReport();
      });
      document.getElementById('btnTcAddReviewer')?.addEventListener('click', openTcAddReviewerModal);
      document.getElementById('btnTcViewReviewers')?.addEventListener('click', openTcReviewersListModal);
      document.getElementById('btnTcToolbarReminder')?.addEventListener('click', () => openReminderModal());
      document.getElementById('btnTcTabWorkspace')?.addEventListener('click', () => switchTcSection('workspace'));
      document.getElementById('btnTcTabReport')?.addEventListener('click', () => switchTcSection('report'));
      document.getElementById('btnTcRefreshReport')?.addEventListener('click', loadTrackChairMyReport);
      document.getElementById('tcReportPaperSearch')?.addEventListener('input', debounce(renderSelectedTcReport, 150));
      document.getElementById('tcReportTrackSelect')?.addEventListener('change', ev => {
        selectedTcReportTrackId = ev.target.value;
        renderSelectedTcReport();
      });
      setupTrackChairAssignModal();
      setupTcReviewerModals();
      tcListenersSetup = true;
    }

    if (activeTcSection === 'report') {
      switchTcSection('report');
    } else {
      loadTrackChairMyReport();
    }
  }

  function renderTrackChairRows() {
    const search = (document.getElementById('tcSearch')?.value || '').trim().toLowerCase();
    const stage = document.getElementById('tcFilterStage')?.value || '';
    const scoped = getScopedTcWorkspaceItems();

    const filtered = scoped.filter(s => {
      if (stage && s.workflowStage !== stage && s.status !== stage) return false;
      if (!search) return true;
      return [s.id, s.title, s.theme, s.contact?.name, s.authors].join(' ').toLowerCase().includes(search);
    });

    const tbody = document.getElementById('tcRows');
    if (!filtered.length) {
      tbody.innerHTML = '<tr><td colspan="8" class="empty">No submissions match the current track filter.</td></tr>';
      return;
    }

    tbody.innerHTML = filtered.map(s => {
      const asgList = s.reviewerAssignments || [];
      const reviewersPills = asgList.length ? asgList.map(a => `
        <span class="pill small ${a.status === 'review_submitted' ? 'pill--ok' : 'pill--info'}" style="margin:2px;" title="${a.workType === 'screening_only' ? 'Type 1: Screening Only' : 'Type 2: Formal Review'}">
          ${e(a.reviewerName || a.reviewerUsername)} (${a.workType === 'screening_only' ? 'Screen' : 'Review'})
        </span>
      `).join('') : '<span class="muted small">None assigned</span>';

      const canRemind = !['confirmed', 'rejected', 'abstract_declined'].includes(s.status);
      const remCount = Array.isArray(s.reminders) ? s.reminders.length : 0;

      return `<tr>
        <td><span class="id-chip">${e(s.id)}</span></td>
        <td><strong>${e(s.title)}</strong></td>
        <td class="small">${e(s.theme || '—')}</td>
        <td>${e(s.contact?.name || s.authors || '')}</td>
        <td><time class="muted small">${formatDate(s.createdAt)}</time></td>
        <td>${pill(s.label || s.status, s.tone || '')}</td>
        <td>${reviewersPills}</td>
        <td style="text-align:right;white-space:nowrap;">
          <div style="display:inline-flex;flex-wrap:wrap;gap:0.35rem;justify-content:flex-end;">
            <button type="button" class="btn btn--primary btn--sm btn-tc-open" data-id="${e(s.id)}">Open Paper &rarr;</button>
            <button type="button" class="btn btn--ghost btn--sm btn-tc-assign" data-id="${e(s.id)}">Assign Reviewer</button>
            <button type="button" class="btn btn--ghost btn--sm btn-tc-reminder" data-id="${e(s.id)}"${canRemind ? '' : ' disabled title="Paper is closed or confirmed; reminders are disabled"'}>Send Reminder${remCount ? ` (${remCount})` : ''}</button>
            <a href="/api/staff/submissions/${encodeURIComponent(s.id)}/blind-pdf" class="btn btn--ghost btn--sm" target="_blank" title="Download Blind Review PDF">Blind PDF</a>
          </div>
        </td>
      </tr>`;
    }).join('');

    tbody.querySelectorAll('.btn-tc-open').forEach(b => {
      b.addEventListener('click', () => openTrackChairDrawer(b.dataset.id));
    });
    tbody.querySelectorAll('.btn-tc-assign').forEach(b => {
      b.addEventListener('click', () => openTrackChairAssignModal(b.dataset.id));
    });
    tbody.querySelectorAll('.btn-tc-reminder').forEach(b => {
      b.addEventListener('click', () => openReminderModal(b.dataset.id));
    });
  }

  // Persistent Track Chair Paper Workspace Drawer (Never loses access, never resets status)
  function openTrackChairDrawer(id) {
    const s = items.find(x => x.id === id);
    if (!s) return drawer.close();
    openId = id;

    document.getElementById('drawerId').textContent = s.id;
    document.getElementById('drawerTitle').textContent = s.title;

    // Distinguish Initial Submission, Full Paper (Word + PDF), and Camera-Ready files
    const subFiles = s.files || [];
    const initialPdf = subFiles.filter(f => f.kind === 'initial-pdf').at(-1);
    const initialDocx = subFiles.filter(f => f.kind === 'abstract').at(-1);
    const fullPaperPdf = subFiles.filter(f => f.kind === 'paper-pdf').at(-1);
    const fullPaperDocx = subFiles.filter(f => f.kind === 'paper-docx').at(-1);
    const responseFile = subFiles.filter(f => f.kind === 'response' || f.kind === 'final-response').at(-1);
    const finalPdf = subFiles.filter(f => f.kind === 'final-pdf').at(-1);
    const finalDocx = subFiles.filter(f => f.kind === 'final-docx').at(-1);
    const fileUrl = f => `/api/staff/submissions/${encodeURIComponent(s.id)}/files/${encodeURIComponent(f.storedName)}`;

    // Stage 1: Abstract Screening & Request Full Paper Panel
    // Only show while the submission is still at the abstract_review stage.
    // Once a Track Chair has approved, declined, or requested a full paper, hide permanently.
    const screening = s.abstractScreening || {};
    const fullReq = s.fullPaperRequest || {};
    const sc = (screening.status || '').toLowerCase();
    // Hide as soon as the submission has moved past abstract_review in any direction
    // (approved → full_paper_due, declined, or any later workflow stage)
    const isAbstractApproved = s.status !== 'abstract_review' ||
      Boolean(fullReq.requestedAt) ||
      sc === 'approved' || sc === 'approve' || sc === 'declined' || sc === 'rejected' ||
      sc === 'decline' || sc === 'reject';

    const stage1Panel = isAbstractApproved ? '' : `
      <div class="panel panel--action" style="border-left:4px solid var(--blue);">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.75rem;flex-wrap:wrap;gap:0.5rem;">
          <h3 style="margin:0;">Stage 1: Abstract Screening &amp; Full Paper Request</h3>
          <div>
            ${(() => {
        if (sc === 'revision') {
          return '<span class="pill pill--warn">Revision Requested</span>';
        }
        if (sc === 'declined' || sc === 'rejected' || sc === 'decline' || sc === 'reject') {
          return '<span class="pill pill--danger">Abstract Declined</span>';
        }
        if (s.status === 'abstract_review' || sc === 'pending' || !sc) {
          return '<span class="pill pill--info">Abstract being screened</span>';
        }
        return `<span class="pill pill--info">${e(sc)}</span>`;
      })()}
          </div>
        </div>
        ${screening.comments ? `
          <div class="notice notice--info small" style="margin-bottom:0.75rem;">
            <strong>Previous Screening Note:</strong> ${e(screening.comments)}
            ${screening.decidedAt ? `<br><time class="muted">${formatDate(screening.decidedAt, true)} by ${e(screening.decidedByName || screening.decidedBy || 'Chair')}</time>` : ''}
          </div>
        ` : ''}
        <div class="field">
          <label for="tcScreeningNotes">Comments &amp; Instructions for Authors</label>
          <textarea id="tcScreeningNotes" rows="3" placeholder="Provide constructive feedback, revision guidelines, or manuscript instructions...">${e(screening.comments || fullReq.comments || '')}</textarea>
        </div>
        <div class="btn-row" style="margin-top:0.75rem;flex-wrap:wrap;">
          <button class="btn btn--ok btn--sm" type="button" id="btnTcRequestFullPaper">Request Full Paper (Invite Manuscript)</button>
          <button class="btn btn--warn btn--sm" type="button" id="btnTcRequestRevision">Request Abstract Revision</button>
          <button class="btn btn--danger btn--sm" type="button" id="btnTcDeclineAbstract">Decline Abstract</button>
        </div>
      </div>
    `;

    // Stage 2: Reviewer Assignments Table (ALWAYS visible!)
    const asgList = s.reviewerAssignments || [];
    const stage2Panel = `
      <div class="panel panel--action" style="border-left:4px solid var(--warm);">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.75rem;flex-wrap:wrap;gap:0.5rem;">
          <h3 style="margin:0;">Stage 2: Reviewer Assignments &amp; Progress</h3>
          <button type="button" class="btn btn--ghost btn--sm" id="btnTcAssignMore">+ Assign Reviewer</button>
        </div>
        ${asgList.length ? `
          <div class="table-wrap">
            <table class="table" style="font-size:0.85rem;">
              <thead><tr><th>Reviewer</th><th>Work Type</th><th>Deadline</th><th>Status</th></tr></thead>
              <tbody>
                ${asgList.map(a => `
                  <tr>
                    <td><strong>${e(a.reviewerName || a.reviewerUsername)}</strong><br><code class="small">${e(a.reviewerUsername)}</code></td>
                    <td><span class="pill small ${a.type === 'screening_only' ? 'pill--info' : 'pill--warm'}">${a.type === 'screening_only' ? 'Type 1: Screening' : 'Type 2: Formal Review'}</span></td>
                    <td><time class="small">${e(a.deadline || meta?.dates?.paperDecisions || '2027-02-14')}</time></td>
                    <td><span class="pill small ${['review_submitted', 'screening_completed'].includes(a.status) ? 'pill--ok' : 'pill--info'}">${e(a.status || 'assigned')}</span></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        ` : '<p class="hint">No reviewers assigned yet. Click "+ Assign Reviewer" to select a reviewer.</p>'}
      </div>
    `;

    // Stage 3: Track Chair Editorial Recommendation
    const prevRec = s.trackChairRecommendation || (s.trackChairRecommendations || []).at(-1);
    const stage3Panel = `
      <div class="panel panel--action" style="border-left:4px solid var(--green);">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.75rem;flex-wrap:wrap;gap:0.5rem;">
          <h3 style="margin:0;">Stage 3: Track Chair Editorial Recommendation</h3>
          ${prevRec ? `<span class="pill pill--ok">Submitted: ${e(prevRec.recommendation)}</span>` : '<span class="pill pill--info">Pending Recommendation</span>'}
        </div>
        ${prevRec ? `
          <div class="notice notice--ok small" style="margin-bottom:0.75rem;">
            <strong>Recommendation on File:</strong> ${e(prevRec.recommendation)}
            ${prevRec.internalComments ? `<br><strong>Committee Note:</strong> ${e(prevRec.internalComments)}` : ''}
            ${prevRec.authorComments ? `<br><strong>Author Comments:</strong> ${e(prevRec.authorComments)}` : ''}
          </div>
        ` : ''}
        <div class="form-row">
          <div class="field">
            <label for="tcRecSelect">Overall Recommendation <span class="req">*</span></label>
            <select id="tcRecSelect">
              <option value="">Select recommendation...</option>
              <option value="Accept"${prevRec?.recommendation === 'Accept' ? ' selected' : ''}>Accept</option>
              <option value="Minor revision"${prevRec?.recommendation === 'Minor revision' ? ' selected' : ''}>Minor Revision</option>
              <option value="Major revision"${prevRec?.recommendation === 'Major revision' ? ' selected' : ''}>Major Revision</option>
              <option value="Reject"${prevRec?.recommendation === 'Reject' ? ' selected' : ''}>Reject</option>
            </select>
          </div>
        </div>
        <div class="field" style="margin-top:0.5rem;">
          <label for="tcInternalComments">Internal Comments for Conference Chair &amp; Committee</label>
          <textarea id="tcInternalComments" rows="2" placeholder="Confidential rationale for your recommendation...">${e(prevRec?.internalComments || '')}</textarea>
        </div>
        <div class="field" style="margin-top:0.5rem;">
          <label for="tcAuthorComments">Editorial Comments for Authors</label>
          <textarea id="tcAuthorComments" rows="2" placeholder="Summary notes that will be shared with the authors...">${e(prevRec?.authorComments || '')}</textarea>
        </div>
        <div class="btn-row" style="margin-top:0.75rem;">
          <button class="btn btn--primary btn--sm" type="button" id="btnTcSubmitRec">Submit Editorial Recommendation</button>
        </div>
      </div>
    `;

    // Submitted Peer Reviews (if any)
    const reviewsHtml = (s.reviews && s.reviews.length > 0) ? `
      <div class="panel">
        <h3>Submitted Peer Reviews (${s.reviews.length})</h3>
        ${s.reviews.map(r => `
          <div class="card card--flat" style="padding:1rem;margin-bottom:0.75rem;background:var(--tint);">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.5rem;flex-wrap:wrap;gap:0.5rem;">
              <strong>Reviewer ${e(r.slot || '')} (${e(r.reviewer)}) &middot; Round ${r.round || 1}</strong>
              <div style="display:flex;align-items:center;gap:0.4rem;">
                ${r.approved ? '<span class="pill pill--ok small">Remarks Approved</span>' : '<span class="pill pill--warn small">Pending Moderation</span>'}
                <span class="pill pill--ok small">Avg: ${r.average}</span>
              </div>
            </div>
            <div class="scores" style="display:flex;flex-wrap:wrap;gap:0.4rem;margin-bottom:0.5rem;">
              ${(meta?.criteria || []).map(c => `<span style="background:#fff;padding:0.2rem 0.5rem;border-radius:4px;font-size:0.75rem;">${e(c.label)}: <strong>${r.scores?.[c.key] ?? '—'}</strong></span>`).join('')}
            </div>
            <p style="margin:0.25rem 0;"><strong>Recommendation:</strong> ${e(r.recommendation)}</p>
            ${r.comments ? `<p class="small" style="white-space:pre-line;margin:0.25rem 0;"><strong>Author Comments:</strong> ${e(r.comments)}</p>` : ''}
            ${r.originalRemarks && (r.editedRemarks || r.moderatedAt) ? `
              <details style="margin:0.4rem 0;">
                <summary class="small muted" style="cursor:pointer;font-weight:600;">View Original Remarks</summary>
                <div style="background:#fff;padding:0.5rem;border:1px solid var(--line);border-radius:4px;margin-top:0.25rem;">
                  <p class="small" style="white-space:pre-line;margin:0;">${e(r.originalRemarks.comments || '')}</p>
                  ${r.originalRemarks.strengths ? `<p class="small" style="margin:0.25rem 0 0;"><strong>Strengths:</strong> ${e(r.originalRemarks.strengths)}</p>` : ''}
                  ${r.originalRemarks.weaknesses ? `<p class="small" style="margin:0.25rem 0 0;"><strong>Weaknesses:</strong> ${e(r.originalRemarks.weaknesses)}</p>` : ''}
                </div>
              </details>
            ` : ''}
            <div style="margin-top:0.5rem;padding:0.5rem;background:#fff;border-radius:4px;border:1px solid var(--line);">
              <label class="small"><strong>Track Chair Moderated Remarks for Author:</strong></label>
              <textarea class="form-input tc-mod-comments" rows="2" data-reviewer="${e(r.reviewer)}" data-round="${r.round ?? 1}" style="width:100%;box-sizing:border-box;margin-top:0.25rem;">${e(r.editedRemarks?.comments || r.comments || '')}</textarea>
              <div class="btn-row" style="margin-top:0.4rem;">
                <button class="btn btn--ok btn--sm btn-approve-remarks" data-sub-id="${e(s.id)}" data-reviewer="${e(r.reviewer)}" data-round="${r.round ?? 1}" type="button">Approve Remarks</button>
              </div>
            </div>
            ${r.confidential ? `<div class="notice notice--warn small" style="margin-top:0.4rem;"><strong>Confidential Note:</strong> ${e(r.confidential)}</div>` : ''}
          </div>
        `).join('')}
      </div>
    ` : '';

    const cameraReadyPanel = (s.status === 'camera_ready_track_check' || s.status === 'camera_ready_check') ? `
      <div class="panel panel--action" style="border-left:4px solid var(--blue);">
        <h3 style="margin-top:0;">Stage 4: Camera-Ready Track Verification</h3>
        <p class="small muted">Verify formatting, layout guidelines, and metadata compliance before forwarding to Admin for final proceedings confirmation.</p>
        <div class="field">
          <label for="tcCameraComments">Verification Note / Corrections Instructions</label>
          <textarea id="tcCameraComments" class="form-input" rows="2" placeholder="Layout verified, ready for proceedings (or list required corrections)..." style="width:100%;box-sizing:border-box;"></textarea>
        </div>
        <div class="btn-row" style="margin-top:0.5rem;">
          <button class="btn btn--ok btn--sm" type="button" id="btnTcApproveCamera">Approve &amp; Forward to Admin</button>
          <button class="btn btn--danger btn--sm" type="button" id="btnTcRejectCamera">Request Corrections</button>
        </div>
      </div>
    ` : '';

    // Distinct Dual-Format Document Downloads Box (Word .docx + PDF .pdf side-by-side)
    const documentsBox = `
      <div class="panel" style="background:#f8fafc;border:1px solid #cbd5e1;">
        <h3 style="margin-top:0;">Manuscript Documents &amp; Dual Downloads</h3>
        <div style="display:flex;flex-direction:column;gap:0.75rem;">
          <div style="display:flex;justify-content:space-between;align-items:center;padding:0.5rem 0.75rem;background:#fff;border-radius:6px;border:1px solid var(--line);flex-wrap:wrap;gap:0.5rem;">
            <div>
              <strong>Stage 1: Initial Submission Document</strong>
              <span class="muted small" style="display:block;">${(initialDocx || initialPdf) ? `${e((initialDocx || initialPdf).originalName || (initialDocx || initialPdf).storedName)} &middot; ${formatSize((initialDocx || initialPdf).size || 0)}` : 'No initial file'}</span>
            </div>
            <div style="display:flex;gap:0.4rem;flex-wrap:wrap;">
              ${initialDocx ? `<a href="${fileUrl(initialDocx)}" class="btn btn--primary btn--sm" target="_blank">Word (.docx)</a>` : ''}
              ${initialPdf ? `<a href="${fileUrl(initialPdf)}" class="btn btn--ghost btn--sm" target="_blank">PDF (.pdf)</a>` : ''}
              ${(!initialDocx && !initialPdf) ? '<span class="muted small">Not available</span>' : ''}
            </div>
          </div>

          <div style="display:flex;justify-content:space-between;align-items:center;padding:0.5rem 0.75rem;background:#fff;border-radius:6px;border:1px solid var(--line);flex-wrap:wrap;gap:0.5rem;">
            <div>
              <strong>Stage 2: Full Paper Manuscript</strong>
              <span class="muted small" style="display:block;">${(fullPaperPdf || fullPaperDocx) ? `Round ${(fullPaperPdf || fullPaperDocx).round || 1} &middot; ${[fullPaperDocx ? 'Word (.docx)' : '', fullPaperPdf ? 'PDF (.pdf)' : ''].filter(Boolean).join(' & ')}` : 'Awaiting author full paper upload'}</span>
            </div>
            <div style="display:flex;gap:0.4rem;flex-wrap:wrap;">
              ${fullPaperDocx ? `<a href="${fileUrl(fullPaperDocx)}" class="btn btn--warm btn--sm" target="_blank">Word (.docx)</a>` : ''}
              ${fullPaperPdf ? `<a href="${fileUrl(fullPaperPdf)}" class="btn btn--primary btn--sm" target="_blank">PDF (.pdf)</a>` : ''}
              ${(!fullPaperDocx && !fullPaperPdf) ? '<span class="pill pill--warn small">Awaiting Upload</span>' : ''}
            </div>
          </div>

          ${(finalDocx || finalPdf) ? `
            <div style="display:flex;justify-content:space-between;align-items:center;padding:0.5rem 0.75rem;background:#fff;border-radius:6px;border:1px solid var(--line);flex-wrap:wrap;gap:0.5rem;">
              <div>
                <strong>Stage 3: Camera-Ready Package</strong>
                <span class="muted small" style="display:block;">Final formatted Word and PDF manuscripts</span>
              </div>
              <div style="display:flex;gap:0.4rem;flex-wrap:wrap;">
                ${finalDocx ? `<a href="${fileUrl(finalDocx)}" class="btn btn--warm btn--sm" target="_blank">Final Word (.docx)</a>` : ''}
                ${finalPdf ? `<a href="${fileUrl(finalPdf)}" class="btn btn--primary btn--sm" target="_blank">Final PDF (.pdf)</a>` : ''}
              </div>
            </div>
          ` : ''}

          <div style="display:flex;justify-content:space-between;align-items:center;padding:0.5rem 0.75rem;background:#fff;border-radius:6px;border:1px solid var(--line);flex-wrap:wrap;gap:0.5rem;">
            <div>
              <strong>Double-Blind Review Copy (Anonymized)</strong>
              <span class="muted small" style="display:block;">Official generated PDF with author identities and affiliations redacted</span>
            </div>
            <a href="/api/staff/submissions/${encodeURIComponent(s.id)}/blind-pdf" class="btn btn--ghost btn--sm" target="_blank">Download Blind PDF</a>
          </div>

          ${responseFile ? `
            <div style="display:flex;justify-content:space-between;align-items:center;padding:0.5rem 0.75rem;background:#fff;border-radius:6px;border:1px solid var(--line);flex-wrap:wrap;gap:0.5rem;">
              <div>
                <strong>Author Response to Reviewers</strong>
                <span class="muted small" style="display:block;">${e(responseFile.originalName || responseFile.storedName)}</span>
              </div>
              <a href="${fileUrl(responseFile)}" class="btn btn--ghost btn--sm" target="_blank">Download Response</a>
            </div>
          ` : ''}
        </div>
      </div>
    `;

    const canRemindInDrawer = !['confirmed', 'rejected', 'abstract_declined'].includes(s.status);
    const tcReminders = Array.isArray(s.reminders) ? s.reminders : [];
    const remindersBox = tcReminders.length ? `
      <div class="panel">
        <h3>Author Reminders Sent (${tcReminders.length})</h3>
        <div style="display:flex;flex-direction:column;gap:0.5rem;">
          ${tcReminders.slice().reverse().map(r => `
            <div class="card card--flat" style="padding:0.6rem 0.85rem;background:var(--tint);border-radius:6px;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;">
                <strong class="small">${e(r.senderName || r.sender)} (${e((r.senderRole || '').replace('_', ' '))}) &rarr; ${e(r.recipientName || r.recipient || 'Author')}</strong>
                <div style="display:flex;align-items:center;gap:0.4rem;">
                  <span class="pill small ${r.emailSent ? 'pill--ok' : 'pill--warn'}">${r.emailSent ? 'Email Sent' : 'Email Not Sent'}</span>
                  <time class="muted small">${formatDate(r.sentAt, true)}</time>
                </div>
              </div>
              <p class="small" style="margin:0.25rem 0 0;white-space:pre-line;">${r.note ? e(r.note) : '<span class="muted">Standard reminder (no custom note)</span>'}</p>
            </div>`).join('')}
        </div>
      </div>
    ` : '';

    document.getElementById('drawerBody').innerHTML = `
      <div class="btn-row" style="margin:0;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.5rem;">
        <div style="display:flex;gap:0.4rem;flex-wrap:wrap;align-items:center;">
          ${pill(s.label || s.status, s.tone || '')}
          <span class="pill pill--info">${e(s.theme || '')}</span>
        </div>
        ${canRemindInDrawer ? `<button type="button" class="btn btn--warm btn--sm" id="btnTcDrawerReminder">Send Reminder</button>` : ''}
      </div>
      <div id="drawerNotice" class="notice" role="alert" hidden style="margin-top:0.75rem;"></div>

      ${documentsBox}
      ${stage1Panel}
      ${stage2Panel}
      ${stage3Panel}
      ${reviewsHtml}
      ${cameraReadyPanel}
      ${remindersBox}

      <div class="panel">
        <h3>Abstract</h3>
        <p style="white-space:pre-line">${e(s.abstract || '')}</p>
        <p class="small"><strong>Keywords:</strong> ${(s.keywords || []).map(e).join('; ')}</p>
      </div>

      <div class="panel">
        <h3>Submission Metadata</h3>
        <dl class="kv">
          <dt>Authors</dt><dd style="white-space:pre-line">${e(s.authors || '')}</dd>
          <dt>Contact</dt><dd>${e(s.contact?.name || '')} &middot; <a href="mailto:${e(s.contact?.email || '')}">${e(s.contact?.email || '')}</a></dd>
          <dt>Track</dt><dd>${e(s.theme || '')}</dd>
          <dt>Type &amp; Format</dt><dd>${e(s.paperType || '')} &middot; ${e(s.format || '')}, ${e((s.mode || '').toLowerCase())}</dd>
          <dt>Submitted</dt><dd>${formatDate(s.createdAt, true)}</dd>
        </dl>
      </div>

      <div class="panel">
        <h3>Timeline &amp; Audit Log</h3>
        <ol class="history">${(s.history || []).slice().reverse().map(h => `<li><time>${formatDate(h.at, true)}</time>${e(h.text)}${h.note ? `<blockquote>${e(h.note)}</blockquote>` : ''}</li>`).join('')}</ol>
      </div>
    `;

    // Hook up Track Chair actions
    document.getElementById('btnTcRequestFullPaper')?.addEventListener('click', async () => {
      const notes = document.getElementById('tcScreeningNotes').value.trim();
      const nBox = document.getElementById('drawerNotice');
      const fullDue = fmtMetaDate(meta?.dates?.fullPaperDeadline, '31 January 2027');
      try {
        const updated = await api(`/api/staff/submissions/${encodeURIComponent(s.id)}/request-full-paper`, {
          method: 'POST',
          body: { comments: notes, deadline: fullDue }
        });
        items = items.map(x => (x.id === updated.id ? updated : x));
        renderTrackChairRows();
        openTrackChairDrawer(updated.id);
        nBox.className = 'notice notice--ok';
        nBox.textContent = 'Full paper requested successfully. Author has been notified.';
        nBox.hidden = false;
      } catch (err) {
        nBox.className = 'notice notice--bad';
        nBox.textContent = err.message;
        nBox.hidden = false;
      }
    });

    document.getElementById('btnTcRequestRevision')?.addEventListener('click', async () => {
      const notes = document.getElementById('tcScreeningNotes').value.trim();
      const nBox = document.getElementById('drawerNotice');
      if (!notes) {
        nBox.className = 'notice notice--bad';
        nBox.textContent = 'Please provide comments explaining what needs revision in the abstract.';
        nBox.hidden = false;
        document.getElementById('tcScreeningNotes')?.focus();
        return;
      }
      try {
        const updated = await api(`/api/staff/submissions/${encodeURIComponent(s.id)}/screen-abstract`, {
          method: 'POST',
          body: { action: 'revision', comments: notes }
        });
        items = items.map(x => (x.id === updated.id ? updated : x));
        renderTrackChairRows();
        openTrackChairDrawer(updated.id);
        nBox.className = 'notice notice--ok';
        nBox.textContent = 'Revision requested from author.';
        nBox.hidden = false;
      } catch (err) {
        nBox.className = 'notice notice--bad';
        nBox.textContent = err.message;
        nBox.hidden = false;
      }
    });

    document.getElementById('btnTcDeclineAbstract')?.addEventListener('click', async () => {
      const notes = document.getElementById('tcScreeningNotes').value.trim();
      if (!confirm('Are you sure you want to decline this abstract? The author will be notified.')) return;
      const nBox = document.getElementById('drawerNotice');
      try {
        const updated = await api(`/api/staff/submissions/${encodeURIComponent(s.id)}/screen-abstract`, {
          method: 'POST',
          body: { action: 'reject', comments: notes }
        });
        items = items.map(x => (x.id === updated.id ? updated : x));
        renderTrackChairRows();
        openTrackChairDrawer(updated.id);
        nBox.className = 'notice notice--ok';
        nBox.textContent = 'Abstract declined.';
        nBox.hidden = false;
      } catch (err) {
        nBox.className = 'notice notice--bad';
        nBox.textContent = err.message;
        nBox.hidden = false;
      }
    });

    document.getElementById('btnTcAssignMore')?.addEventListener('click', () => {
      openTrackChairAssignModal(s.id);
    });

    document.getElementById('btnTcDrawerReminder')?.addEventListener('click', () => {
      openReminderModal(s.id);
    });

    document.getElementById('btnTcSubmitRec')?.addEventListener('click', async () => {
      const rec = document.getElementById('tcRecSelect').value;
      const internalComments = document.getElementById('tcInternalComments').value.trim();
      const authorComments = document.getElementById('tcAuthorComments').value.trim();
      const nBox = document.getElementById('drawerNotice');

      if (!rec) {
        nBox.className = 'notice notice--bad';
        nBox.textContent = 'Please select an overall recommendation.';
        nBox.hidden = false;
        document.getElementById('tcRecSelect')?.focus();
        return;
      }

      try {
        const updated = await api(`/api/staff/submissions/${encodeURIComponent(s.id)}/track-chair-recommendation`, {
          method: 'POST',
          body: { recommendation: rec, internalComments, authorComments }
        });
        items = items.map(x => (x.id === updated.id ? updated : x));
        renderTrackChairRows();
        openTrackChairDrawer(updated.id);
        nBox.className = 'notice notice--ok';
        nBox.textContent = 'Editorial recommendation submitted to conference committee.';
        nBox.hidden = false;
      } catch (err) {
        nBox.className = 'notice notice--bad';
        nBox.textContent = err.message;
        nBox.hidden = false;
      }
    });

    // Moderate / Approve Remarks
    document.querySelectorAll('.btn-approve-remarks').forEach(btn => {
      btn.addEventListener('click', async () => {
        const subId = btn.dataset.subId;
        const revUser = btn.dataset.reviewer;
        const round = btn.dataset.round;
        const textarea = document.querySelector(`.tc-mod-comments[data-reviewer="${revUser}"][data-round="${round}"]`) || document.querySelector(`.tc-mod-comments[data-reviewer="${revUser}"]`);
        const comments = textarea ? textarea.value.trim() : '';
        const nBox = document.getElementById('drawerNotice');
        try {
          await api(`/api/staff/submissions/${encodeURIComponent(subId)}/reviews/${encodeURIComponent(revUser)}/remarks`, {
            method: 'POST',
            body: { comments, approved: true, round: round !== undefined ? Number(round) : undefined }
          });
          const updatedSub = await api(`/api/staff/submissions/${encodeURIComponent(subId)}`);
          items = items.map(x => (x.id === updatedSub.id ? updatedSub : x));
          renderTrackChairRows();
          openTrackChairDrawer(updatedSub.id);
          nBox.className = 'notice notice--ok';
          nBox.textContent = `Remarks for reviewer ${revUser} approved.`;
          nBox.hidden = false;
        } catch (err) {
          nBox.className = 'notice notice--bad';
          nBox.textContent = err.message;
          nBox.hidden = false;
        }
      });
    });

    // Camera-ready track verification actions
    document.getElementById('btnTcApproveCamera')?.addEventListener('click', async () => {
      const comments = document.getElementById('tcCameraComments').value.trim();
      const nBox = document.getElementById('drawerNotice');
      try {
        const updated = await api(`/api/staff/submissions/${encodeURIComponent(s.id)}/camera-ready-track`, {
          method: 'POST',
          body: { action: 'approve', comments }
        });
        items = items.map(x => (x.id === updated.id ? updated : x));
        renderTrackChairRows();
        openTrackChairDrawer(updated.id);
        nBox.className = 'notice notice--ok';
        nBox.textContent = 'Camera-ready files verified and forwarded to Admin.';
        nBox.hidden = false;
      } catch (err) {
        nBox.className = 'notice notice--bad';
        nBox.textContent = err.message;
        nBox.hidden = false;
      }
    });

    document.getElementById('btnTcRejectCamera')?.addEventListener('click', async () => {
      const comments = document.getElementById('tcCameraComments').value.trim();
      const nBox = document.getElementById('drawerNotice');
      try {
        const updated = await api(`/api/staff/submissions/${encodeURIComponent(s.id)}/camera-ready-track`, {
          method: 'POST',
          body: { action: 'request_corrections', comments }
        });
        items = items.map(x => (x.id === updated.id ? updated : x));
        renderTrackChairRows();
        openTrackChairDrawer(updated.id);
        nBox.className = 'notice notice--ok';
        nBox.textContent = 'Corrections requested from author.';
        nBox.hidden = false;
      } catch (err) {
        nBox.className = 'notice notice--bad';
        nBox.textContent = err.message;
        nBox.hidden = false;
      }
    });

    if (!drawer.open) drawer.showModal();
  }

  function normalizeTrackNameClient(raw) {
    return String(raw || '')
      .replace(/^track\s*\d+[\.\:\-\)]?\s*/i, '')
      .replace(/^\d+[\.\:\-\)]?\s*/, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function clientTracksMatch(a, b) {
    const na = normalizeTrackNameClient(a);
    const nb = normalizeTrackNameClient(b);
    if (!na || !nb) return false;
    if (na === nb) return true;
    return na.length >= 6 && nb.length >= 6 && (na.includes(nb) || nb.includes(na));
  }

  async function openTrackChairAssignModal(id) {
    currentAssignSubId = id;
    document.getElementById('assignModalSubId').textContent = id;
    const assignNotice = document.getElementById('assignNotice');
    assignNotice.hidden = true;

    const assignForm = document.getElementById('assignReviewerForm');
    if (assignForm) {
      assignForm.reset();
      clearFieldErrors(assignForm);
    }
    const instrInput = document.getElementById('assignInstructions');
    if (instrInput) instrInput.value = '';
    const deadlineInput = document.getElementById('assignDeadline');
    if (deadlineInput) deadlineInput.value = meta?.dates?.paperDecisions || '2027-02-14';
    const targetSub = items.find(x => x.id === id);
    const subStatus = targetSub?.status || '';
    const isAbstractReview = subStatus === 'abstract_review';
    const isFormalEligible = FORMAL_REVIEW_ELIGIBLE_STATUSES.includes(subStatus);
    const isClosedOrConfirmed = ['confirmed', 'rejected', 'abstract_declined'].includes(subStatus);
    const screeningRadio = document.querySelector('input[name="assignWorkType"][value="screening_only"]');
    const formalRadio = document.querySelector('input[name="assignWorkType"][value="formal_review"]');
    const confirmBtn = document.getElementById('btnConfirmAssignment');
    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.textContent = 'Confirm Assignment';
    }
    if (isAbstractReview) {
      if (screeningRadio) { screeningRadio.disabled = false; screeningRadio.checked = true; }
      if (formalRadio) { formalRadio.checked = false; formalRadio.disabled = true; }
      assignNotice.className = 'notice notice--info';
      assignNotice.textContent = 'This paper is in Abstract Review. Only Screening Only assignments are available until the abstract is approved or a full paper is requested.';
      assignNotice.hidden = false;
    } else if (!isFormalEligible) {
      if (formalRadio) { formalRadio.checked = false; formalRadio.disabled = true; }
      if (isClosedOrConfirmed) {
        if (screeningRadio) { screeningRadio.checked = false; screeningRadio.disabled = true; }
        if (confirmBtn) confirmBtn.disabled = true;
        assignNotice.className = 'notice notice--warn';
        assignNotice.textContent = 'Reviewer assignments are closed because this submission is declined, rejected, or confirmed for proceedings.';
      } else {
        if (screeningRadio) { screeningRadio.disabled = false; screeningRadio.checked = true; }
        assignNotice.className = 'notice notice--warn';
        assignNotice.textContent = 'Formal Review assignments are disabled because this paper has already moved past peer review.';
      }
      assignNotice.hidden = false;
    } else {
      if (screeningRadio) screeningRadio.disabled = false;
      if (formalRadio) { formalRadio.disabled = false; formalRadio.checked = true; }
    }

    // Load available reviewers strictly scoped to the Track Chair's & submission's track
    const revSelect = document.getElementById('assignReviewerSelect');
    try {
      const endpoint = me?.role === 'track_chair'
        ? `/api/staff/reviewers?submissionId=${encodeURIComponent(id)}`
        : '/api/staff/reviewers';
      const revs = await api(endpoint);
      const chairTracks = me?.tracks || (me?.track ? [me.track] : []);
      const filteredRevs = me?.role === 'track_chair'
        ? revs.filter(r => {
            const rTracks = Array.isArray(r.tracks) && r.tracks.length ? r.tracks : (r.track ? [r.track] : []);
            const matchesChair = rTracks.some(rt => chairTracks.some(ct => clientTracksMatch(rt, ct)));
            const matchesSub = !targetSub?.theme || rTracks.some(rt => clientTracksMatch(rt, targetSub.theme));
            return matchesChair && matchesSub;
          })
        : revs;

      if (!filteredRevs.length) {
        revSelect.innerHTML = '<option value="">-- No reviewers assigned to your track --</option>';
        if (confirmBtn) confirmBtn.disabled = true;
        assignNotice.className = 'notice notice--warn';
        assignNotice.textContent = 'No reviewers are currently assigned to this track yet. Click "+ Add Reviewer" in the toolbar to add a reviewer to your track.';
        assignNotice.hidden = false;
      } else {
        revSelect.innerHTML = '<option value="">-- Choose Reviewer --</option>' + filteredRevs.map(r => {
          const uName = typeof r === 'string' ? r : r.username;
          const isAssigned = (targetSub?.reviewers || []).includes(uName) || (targetSub?.reviewerAssignments || []).some(a => a.reviewerUsername === uName);
          const wl = r.workload ? ` [Assigned: ${r.workload.assignedCount}, Completed: ${r.workload.completedReviews}]` : '';
          const flag = isAssigned ? ' (Already Assigned)' : '';
          const disp = typeof r === 'string' ? r : `${r.name || r.username} (${r.username})${r.track ? ' – ' + r.track : ''}${wl}${flag}`;
          return `<option value="${e(uName)}"${isAssigned ? ' disabled' : ''}>${e(disp)}</option>`;
        }).join('');
      }
    } catch (err) {
      revSelect.innerHTML = '<option value="">No reviewers available</option>';
      if (confirmBtn) confirmBtn.disabled = true;
      assignNotice.className = 'notice notice--bad';
      assignNotice.textContent = err?.message || 'Unable to load reviewers for this track.';
      assignNotice.hidden = false;
    }

    assignReviewerModal.showModal();
  }

  function setupTrackChairAssignModal() {
    document.getElementById('assignReviewerForm')?.addEventListener('submit', async event => {
      event.preventDefault();
      clearFieldErrors(event.currentTarget);
      const nBox = document.getElementById('assignNotice');
      const submitBtn = document.getElementById('btnConfirmAssignment');
      nBox.hidden = true;
      const reviewerUsername = document.getElementById('assignReviewerSelect').value;
      const workType = document.querySelector('input[name="assignWorkType"]:checked')?.value || 'formal_review';
      const deadline = document.getElementById('assignDeadline').value;
      const instructions = document.getElementById('assignInstructions').value.trim();

      if (!reviewerUsername) {
        showFieldError('assignReviewerSelect', 'Please select a reviewer.');
        nBox.className = 'notice notice--bad';
        nBox.textContent = 'Please select a reviewer.';
        nBox.hidden = false;
        return;
      }

      const targetSub = items.find(x => x.id === currentAssignSubId);
      if (workType === 'formal_review' && targetSub && !FORMAL_REVIEW_ELIGIBLE_STATUSES.includes(targetSub.status)) {
        nBox.className = 'notice notice--bad';
        nBox.textContent = targetSub.status === 'abstract_review'
          ? 'Formal reviewers cannot be assigned while the paper is in Abstract Review. Select Screening Only or approve the abstract first.'
          : 'Formal reviewers can only be assigned while the paper is under review, awaiting full paper, or awaiting revision.';
        nBox.hidden = false;
        return;
      }

      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Assigning...';
      }

      try {
        await api(`/api/staff/submissions/${encodeURIComponent(currentAssignSubId)}/assign-reviewer`, {
          method: 'POST',
          body: { reviewerUsername, workType, deadline, instructions }
        });
        assignReviewerModal.close();
        document.getElementById('assignReviewerForm')?.reset();
        const instrEl = document.getElementById('assignInstructions');
        if (instrEl) instrEl.value = '';
        showToast(`Reviewer ${reviewerUsername} assigned successfully.`, 'ok');
        if (me.role === 'track_chair') {
          items = await api('/api/staff/track-chair/submissions');
          renderTrackChairRows();
          if (drawer.open) openTrackChairDrawer(currentAssignSubId);
        } else {
          load();
        }
      } catch (err) {
        nBox.className = 'notice notice--bad';
        nBox.textContent = err.message;
        nBox.hidden = false;
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Confirm Assignment';
        }
      }
    });
  }

  function openTcAddReviewerModal() {
    if (!tcAddReviewerModal) return;
    const form = document.getElementById('tcAddReviewerForm');
    if (form) {
      form.reset();
      clearFieldErrors(form);
    }
    const nBox = document.getElementById('tcAddReviewerNotice');
    if (nBox) {
      nBox.hidden = true;
      nBox.textContent = '';
    }
    const chairTracks = me?.tracks || (me?.track ? [me.track] : []);
    const trackSelect = document.getElementById('tcRevTrackSelect');
    if (trackSelect) {
      if (chairTracks.length) {
        trackSelect.innerHTML = chairTracks.map((t, idx) => `<option value="${e(t)}"${idx === 0 ? ' selected' : ''}>${e(t)}</option>`).join('');
      } else {
        trackSelect.innerHTML = '<option value="">No track assigned to your account</option>';
      }
    }
    const submitBtn = document.getElementById('btnConfirmTcAddReviewer');
    if (submitBtn) {
      submitBtn.disabled = chairTracks.length === 0 && me?.role === 'track_chair';
      submitBtn.textContent = 'Create & Add Reviewer';
    }
    if (!chairTracks.length && me?.role === 'track_chair' && nBox) {
      nBox.className = 'notice notice--bad';
      nBox.textContent = 'Your Track Chair account has no assigned track. Contact an administrator.';
      nBox.hidden = false;
    }
    tcAddReviewerModal.showModal();
  }

  async function renderTcReviewersListBody() {
    const body = document.getElementById('tcReviewersListBody');
    const metaEl = document.getElementById('tcReviewersListMeta');
    const chairTracks = me?.tracks || (me?.track ? [me.track] : []);
    if (metaEl) {
      metaEl.textContent = chairTracks.length
        ? `Showing reviewers assigned to: ${chairTracks.join(', ')}`
        : 'Showing reviewers in your track.';
    }
    if (!body) return;
    body.innerHTML = '<p class="muted small">Loading track reviewers...</p>';

    try {
      const list = await api('/api/staff/reviewers');
      const scoped = me?.role === 'track_chair'
        ? list.filter(r => {
            const rTracks = Array.isArray(r.tracks) && r.tracks.length ? r.tracks : (r.track ? [r.track] : []);
            return rTracks.some(rt => chairTracks.some(ct => clientTracksMatch(rt, ct)));
          })
        : list;

      if (!scoped.length) {
        body.innerHTML = '<div class="notice notice--warn small">No reviewers are currently registered for your track. Click "+ Add Reviewer" below to add one.</div>';
        return;
      }

      body.innerHTML = scoped.map(r => `
        <div class="card card--flat" style="padding:0.75rem 0.9rem;background:var(--tint);border-radius:8px;display:flex;justify-content:space-between;align-items:center;gap:0.75rem;flex-wrap:wrap;">
          <div>
            <strong>${e(r.name || r.username)}</strong> <code class="small">@${e(r.username)}</code>
            <div class="muted small">${e([r.affiliation, r.department].filter(Boolean).join(' · ') || 'No affiliation listed')}</div>
            <div style="margin-top:0.25rem;display:flex;gap:0.35rem;flex-wrap:wrap;">
              ${(Array.isArray(r.tracks) && r.tracks.length ? r.tracks : (r.track ? [r.track] : [])).map(t => `<span class="pill pill--info small">${e(t)}</span>`).join('')}
            </div>
          </div>
          <div style="text-align:right;" class="small muted">
            <div>Assigned: <strong>${r.workload?.assignedCount ?? 0}</strong></div>
            <div>Completed: <strong>${r.workload?.completedReviews ?? 0}</strong></div>
          </div>
        </div>
      `).join('');
    } catch (err) {
      body.innerHTML = `<div class="notice notice--bad small">${e(err?.message || 'Unable to load track reviewers.')}</div>`;
    }
  }

  async function openTcReviewersListModal() {
    if (!tcReviewersListModal) return;
    tcReviewersListModal.showModal();
    await renderTcReviewersListBody();
  }

  function setupTcReviewerModals() {
    document.getElementById('btnTcListToAddReviewer')?.addEventListener('click', () => {
      tcReviewersListModal?.close();
      openTcAddReviewerModal();
    });

    const form = document.getElementById('tcAddReviewerForm');
    if (!form) return;

    form.addEventListener('submit', async event => {
      event.preventDefault();
      clearFieldErrors(form);
      const nBox = document.getElementById('tcAddReviewerNotice');
      const submitBtn = document.getElementById('btnConfirmTcAddReviewer');
      if (nBox) nBox.hidden = true;

      const track = (document.getElementById('tcRevTrackSelect')?.value || '').trim();
      const name = (document.getElementById('tcRevName')?.value || '').trim();
      const username = (document.getElementById('tcRevUsername')?.value || '').trim().toLowerCase();
      const email = (document.getElementById('tcRevEmail')?.value || '').trim().toLowerCase();
      const password = String(document.getElementById('tcRevPassword')?.value || '');
      const affiliation = (document.getElementById('tcRevAffiliation')?.value || '').trim();
      const department = (document.getElementById('tcRevDepartment')?.value || '').trim();
      const scholarUrl = (document.getElementById('tcRevScholarUrl')?.value || '').trim();

      let hasError = false;
      if (!track && me?.role === 'track_chair') {
        showFieldError('tcRevTrackSelect', 'Track is required.');
        hasError = true;
      }
      if (!name) {
        showFieldError('tcRevName', 'Full name is required.');
        hasError = true;
      }
      if (!username || username.length < 3) {
        showFieldError('tcRevUsername', 'Username must be at least 3 characters.');
        hasError = true;
      }
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        showFieldError('tcRevEmail', 'Valid email address is required.');
        hasError = true;
      }
      if (password.length < 6) {
        showFieldError('tcRevPassword', 'Password must be at least 6 characters.');
        hasError = true;
      }
      if (hasError) return;

      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Creating...';
      }

      try {
        const res = await api('/api/staff/track-chair/reviewers', {
          method: 'POST',
          body: {
            track,
            tracks: track ? [track] : [],
            name,
            username,
            email,
            password,
            affiliation,
            department,
            scholarUrl
          }
        });
        tcAddReviewerModal?.close();
        form.reset();
        const revLabel = res?.reviewer?.name || username;
        showToast(`Reviewer "${revLabel}" added to your track.`, 'ok');
        if (tcReviewersListModal?.open) {
          await renderTcReviewersListBody();
        }
      } catch (err) {
        if (nBox) {
          nBox.className = 'notice notice--bad';
          nBox.textContent = err?.message || 'Unable to add reviewer.';
          nBox.hidden = false;
        } else {
          showToast(err?.message || 'Unable to add reviewer.', 'bad');
        }
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Create & Add Reviewer';
        }
      }
    });
  }

  // ========================================================
  // SHARED REMINDER MODAL (TRACK CHAIR & REVIEWER)
  // ========================================================
  let currentReminderRequestId = '';
  let reminderSubmitting = false;

  function populateReminderModalForSubmission(targetSubId) {
    const cleanId = String(targetSubId || '').trim();
    const record = cleanId
      ? items.find(x => x.id === cleanId || x.submissionId === cleanId)
      : null;
    const isReviewerRole = me?.role === 'reviewer';
    const statusVal = isReviewerRole ? record?.submissionStatus : record?.status;
    const isTerminalOrClosed = !cleanId || ['confirmed', 'rejected', 'abstract_declined'].includes(statusVal) || (isReviewerRole && record?.status === 'declined');

    document.getElementById('reminderModalSubId').textContent = cleanId || 'Select Paper';
    document.getElementById('reminderSubId').value = cleanId;
    const title = record?.title || record?.submission?.title || '';
    document.getElementById('reminderPaperTitle').textContent = title ? `Paper: "${title}"` : '';

    const hintEl = document.getElementById('reminderHint');
    if (hintEl) {
      if (!cleanId) {
        hintEl.textContent = 'No active track paper is available for sending reminders right now.';
      } else if (isReviewerRole) {
        hintEl.textContent = 'The reminder will be delivered to the corresponding author via portal notification and email while preserving strict double-blind confidentiality.';
      } else {
        const authorInfo = [record?.contact?.name, record?.contact?.email].filter(Boolean).join(' · ');
        hintEl.textContent = authorInfo
          ? `Recipient: ${authorInfo} (via portal notification and email).`
          : 'The reminder will be sent to the corresponding author via portal notification and email.';
      }
    }

    const nBox = document.getElementById('reminderNotice');
    if (nBox) {
      if (cleanId && isTerminalOrClosed) {
        nBox.className = 'notice notice--warn';
        nBox.textContent = 'Reminders cannot be sent for closed, declined, or confirmed submissions.';
        nBox.hidden = false;
      } else {
        nBox.hidden = true;
        nBox.textContent = '';
      }
    }

    const submitBtn = document.getElementById('btnConfirmReminder');
    if (submitBtn) {
      submitBtn.disabled = Boolean(!cleanId || isTerminalOrClosed);
      submitBtn.textContent = 'Send Reminder';
    }

    const historyWrap = document.getElementById('reminderHistoryWrap');
    const historyList = document.getElementById('reminderHistoryList');
    const pastReminders = isReviewerRole ? (record?.myReminders || []) : (record?.reminders || []);
    if (historyWrap && historyList) {
      if (cleanId && pastReminders.length) {
        historyWrap.hidden = false;
        historyList.innerHTML = pastReminders.slice().reverse().map(r => `
          <div class="card card--flat" style="padding:0.5rem 0.75rem;background:var(--tint);border-radius:6px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;">
              <strong class="small">${isReviewerRole ? 'Sent by you' : e(r.senderName || r.sender)}</strong>
              <div style="display:flex;align-items:center;gap:0.4rem;">
                <span class="pill small ${r.emailSent ? 'pill--ok' : 'pill--warn'}">${r.emailSent ? 'Email Sent' : 'Email Not Sent'}</span>
                <time class="muted small">${formatDate(r.sentAt, true)}</time>
              </div>
            </div>
            <p class="small" style="margin:0.2rem 0 0;white-space:pre-line;">${r.note ? e(r.note) : '<span class="muted">Standard reminder (no note)</span>'}</p>
          </div>
        `).join('');
      } else {
        historyWrap.hidden = true;
        historyList.innerHTML = '';
      }
    }
  }

  function openReminderModal(subId = '') {
    if (!reminderModal) return;
    const isReviewerRole = me?.role === 'reviewer';
    const form = document.getElementById('reminderForm');
    if (form) clearFieldErrors(form);
    const noteEl = document.getElementById('reminderNote');
    if (noteEl) noteEl.value = '';

    currentReminderRequestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    reminderSubmitting = false;

    const selectWrap = document.getElementById('reminderPaperSelectWrap');
    const selectEl = document.getElementById('reminderPaperSelect');

    let targetSubId = String(subId || '').trim();
    if (!targetSubId && selectWrap && selectEl) {
      const selectable = items.filter(x => {
        const st = isReviewerRole ? x.submissionStatus : x.status;
        return !['confirmed', 'rejected', 'abstract_declined'].includes(st) && (!isReviewerRole || x.status !== 'declined');
      });
      const pool = selectable.length ? selectable : items;
      if (!pool.length) {
        selectWrap.hidden = true;
        selectEl.innerHTML = '';
        populateReminderModalForSubmission('');
        reminderModal.showModal();
        return;
      }
      selectWrap.hidden = false;
      selectEl.innerHTML = pool.map((x, idx) => {
        const sid = isReviewerRole ? (x.submissionId || x.submission?.id) : x.id;
        const stitle = isReviewerRole ? (x.submission?.title || x.title) : x.title;
        return `<option value="${e(sid)}"${idx === 0 ? ' selected' : ''}>${e(sid)} – ${e(stitle || 'Untitled Paper')}</option>`;
      }).join('');
      targetSubId = selectEl.value;
    } else if (selectWrap && selectEl) {
      selectWrap.hidden = true;
      selectEl.innerHTML = '';
    }

    populateReminderModalForSubmission(targetSubId);
    reminderModal.showModal();
  }

  function setupReminderModal() {
    const form = document.getElementById('reminderForm');
    if (!form) return;

    const paperSelectEl = document.getElementById('reminderPaperSelect');
    paperSelectEl?.addEventListener('change', () => {
      currentReminderRequestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      populateReminderModalForSubmission(paperSelectEl.value);
    });

    const noteEl = document.getElementById('reminderNote');
    noteEl?.addEventListener('input', () => {
      // Editing the note grants a fresh request token while keeping 15s identical-note protection on the server
      currentReminderRequestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    });

    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (reminderSubmitting) return;

      const subId = document.getElementById('reminderSubId').value.trim();
      const note = (document.getElementById('reminderNote')?.value || '').trim();
      const nBox = document.getElementById('reminderNotice');
      const submitBtn = document.getElementById('btnConfirmReminder');
      if (!subId) return;

      if (nBox) nBox.hidden = true;
      reminderSubmitting = true;
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Sending...';
      }

      try {
        const res = await api(`/api/staff/submissions/${encodeURIComponent(subId)}/reminder`, {
          method: 'POST',
          body: { note, requestId: currentReminderRequestId }
        });

        if (me?.role === 'track_chair' && res.submission) {
          items = items.map(x => (x.id === res.submission.id ? res.submission : x));
          renderTrackChairRows();
          if (drawer?.open && openId === res.submission.id) {
            openTrackChairDrawer(res.submission.id);
          }
        } else if (me?.role === 'reviewer' && res.view) {
          items = items.map(x => (x.submissionId === res.view.submissionId ? res.view : x));
          renderReviewer();
        } else if (me?.role === 'admin' && res.submission) {
          items = items.map(x => (x.id === res.submission.id ? res.submission : x));
        }

        reminderModal.close();
        const emailWasSent = res.emailSent !== undefined ? Boolean(res.emailSent) : Boolean(res.reminder?.emailSent);
        showToast(res.message || 'Reminder sent to the corresponding author.', emailWasSent ? 'ok' : 'warn', emailWasSent ? 4500 : 7500);
      } catch (err) {
        if (nBox) {
          nBox.className = 'notice notice--bad';
          nBox.textContent = err.message || 'Failed to send reminder.';
          nBox.hidden = false;
        } else {
          showToast(err.message || 'Failed to send reminder.', 'bad');
        }
      } finally {
        reminderSubmitting = false;
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Send Reminder';
        }
      }
    });
  }

  // ========================================================
  // ROLE 3: REVIEWER DASHBOARD
  // ========================================================
  let currentReviewAssignmentId = null;

  function renderReviewer() {
    document.getElementById('dashTitle').textContent = `Reviewer Workspace – Welcome, ${me.name || me.username}`;
    document.getElementById('roleLabel').textContent = 'Technical Programme Committee';
    document.getElementById('adminContainer').hidden = true;
    document.getElementById('trackChairContainer').hidden = true;
    document.getElementById('reviewerContainer').hidden = false;
    document.getElementById('authorContainer').hidden = true;

    const total = items.length;
    const pendingScreening = items.filter(a => a.workType === 'screening_only' && a.status === 'pending').length;
    const pendingFormal = items.filter(a => a.workType !== 'screening_only' && a.status === 'pending').length;
    const completed = items.filter(a => ['screening_submitted', 'review_submitted'].includes(a.status)).length;

    document.getElementById('reviewerStats').innerHTML = [
      { label: 'Assigned Papers', count: total },
      { label: 'Pending Screenings', count: pendingScreening },
      { label: 'Pending Formal Reviews', count: pendingFormal },
      { label: 'Completed Reviews', count: completed }
    ].map(k => `
      <div class="card card--flat" style="padding:1rem;background:var(--tint);border-radius:8px;">
        <strong style="font-size:1.75rem;display:block;color:var(--warm);">${k.count}</strong>
        <span class="muted small" style="font-weight:600;">${e(k.label)}</span>
      </div>
    `).join('');

    const grid = document.getElementById('reviewerAssignmentsGrid');
    if (!items.length) {
      grid.innerHTML = '<div class="card empty" style="grid-column:1/-1;padding:3rem;text-align:center;"><h3>No Assigned Papers Yet</h3><p class="muted">You currently have no papers assigned for screening or formal review.</p></div>';
      return;
    }

    grid.innerHTML = items.map(asg => {
      const isScreening = asg.workType === 'screening_only';
      const isCompleted = ['screening_submitted', 'review_submitted'].includes(asg.status);
      const sub = asg.submission || {};
      const subStatus = asg.submissionStatus || sub.status || '';
      const isFormalEligible = !subStatus || FORMAL_REVIEW_ELIGIBLE_STATUSES.includes(subStatus);
      const formalIneligibleReason = (!isScreening && !isFormalEligible) ? getFormalReviewIneligibleReason(subStatus) : '';

      return `
        <article class="card paper-card" style="display:flex;flex-direction:column;justify-content:space-between;border-top:4px solid ${isScreening ? 'var(--blue)' : 'var(--warm)'};">
          <div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.5rem;">
              <span class="id-chip">${e(asg.submissionId || sub.id)}</span>
              <div>
                <span class="pill ${isScreening ? 'pill--info' : 'pill--ok'} small">${isScreening ? 'Type 1: Screening Only' : 'Type 2: Formal Review'}</span>
                ${isCompleted ? '<span class="pill pill--ok small">Completed</span>' : (!isScreening && !isFormalEligible) ? '<span class="pill pill--warn small">Review Locked</span>' : '<span class="pill pill--warn small">Pending Review</span>'}
              </div>
            </div>

            <h3 style="margin:0.25rem 0 0.5rem;font-size:1.15rem;">${e(sub.title || 'Paper Manuscript')}</h3>
            <p class="muted small" style="margin:0 0 0.75rem;"><strong>Track:</strong> ${e(sub.theme || 'General')}</p>

            <details style="margin-bottom:0.75rem;font-size:0.9rem;">
              <summary style="cursor:pointer;font-weight:600;">Abstract &amp; Keywords</summary>
              <p style="white-space:pre-line;margin-top:0.5rem;">${e(sub.abstract || '')}</p>
              <p class="small"><strong>Keywords:</strong> ${(sub.keywords || []).map(e).join('; ')}</p>
            </details>

            ${asg.instructions ? `<div class="notice notice--info small" style="margin-bottom:0.75rem;"><strong>Chair Instructions:</strong> ${e(asg.instructions)}</div>` : ''}
            ${formalIneligibleReason ? `<div class="notice notice--warn small" style="margin-bottom:0.75rem;"><strong>Formal Review Unavailable:</strong> ${e(formalIneligibleReason)}</div>` : ''}
          </div>

          <div style="margin-top:1rem;padding-top:0.75rem;border-top:1px solid var(--line);display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:0.5rem;">
            <div style="display:flex;flex-wrap:wrap;gap:0.4rem;">
              <a href="/api/staff/submissions/${encodeURIComponent(asg.submissionId || sub.id)}/blind-pdf" class="btn btn--ghost btn--sm" target="_blank">Blind PDF</a>
              ${(sub.paperDocx || asg.paperDocx) ? `<a href="/api/staff/submissions/${encodeURIComponent(asg.submissionId || sub.id)}/files/${encodeURIComponent((sub.paperDocx || asg.paperDocx).storedName)}" class="btn btn--warm btn--sm" target="_blank">Word (.docx)</a>` : ''}
              ${(sub.paperPdf || asg.paperPdf) ? `<a href="/api/staff/submissions/${encodeURIComponent(asg.submissionId || sub.id)}/files/${encodeURIComponent((sub.paperPdf || asg.paperPdf).storedName)}" class="btn btn--primary btn--sm" target="_blank">PDF (.pdf)</a>` : (sub.paperFile ? `<a href="/api/staff/submissions/${encodeURIComponent(asg.submissionId || sub.id)}/files/${encodeURIComponent(sub.paperFile.storedName)}" class="btn btn--ghost btn--sm" target="_blank">Manuscript File</a>` : '')}
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:0.4rem;">
              ${(() => {
                const canRevRemind = !['confirmed', 'rejected', 'abstract_declined'].includes(asg.submissionStatus) && asg.status !== 'declined';
                return `<button type="button" class="btn btn--ghost btn--sm btn-rev-reminder" data-sub-id="${e(asg.submissionId || sub.id)}"${canRevRemind ? '' : ' disabled title="Paper is closed, confirmed, or assignment declined"'}>
                  Send Reminder${asg.remindersCount ? ` (${asg.remindersCount})` : ''}
                </button>`;
              })()}
              ${isScreening ? `
                <button type="button" class="btn btn--warm btn--sm btn-open-screening" data-asg-id="${e(asg.id)}" data-sub-id="${e(asg.submissionId || sub.id)}">
                  ${isCompleted ? 'Edit Screening' : 'Submit Screening'}
                </button>
              ` : `
                <button type="button" class="btn btn--primary btn--sm btn-open-formal" data-asg-id="${e(asg.id)}" data-sub-id="${e(asg.submissionId || sub.id)}"${isFormalEligible ? '' : ` disabled title="${e(formalIneligibleReason)}"`}>
                  ${isCompleted ? 'Edit Formal Review' : 'Write Formal Review'}
                </button>
              `}
            </div>
          </div>
        </article>
      `;
    }).join('');

    // Attach screening, formal review, and reminder dialog openers
    grid.querySelectorAll('.btn-rev-reminder').forEach(b => {
      b.addEventListener('click', () => openReminderModal(b.dataset.subId));
    });
    grid.querySelectorAll('.btn-open-screening').forEach(b => {
      b.addEventListener('click', () => openScreeningOnlyModal(b.dataset.asgId, b.dataset.subId));
    });
    grid.querySelectorAll('.btn-open-formal').forEach(b => {
      b.addEventListener('click', () => openFormalReviewModal(b.dataset.asgId, b.dataset.subId));
    });
  }

  // Reviewer: Type 1 Screening Only Modal
  function openScreeningOnlyModal(asgId, subId) {
    currentReviewAssignmentId = asgId;
    document.getElementById('screeningModalId').textContent = subId;
    document.getElementById('screeningSubId').value = subId;
    document.getElementById('screeningNotice').hidden = true;
    clearFieldErrors(document.getElementById('screeningForm'));

    const asg = items.find(a => a.id === asgId);
    const existingScreening = asg?.screeningAssessment || asg?.myScreening;
    if (existingScreening) {
      const rec = existingScreening.recommendation;
      const rInput = document.querySelector(`input[name="screeningRec"][value="${rec}"]`);
      if (rInput) rInput.checked = true;
      document.getElementById('screeningComments').value = existingScreening.comments || '';
    } else {
      document.getElementById('screeningForm').reset();
    }
    screeningModal.showModal();
  }

  document.getElementById('screeningForm')?.addEventListener('submit', async event => {
    event.preventDefault();
    clearFieldErrors(event.currentTarget);
    const nBox = document.getElementById('screeningNotice');
    nBox.hidden = true;
    const rec = document.querySelector('input[name="screeningRec"]:checked')?.value;
    const comments = document.getElementById('screeningComments').value.trim();

    if (!rec) {
      nBox.textContent = 'Please choose a screening recommendation.';
      nBox.hidden = false;
      return;
    }
    if (!comments) {
      showFieldError('screeningComments', 'Please enter screening notes.');
      nBox.textContent = 'Please provide screening notes and observations.';
      nBox.hidden = false;
      return;
    }

    try {
      await api(`/api/staff/assignments/${encodeURIComponent(currentReviewAssignmentId)}/screen`, {
        method: 'POST',
        body: { recommendation: rec, comments }
      });
      screeningModal.close();
      showToast('Screening assessment submitted successfully.', 'ok');
      load();
    } catch (err) {
      nBox.textContent = err.message;
      nBox.hidden = false;
    }
  });

  // Reviewer: Type 2 Formal Peer Review Modal with localStorage draft preservation
  let currentReviewSubId = null;
  let reviewDraftListenersBound = false;
  const getReviewDraftKey = (subId, asgId) => `sited27-review-draft-${subId || asgId}`;

  function saveLocalReviewDraft() {
    if (!currentReviewAssignmentId && !currentReviewSubId) return;
    const form = document.getElementById('reviewForm');
    if (!form) return;
    const scores = {};
    const criteria = meta?.criteria || [
      { key: 'originality' }, { key: 'quality' }, { key: 'clarity' }, { key: 'relevance' }, { key: 'significance' }
    ];
    criteria.forEach(c => {
      scores[c.key] = Number(form.elements[c.key]?.value || 5);
    });
    const payload = {
      scores,
      recommendation: document.getElementById('recSelect')?.value || '',
      strengths: document.getElementById('strengths')?.value || '',
      weaknesses: document.getElementById('weaknesses')?.value || '',
      comments: document.getElementById('comments')?.value || '',
      confidential: document.getElementById('confidential')?.value || '',
      savedAt: new Date().toISOString()
    };
    try {
      localStorage.setItem(getReviewDraftKey(currentReviewSubId, currentReviewAssignmentId), JSON.stringify(payload));
      const statusEl = document.getElementById('reviewDraftStatus');
      if (statusEl) statusEl.textContent = 'Local draft preserved automatically.';
    } catch { /* ignore storage errors */ }
  }

  function openFormalReviewModal(asgId, subId) {
    currentReviewAssignmentId = asgId;
    currentReviewSubId = subId;
    const reviewForm = document.getElementById('reviewForm');
    clearFieldErrors(reviewForm);
    document.getElementById('reviewId').textContent = subId;
    document.getElementById('reviewNotice').hidden = true;

    const asg = items.find(a => a.id === asgId);
    const subStatus = asg?.submissionStatus || asg?.submission?.status || '';
    const isFormalEligible = !subStatus || FORMAL_REVIEW_ELIGIBLE_STATUSES.includes(subStatus);
    const submitBtn = document.getElementById('reviewSubmit');
    const draftBtn = document.getElementById('reviewSaveDraft');
    if (submitBtn) submitBtn.disabled = !isFormalEligible;
    if (draftBtn) draftBtn.disabled = !isFormalEligible;
    if (!isFormalEligible) {
      const revNotice = document.getElementById('reviewNotice');
      revNotice.textContent = getFormalReviewIneligibleReason(subStatus);
      revNotice.hidden = false;
    }
    const serverReview = asg?.formalReview || asg?.draftReview || asg?.myReview || {};
    let localDraft = null;
    try {
      const raw = localStorage.getItem(getReviewDraftKey(subId, asgId));
      if (raw) localDraft = JSON.parse(raw);
    } catch { /* ignore broken draft */ }

    const serverTime = serverReview.submittedAt || serverReview.at || '';
    const useLocal = Boolean(localDraft && (!serverTime || (localDraft.savedAt && localDraft.savedAt > serverTime)));
    const existing = useLocal ? { ...serverReview, ...localDraft } : serverReview;

    const subTitle = asg?.title || asg?.submissionTitle || asg?.submission?.title || '';
    const subTrack = asg?.track || asg?.theme || asg?.submission?.theme || '';
    const titleEl = document.getElementById('reviewPaperTitle');
    if (titleEl) titleEl.textContent = subTitle ? `Paper: "${subTitle}"` : '';
    const trackChip = document.getElementById('reviewTrackChip');
    if (trackChip) {
      trackChip.textContent = subTrack || 'Formal Review';
      trackChip.hidden = !subTrack;
    }
    const draftStatusEl = document.getElementById('reviewDraftStatus');
    if (draftStatusEl) {
      draftStatusEl.textContent = useLocal
        ? 'Unsaved local draft restored.'
        : (serverReview.status === 'draft' ? 'Saved server draft loaded.' : '');
    }

    // 5 criteria ranges
    const criteria = meta?.criteria || [
      { key: 'originality', label: 'Originality & Innovation' },
      { key: 'quality', label: 'Technical Quality & Rigor' },
      { key: 'clarity', label: 'Clarity & Organization' },
      { key: 'relevance', label: 'Relevance to Track Scope' },
      { key: 'significance', label: 'Impact & Significance' }
    ];

    document.getElementById('scoreGrid').innerHTML = criteria.map(c => {
      const val = existing.scores?.[c.key] ?? 5;
      return `
        <div class="score-row" style="background:var(--tint);padding:0.75rem 0.9rem;border-radius:6px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.25rem;">
            <label for="score-${c.key}" style="font-weight:600;font-size:0.88rem;">${e(c.label)}</label>
            <output id="out-${c.key}" style="font-weight:700;color:var(--warm);">${val}</output>
          </div>
          <input type="range" id="score-${c.key}" name="${c.key}" min="1" max="10" step="1" value="${val}" style="width:100%;">
        </div>
      `;
    }).join('');

    document.querySelectorAll('#scoreGrid input[type="range"]').forEach(inp => {
      inp.addEventListener('input', () => {
        document.getElementById(`out-${inp.name}`).textContent = inp.value;
        saveLocalReviewDraft();
      });
    });

    document.getElementById('recSelect').value = (existing.recommendation && existing.recommendation !== 'Pending') ? existing.recommendation : '';
    document.getElementById('strengths').value = existing.strengths || '';
    document.getElementById('weaknesses').value = existing.weaknesses || '';
    document.getElementById('comments').value = existing.authorComments || existing.comments || '';
    document.getElementById('confidential').value = existing.confidentialComments || existing.confidential || '';

    if (!reviewDraftListenersBound && reviewForm) {
      ['recSelect', 'strengths', 'weaknesses', 'comments', 'confidential'].forEach(id => {
        const el = document.getElementById(id);
        el?.addEventListener('input', saveLocalReviewDraft);
        el?.addEventListener('change', saveLocalReviewDraft);
      });
      reviewDraftListenersBound = true;
    }

    reviewModal.showModal();
  }

  // Formal review submit
  document.getElementById('reviewForm')?.addEventListener('submit', async event => {
    event.preventDefault();
    await submitOrDraftReview(false);
  });
  document.getElementById('reviewSaveDraft')?.addEventListener('click', async () => {
    await submitOrDraftReview(true);
  });

  async function submitOrDraftReview(isDraft) {
    const nBox = document.getElementById('reviewNotice');
    const form = document.getElementById('reviewForm');
    clearFieldErrors(form);
    nBox.hidden = true;

    const scores = {};
    const criteria = meta?.criteria || [
      { key: 'originality' }, { key: 'quality' }, { key: 'clarity' }, { key: 'relevance' }, { key: 'significance' }
    ];
    criteria.forEach(c => {
      scores[c.key] = Number(form.elements[c.key]?.value || 5);
    });

    const rec = document.getElementById('recSelect').value;
    const strengths = document.getElementById('strengths').value.trim();
    const weaknesses = document.getElementById('weaknesses').value.trim();
    const comments = document.getElementById('comments').value.trim();
    const confidential = document.getElementById('confidential').value.trim();

    if (!isDraft) {
      let hasErr = false;
      if (!rec) {
        showFieldError('recSelect', 'Please choose an overall editorial recommendation.');
        hasErr = true;
      }
      if (!comments || comments.length < 30) {
        showFieldError('comments', 'Please write at least 30 characters of constructive comments for the authors.');
        hasErr = true;
      }
      if (hasErr) {
        saveLocalReviewDraft();
        nBox.textContent = 'Please provide an overall recommendation and constructive comments (minimum 30 characters). Your inputs remain preserved.';
        nBox.hidden = false;
        nBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        if (!rec) document.getElementById('recSelect')?.focus();
        else document.getElementById('comments')?.focus();
        return;
      }

      if (!confirm('Are you sure you want to submit your final review? Once submitted, the review will be forwarded for Track Chair approval.')) {
        return;
      }
    }

    const asg = items.find(a => a.id === currentReviewAssignmentId);
    const subStatus = asg?.submissionStatus || asg?.submission?.status || '';
    if (subStatus && !FORMAL_REVIEW_ELIGIBLE_STATUSES.includes(subStatus)) {
      nBox.textContent = getFormalReviewIneligibleReason(subStatus);
      nBox.hidden = false;
      return;
    }

    const submitBtn = document.getElementById('reviewSubmit');
    const draftBtn = document.getElementById('reviewSaveDraft');
    if (submitBtn) submitBtn.disabled = true;
    if (draftBtn) draftBtn.disabled = true;

    try {
      const asg = items.find(a => a.id === currentReviewAssignmentId);
      const subId = asg?.submissionId || asg?.id || currentReviewSubId;
      const payload = { scores, recommendation: rec, strengths, weaknesses, comments, confidential, isDraft, draft: isDraft };

      // Submit via assignment API or submission reviews API
      if (currentReviewAssignmentId && currentReviewAssignmentId.startsWith('asg_')) {
        await api(`/api/staff/assignments/${encodeURIComponent(currentReviewAssignmentId)}/review`, {
          method: 'POST',
          body: payload
        });
      } else {
        await api(`/api/staff/submissions/${encodeURIComponent(subId)}/reviews`, {
          method: 'POST',
          body: payload
        });
      }

      if (!isDraft) {
        try { localStorage.removeItem(getReviewDraftKey(subId, currentReviewAssignmentId)); } catch { /* ignore */ }
      } else {
        saveLocalReviewDraft();
      }

      reviewModal.close();
      showToast(isDraft ? 'Draft review saved.' : 'Formal peer review submitted successfully.', 'ok');
      load();
    } catch (err) {
      saveLocalReviewDraft();
      nBox.textContent = err.message;
      nBox.hidden = false;
      nBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } finally {
      if (submitBtn) submitBtn.disabled = false;
      if (draftBtn) draftBtn.disabled = false;
    }
  }

  // ========================================================
  // ROLE 4: AUTHOR DASHBOARD
  // ========================================================
  function renderAuthor() {
    document.getElementById('dashTitle').textContent = `Author Workspace – Welcome, ${me.name || me.username}`;
    document.getElementById('roleLabel').textContent = 'Conference Author';
    document.getElementById('adminContainer').hidden = true;
    document.getElementById('trackChairContainer').hidden = true;
    document.getElementById('reviewerContainer').hidden = true;
    document.getElementById('authorContainer').hidden = false;

    // Author KPIs
    const total = items.length;
    const underReview = items.filter(s => ['under_review', 'minor_revision', 'major_revision'].includes(s.status)).length;
    const accepted = items.filter(s => ['accepted', 'camera_ready_check', 'camera_ready_track_check', 'camera_ready_admin_check', 'confirmed'].includes(s.status)).length;
    const revisionsNeeded = items.filter(s => ['minor_revision', 'major_revision'].includes(s.status)).length;

    document.getElementById('authorStats').innerHTML = [
      { label: 'My Submissions', count: total },
      { label: 'Under Review', count: underReview },
      { label: 'Accepted Papers', count: accepted },
      { label: 'Revisions Requested', count: revisionsNeeded }
    ].map(k => `
      <div class="card card--flat" style="padding:1rem;background:var(--tint);border-radius:8px;">
        <strong style="font-size:1.75rem;display:block;color:var(--warm);">${k.count}</strong>
        <span class="muted small" style="font-weight:600;">${e(k.label)}</span>
      </div>
    `).join('');

    const emptyNotice = document.getElementById('authorEmptyNotice');
    const tableWrap = document.getElementById('authorTableWrap');
    const tbody = document.getElementById('authorRows');

    if (!items.length) {
      emptyNotice.hidden = false;
      tableWrap.hidden = true;
      return;
    }

    emptyNotice.hidden = true;
    tableWrap.hidden = false;

    tbody.innerHTML = items.map(s => {
      const fee = FEE_STATUS[s.fee?.status] || { text: 'Unpaid', tone: 'warn' };
      return `<tr>
        <td><span class="id-chip">${e(s.id)}</span></td>
        <td><strong>${e(s.title)}</strong><br><span class="muted small">${e(s.paperType || '')} &middot; ${e(s.format || '')}</span></td>
        <td class="small">${e(s.theme || '')}</td>
        <td>${pill(s.label || s.status, s.tone || '')}</td>
        <td>${pill(fee.text, fee.tone)}</td>
        <td style="text-align:right;white-space:nowrap;">
          <button type="button" class="btn btn--warm btn--sm btn-author-track" data-id="${e(s.id)}">Track Paper &amp; Timeline &rarr;</button>
        </td>
      </tr>`;
    }).join('');

    tbody.querySelectorAll('.btn-author-track').forEach(b => {
      b.addEventListener('click', () => openAuthorDrawer(b.dataset.id));
    });
  }

  // Author 9-Stage Tracking Drawer
  async function openAuthorDrawer(id) {
    const s = items.find(x => x.id === id);
    if (!s) return;
    currentAuthorSubId = id;

    document.getElementById('authorDrawerId').textContent = s.id;
    document.getElementById('authorDrawerTitle').textContent = `Paper Lifecycle & Tracking – ${s.title}`;

    // 9 stages definition
    const STAGES = [
      { key: 'abstract_submitted', label: '1. Abstract Submitted', desc: 'Initial abstract received' },
      { key: 'abstract_screening', label: '2. Abstract Screening', desc: 'Evaluation by Track Chair' },
      { key: 'full_paper_due', label: '3. Full Paper Upload', desc: 'Full manuscript submission' },
      { key: 'under_review', label: '4. Peer Review', desc: 'Blind evaluation by 2 reviewers' },
      { key: 'track_chair_recommendation', label: '5. Chair Recommendation', desc: 'Track Chair editorial note' },
      { key: 'decision', label: '6. Editorial Decision', desc: 'Official acceptance/revision notice' },
      { key: 'camera_ready', label: '7. Camera-Ready Upload', desc: 'Final paper & copyright' },
      { key: 'fee_verification', label: '8. Fee Verification', desc: 'Payment proof checked' },
      { key: 'confirmed', label: '9. Scheduled & Confirmed', desc: 'Included in SITED 2027 proceedings' }
    ];

    // Determine current stage index (0-8)
    let currentStageIdx = 0;
    if (s.status === 'abstract_review') currentStageIdx = 1;
    else if (s.status === 'full_paper_due') currentStageIdx = 2;
    else if (s.status === 'under_review') currentStageIdx = 3;
    else if (['minor_revision', 'major_revision'].includes(s.status)) currentStageIdx = 5;
    else if (s.status === 'accepted') currentStageIdx = 6;
    else if (['camera_ready_check', 'camera_ready_track_check', 'camera_ready_admin_check'].includes(s.status)) currentStageIdx = 7;
    else if (s.status === 'confirmed') currentStageIdx = 8;
    else if (s.status === 'abstract_declined' || s.status === 'rejected') currentStageIdx = 5;

    // Timeline HTML
    const timelineHtml = `
      <div class="author-stages-timeline" style="margin-bottom:1.5rem;display:flex;flex-direction:column;gap:0.75rem;">
        ${STAGES.map((st, idx) => {
      let toneClass = 'muted';
      let icon = '○';
      let statusLabel = 'Upcoming';
      if (idx < currentStageIdx) {
        toneClass = 'color:var(--green);font-weight:600;';
        icon = '✓';
        statusLabel = 'Completed';
      } else if (idx === currentStageIdx) {
        toneClass = 'color:var(--warm);font-weight:700;';
        icon = '▶';
        statusLabel = 'Current Stage';
      }
      return `
            <div style="display:flex;align-items:center;gap:0.75rem;padding:0.4rem 0.6rem;background:${idx === currentStageIdx ? 'var(--tint)' : 'transparent'};border-radius:6px;">
              <span style="font-size:1rem;width:1.5rem;text-align:center;${toneClass}">${icon}</span>
              <div style="flex:1;">
                <strong style="${toneClass}">${e(st.label)}</strong>
                <span class="muted small" style="margin-left:0.5rem;">${e(st.desc)}</span>
              </div>
              <span class="pill small ${idx === currentStageIdx ? 'pill--warn' : idx < currentStageIdx ? 'pill--ok' : ''}">${statusLabel}</span>
            </div>
          `;
    }).join('')}
      </div>
    `;

    // Fetch released feedback
    let feedbackHtml = '';
    try {
      const fb = await api(`/api/staff/submissions/${encodeURIComponent(s.id)}/author-feedback`);
      if (fb.feedback && fb.feedback.length > 0) {
        feedbackHtml = `
          <div class="panel" style="margin-top:1.5rem;">
            <h3>Released Feedback &amp; Reviewer Notes</h3>
            ${fb.feedback.map(item => `
              <div class="card card--flat" style="padding:1rem;margin-bottom:0.75rem;background:var(--tint);border-left:3px solid var(--warm);">
                <div style="display:flex;justify-content:space-between;margin-bottom:0.25rem;">
                  <strong>Stage: ${e(item.stage || 'Review')}</strong>
                  ${item.date ? `<time class="muted small">${formatDate(item.date)}</time>` : ''}
                </div>
                ${item.recommendation ? `<p style="margin:0.25rem 0;"><strong>Recommendation:</strong> ${e(item.recommendation)}</p>` : ''}
                ${item.strengths ? `<p style="margin:0.25rem 0;"><strong>Strengths:</strong> ${e(item.strengths)}</p>` : ''}
                ${item.weaknesses ? `<p style="margin:0.25rem 0;"><strong>Points for Improvement:</strong> ${e(item.weaknesses)}</p>` : ''}
                <p style="white-space:pre-line;margin:0.5rem 0 0;">${e(item.comments || '')}</p>
              </div>
            `).join('')}
          </div>
        `;
      }
    } catch { /* feedback API optional */ }

    // Upload manuscript box if full paper or revision is due
    let uploadFormHtml = '';
    if (['full_paper_due', 'minor_revision', 'major_revision'].includes(s.status)) {
      const isRevision = s.status !== 'full_paper_due';
      const reqInfo = s.fullPaperRequest || s.abstractScreening;
      uploadFormHtml = `
        <div class="panel panel--action" style="margin-top:1.5rem;border-left:4px solid var(--warm);">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.5rem;">
            <h3 style="margin:0;">${isRevision ? 'Upload Revised Manuscript' : 'Upload Full Paper Manuscript'}</h3>
            <span class="pill pill--warn">${isRevision ? 'Revision Requested' : 'Full Paper Requested'}</span>
          </div>
          ${reqInfo?.comments ? `
            <div class="notice notice--info" style="margin-bottom:1rem;">
              <strong>Track Chair Instructions:</strong>
              <p style="margin:0.25rem 0 0;white-space:pre-line;">${e(reqInfo.comments)}</p>
              ${reqInfo.deadline ? `<p class="small muted" style="margin:0.25rem 0 0;"><strong>Deadline:</strong> ${e(reqInfo.deadline)}</p>` : ''}
            </div>
          ` : ''}
          <p class="small muted">Upload your requested full paper manuscript (.pdf format required, Word .docx optional) for peer review.</p>
          <div id="authorUploadNotice" class="notice notice--bad" hidden></div>
          <form id="authorPaperForm" style="margin-top:1rem;">
            <div class="form-row">
              <div class="field">
                <label for="paperPdf">Full Paper PDF (.pdf) <span class="req">*</span></label>
                <input type="file" id="paperPdf" accept=".pdf" required>
              </div>
              <div class="field">
                <label for="paperDocx">Full Paper Word File (.docx, optional)</label>
                <input type="file" id="paperDocx" accept=".docx">
              </div>
            </div>
            ${isRevision ? `
              <div class="field" style="margin-top:0.75rem;">
                <label for="responseFile">Response to Reviewer Comments (.pdf or .docx) <span class="req">*</span></label>
                <input type="file" id="responseFile" accept=".pdf,.docx" required>
              </div>
            ` : ''}
            <div class="form-actions" style="margin-top:1rem;">
              <button class="btn btn--primary" type="submit" id="btnSubmitAuthorPaper">Upload &amp; Submit Manuscript</button>
            </div>
          </form>
        </div>
      `;
    }

    document.getElementById('authorDrawerBody').innerHTML = `
      <div class="btn-row" style="margin-bottom:1rem;">
        ${pill(s.label || s.status, s.tone || '')}
        ${pill(`Fee: ${FEE_STATUS[s.fee?.status]?.text || 'Unpaid'}`, FEE_STATUS[s.fee?.status]?.tone || 'warn')}
      </div>

      <div class="panel">
        <h3>Paper Workflow Progress</h3>
        ${timelineHtml}
      </div>

      ${uploadFormHtml}
      ${feedbackHtml}

      <div class="panel">
        <h3>Associated Files</h3>
        <ul class="file-list">${(s.files || []).map(f => `<li><a href="/api/staff/submissions/${encodeURIComponent(s.id)}/files/${encodeURIComponent(f.storedName)}" target="_blank">${e(FILE_LABELS[f.kind] || f.kind)}${f.round ? ` v${f.round}` : ''}</a><span class="muted small">${e(f.originalName || '')} &middot; ${formatSize(f.size || 0)}</span></li>`).join('')}</ul>
      </div>

      <div class="panel">
        <h3>Submitted Abstract</h3>
        <p style="white-space:pre-line">${e(s.abstract || '')}</p>
        <p class="small"><strong>Keywords:</strong> ${(s.keywords || []).map(e).join('; ')}</p>
      </div>

      <div class="panel">
        <h3>Paper Details</h3>
        <dl class="kv">
          <dt>Authors</dt><dd style="white-space:pre-line">${e(s.authors || '')}</dd>
          <dt>Track</dt><dd>${e(s.theme || '')}</dd>
          <dt>Presentation</dt><dd>${e(s.format || '')}, ${e((s.mode || '').toLowerCase())}</dd>
          <dt>Submission Date</dt><dd>${formatDate(s.createdAt, true)}</dd>
        </dl>
      </div>
    `;

    // Bind upload form if present
    document.getElementById('authorPaperForm')?.addEventListener('submit', async event => {
      event.preventDefault();
      const nBox = document.getElementById('authorUploadNotice');
      const docxFile = document.getElementById('paperDocx')?.files[0];
      const pdfFile = document.getElementById('paperPdf').files[0];
      const responseFile = document.getElementById('responseFile')?.files[0];
      const btn = document.getElementById('btnSubmitAuthorPaper');

      if (!pdfFile) {
        nBox.textContent = 'Please choose a full paper PDF (.pdf) file.';
        nBox.hidden = false;
        return;
      }
      if (s.status !== 'full_paper_due' && !responseFile) {
        nBox.textContent = 'Please attach your response explaining how reviewer comments were addressed.';
        nBox.hidden = false;
        return;
      }

      btn.disabled = true;
      btn.textContent = 'Uploading...';

      const formData = new FormData();
      formData.append('email', me.email || s.contact?.email);
      formData.append('paperPdf', pdfFile);
      if (docxFile) formData.append('paperDocx', docxFile);
      if (responseFile) formData.append('response', responseFile);

      try {
        const res = await fetch(`/api/track/${encodeURIComponent(s.id)}/paper`, {
          method: 'POST',
          body: formData
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Upload failed');
        showToast('Manuscript uploaded successfully! It will now be assigned for peer review.', 'ok');
        authorDrawer.close();
        load();
      } catch (err) {
        nBox.textContent = err.message;
        nBox.hidden = false;
      } finally {
        btn.disabled = false;
        btn.textContent = 'Upload & Submit Manuscript';
      }
    });

    authorDrawer.showModal();
  }

  // ========================================================
  // UNIFIED WEBSITE CONTENT EDITOR (data/site_content.json)
  // ========================================================
  let siteContentCache = null;
  let activeSiteContentSubtab = 'general';

  function showSiteContentNotice(message, tone = 'ok') {
    const el = document.getElementById('siteContentNotice');
    if (!el) return;
    if (!message) { el.hidden = true; return; }
    el.className = `notice notice--${tone === 'bad' ? 'bad' : tone === 'warn' ? 'warn' : 'ok'}`;
    el.textContent = message;
    el.hidden = false;
  }

  function renderDynamicRows(containerId, itemsList, rowRenderer, emptyMsg) {
    const wrap = document.getElementById(containerId);
    if (!wrap) return;
    if (!itemsList.length) {
      wrap.innerHTML = `<p class="muted small" style="margin:0;">${e(emptyMsg || 'No entries yet.')}</p>`;
      return;
    }
    wrap.innerHTML = itemsList.map((item, idx) => rowRenderer(item, idx)).join('');
    wrap.querySelectorAll('.btn-remove-sc-row').forEach(btn => {
      btn.addEventListener('click', () => {
        btn.closest('.sc-dyn-row')?.remove();
      });
    });
  }

  function makeStageRowHtml(st = {}) {
    const dlKey = st.deadlineKey || '';
    return `<div class="sc-dyn-row" style="display:grid;grid-template-columns:1fr 1.6fr 1fr auto;gap:0.5rem;align-items:center;">
      <input type="text" class="sc-stage-name" value="${e(st.stage || '')}" placeholder="1. Abstract">
      <input type="text" class="sc-stage-submit" value="${e(st.submit || '')}" placeholder="What to submit">
      <select class="sc-stage-dlkey">
        <option value="abstractDeadline"${dlKey === 'abstractDeadline' ? ' selected' : ''}>Abstract Deadline</option>
        <option value="fullPaperDeadline"${dlKey === 'fullPaperDeadline' ? ' selected' : ''}>Full Paper Deadline</option>
        <option value="cameraReadyDeadline"${dlKey === 'cameraReadyDeadline' ? ' selected' : ''}>Camera-Ready Deadline</option>
        <option value=""${!dlKey ? ' selected' : ''}>Custom / None</option>
      </select>
      <button type="button" class="btn btn--ghost btn--sm btn-remove-sc-row" style="color:var(--red);" title="Remove">&times;</button>
    </div>`;
  }

  function makeSpecRowHtml(sp = {}) {
    return `<div class="sc-dyn-row" style="display:grid;grid-template-columns:0.8fr 2fr auto;gap:0.5rem;align-items:center;">
      <input type="text" class="sc-spec-label" value="${e(sp.label || '')}" placeholder="Length">
      <input type="text" class="sc-spec-value" value="${e(sp.value || '')}" placeholder="6 pages including references">
      <button type="button" class="btn btn--ghost btn--sm btn-remove-sc-row" style="color:var(--red);" title="Remove">&times;</button>
    </div>`;
  }

  function makeRouteRowHtml(rt = {}) {
    const ic = rt.icon || 'map';
    return `<div class="sc-dyn-row" style="display:grid;grid-template-columns:110px 1fr 2fr auto;gap:0.5rem;align-items:center;">
      <select class="sc-route-icon">
        <option value="plane"${ic === 'plane' ? ' selected' : ''}>Plane</option>
        <option value="car"${ic === 'car' ? ' selected' : ''}>Car</option>
        <option value="train"${ic === 'train' ? ' selected' : ''}>Train</option>
        <option value="map"${ic === 'map' ? ' selected' : ''}>City / Map</option>
        <option value="pin"${ic === 'pin' ? ' selected' : ''}>Pin</option>
        <option value="globe"${ic === 'globe' ? ' selected' : ''}>Globe</option>
      </select>
      <input type="text" class="sc-route-title" value="${e(rt.title || '')}" placeholder="By air">
      <input type="text" class="sc-route-desc" value="${e(rt.description || '')}" placeholder="Allama Iqbal International Airport">
      <button type="button" class="btn btn--ghost btn--sm btn-remove-sc-row" style="color:var(--red);" title="Remove">&times;</button>
    </div>`;
  }

  function makeTwoColRowHtml(item = {}, clsA, clsB, phA, phB) {
    return `<div class="sc-dyn-row" style="display:grid;grid-template-columns:1fr 1.8fr auto;gap:0.5rem;align-items:center;">
      <input type="text" class="${clsA}" value="${e(item.name || '')}" placeholder="${e(phA)}">
      <input type="text" class="${clsB}" value="${e(item.details ?? item.description ?? '')}" placeholder="${e(phB)}">
      <button type="button" class="btn btn--ghost btn--sm btn-remove-sc-row" style="color:var(--red);" title="Remove">&times;</button>
    </div>`;
  }

  function makeOrganiserRowHtml(o = {}) {
    return `<div class="sc-dyn-row card card--flat" style="padding:0.85rem;background:var(--tint);border:1px solid var(--line);border-radius:8px;">
      <div style="display:grid;grid-template-columns:1fr 1fr auto;gap:0.5rem;align-items:center;margin-bottom:0.5rem;">
        <input type="text" class="sc-org-name" value="${e(o.name || '')}" placeholder="Full Name">
        <input type="text" class="sc-org-role" value="${e(o.role || '')}" placeholder="Role (e.g. Conference Chair)">
        <button type="button" class="btn btn--ghost btn--sm btn-remove-sc-row" style="color:var(--red);">Remove</button>
      </div>
      <div style="display:grid;grid-template-columns:1.4fr 1fr;gap:0.5rem;margin-bottom:0.5rem;">
        <input type="text" class="sc-org-affil" value="${e(o.affiliation || '')}" placeholder="Affiliation / Department">
        <input type="text" class="sc-org-note" value="${e(o.note || '')}" placeholder="Short note (optional)">
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr 1.2fr 1fr;gap:0.5rem;">
        <input type="email" class="sc-org-email" value="${e(o.email || '')}" placeholder="Display Email">
        <input type="text" class="sc-org-linklabel" value="${e(o.linkLabel || '')}" placeholder="Link Label (e.g. LinkedIn Profile)">
        <input type="url" class="sc-org-linkurl" value="${e(o.linkUrl || '')}" placeholder="https://...">
        <input type="text" class="sc-org-phone" value="${e(o.phone || '')}" placeholder="Phone (optional)">
      </div>
    </div>`;
  }

  function appendDynamicRow(containerId, html) {
    const wrap = document.getElementById(containerId);
    if (!wrap) return;
    if (wrap.querySelector('p.muted')) wrap.innerHTML = '';
    const temp = document.createElement('div');
    temp.innerHTML = html;
    const row = temp.firstElementChild;
    row.querySelector('.btn-remove-sc-row')?.addEventListener('click', () => row.remove());
    wrap.appendChild(row);
  }

  function populateSiteContentForm(sc) {
    if (!sc) return;
    siteContentCache = sc;
    const g = sc.general || {};
    const d = sc.dates || {};
    const f = sc.fees || {};
    const fc = f.categories || {};
    const h = sc.home || {};
    const gl = sc.guidelines || {};
    const vn = sc.venue || {};
    const ct = sc.contact || {};

    const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v ?? ''; };

    setVal('scConfName', g.conferenceName);
    setVal('scAcronym', g.acronym);
    setVal('scFullTitle', g.fullTitle);
    setVal('scOrganizer', g.organizer);
    setVal('scShortLocation', g.shortLocation);
    setVal('scVenue', g.venue);
    setVal('scHeroLead', g.heroLead);
    setVal('scHeroTitleLines', (g.heroTitleLines || []).join('\n'));
    setVal('scFooterCopyright', g.footerCopyright);
    setVal('scFooterCreditText', g.footerCreditText);
    setVal('scFooterCreditLabel', g.footerCreditLinkLabel);
    setVal('scFooterCreditUrl', g.footerCreditLinkUrl);

    setVal('scDateAbstract', d.abstractDeadline);
    setVal('scDateAbsDec', d.abstractDecisions);
    setVal('scDateFullPaper', d.fullPaperDeadline);
    setVal('scDateEarlyBird', d.earlyBird);
    setVal('scDatePaperDec', d.paperDecisions);
    setVal('scDateCameraReady', d.cameraReadyDeadline);
    setVal('scDateOnsite', d.onsiteRegistration);
    setVal('scDateStart', d.conferenceStart);
    setVal('scDateEnd', d.conferenceEnd);
    setVal('scDeadlineNote', d.deadlineNote);

    setVal('scFeeLocalAuthorLabel', fc['local-author']?.label);
    setVal('scFeeLocalAuthorAmt', fc['local-author']?.amount);
    setVal('scFeeLocalStudentLabel', fc['local-student']?.label);
    setVal('scFeeLocalStudentAmt', fc['local-student']?.amount);
    setVal('scFeeIntlAuthorLabel', fc['international-author']?.label);
    setVal('scFeeIntlAuthorAmt', fc['international-author']?.amount);
    setVal('scFeeIntlStudentLabel', fc['international-student']?.label);
    setVal('scFeeIntlStudentAmt', fc['international-student']?.amount);
    setVal('scRegNotes', (f.registrationNotes || []).join('\n'));

    setVal('scHomeAboutHeading', h.aboutHeading);
    setVal('scHomeAboutP1', h.aboutParagraphs?.[0] || '');
    setVal('scHomeAboutP2', h.aboutParagraphs?.[1] || '');
    setVal('scHomeContribHeading', h.contributionsHeading);
    setVal('scHomeContribList', (h.contributionsList || []).join('\n'));
    setVal('scHomeContribNote', h.contributionsNote);
    setVal('scHomeTimelineHeading', h.timelineHeading);
    setVal('scHomeCtaHeading', h.ctaHeading);
    setVal('scHomeTracksHeading', h.tracksHeading);
    setVal('scHomeTracksSub', h.tracksSubheading);
    setVal('scHomeFeesHeading', h.feesHeading);
    setVal('scHomeFeesSub', h.feesSubheading);
    setVal('scHomeCommitteeHeading', h.committeeHeading);
    setVal('scHomeCommitteeSub', h.committeeSubheading);

    setVal('scGlHeroTitle', gl.heroTitle);
    setVal('scGlHeroSubtitle', gl.heroSubtitle);
    setVal('scGlTemplatesIntro', gl.templatesIntro);
    setVal('scGlFileExample1', gl.fileExamplePrimary);
    setVal('scGlFileExample2', gl.fileExampleSecondary);
    setVal('scGlStagesFootnote', gl.stagesFootnote);
    setVal('scGlAbstractRules', (gl.abstractRules || []).join('\n'));
    setVal('scGlReviewPolicy', (gl.reviewPolicy || []).join('\n'));
    setVal('scGlChecklist', (gl.checklist || []).join('\n'));
    renderDynamicRows('scStagesList', gl.stages || [], makeStageRowHtml, 'No stages configured.');
    renderDynamicRows('scSpecsList', gl.fullPaperSpecs || [], makeSpecRowHtml, 'No full paper specs configured.');

    setVal('scVnHeroTitle', vn.heroTitle);
    setVal('scVnHeroLocation', vn.heroLocation);
    setVal('scVnDurationLabel', vn.factsDurationLabel);
    setVal('scVnWeatherTemp', vn.weatherTemp);
    setVal('scVnWeatherLabel', vn.weatherLabel);
    setVal('scVnModeVal', vn.modeValue);
    setVal('scVnModeLabel', vn.modeLabel);
    setVal('scVnSectionHeading', vn.venueSectionHeading);
    setVal('scVnHostTag', vn.hostTag);
    setVal('scVnHostName', vn.hostName);
    setVal('scVnHostAddress', vn.hostAddress);
    setVal('scVnMapUrl', vn.mapEmbedUrl);
    setVal('scVnDirectionsUrl', vn.directionsUrl);
    setVal('scVnTravelHeading', vn.travelHeading);
    setVal('scVnStayHeading', vn.stayHeading);
    setVal('scVnStayNoteTitle', vn.accommodationNoteTitle);
    setVal('scVnStayNoteText', vn.accommodationNoteText);
    setVal('scVnVisaHeading', vn.visaHeading);
    setVal('scVnExploreHeading', vn.exploreHeading);
    setVal('scVnVisaItems', (vn.visaItems || []).join('\n'));
    renderDynamicRows('scRoutesList', vn.routes || [], makeRouteRowHtml, 'No routes configured.');
    renderDynamicRows('scStaysList', vn.accommodations || [], item => makeTwoColRowHtml(item, 'sc-stay-name', 'sc-stay-details', 'Hotel Name', 'Location / Tier'), 'No accommodation entries.');
    renderDynamicRows('scSightsList', vn.sights || [], item => makeTwoColRowHtml(item, 'sc-sight-name', 'sc-sight-desc', 'Landmark', 'Description'), 'No sights listed.');

    setVal('scCtHeroTitle', ct.heroTitle);
    setVal('scCtHeroSubtitle', ct.heroSubtitle);
    setVal('scCtSecretariatTitle', ct.secretariatTitle);
    setVal('scCtEmail', ct.email || g.contactEmail);
    setVal('scCtPhoneDisplay', ct.phoneDisplay);
    setVal('scCtPhoneExt', ct.phoneExt);
    setVal('scCtFooterExt', ct.footerPhoneExt);
    setVal('scCtAddressLines', (ct.addressLines || []).join('\n'));
    setVal('scCtFooterAddress', ct.footerAddress);
    setVal('scCtMapUrl', ct.mapEmbedUrl);
    setVal('scCtQueryTitle', ct.querySectionTitle);
    setVal('scCtQueryIntro', ct.querySectionIntro);
    setVal('scCtOrganisersHeading', ct.organisersHeading);
    renderDynamicRows('scOrganisersList', ct.organisers || [], makeOrganiserRowHtml, 'No organisers listed.');

    const rawEl = document.getElementById('scRawJsonTextarea');
    if (rawEl) rawEl.value = JSON.stringify(sc, null, 2);
    const metaEl = document.getElementById('scDataFileMeta');
    if (metaEl && sc.updatedAt) {
      metaEl.innerHTML = `Master data file: <code>data/site_content.json</code> &middot; Last updated ${e(formatDate(sc.updatedAt, true))}${sc.updatedBy ? ` by <strong>${e(sc.updatedBy)}</strong>` : ''}.`;
    }
  }

  function collectSiteContentPayload() {
    const val = id => (document.getElementById(id)?.value || '').trim();
    const lines = id => val(id).split('\n').map(x => x.trim()).filter(Boolean);

    const stages = [...document.querySelectorAll('#scStagesList .sc-dyn-row')].map(row => ({
      stage: row.querySelector('.sc-stage-name')?.value.trim() || '',
      submit: row.querySelector('.sc-stage-submit')?.value.trim() || '',
      deadlineKey: row.querySelector('.sc-stage-dlkey')?.value || ''
    })).filter(s => s.stage);

    const fullPaperSpecs = [...document.querySelectorAll('#scSpecsList .sc-dyn-row')].map(row => ({
      label: row.querySelector('.sc-spec-label')?.value.trim() || '',
      value: row.querySelector('.sc-spec-value')?.value.trim() || ''
    })).filter(sp => sp.label || sp.value);

    const routes = [...document.querySelectorAll('#scRoutesList .sc-dyn-row')].map(row => ({
      icon: row.querySelector('.sc-route-icon')?.value || 'map',
      title: row.querySelector('.sc-route-title')?.value.trim() || '',
      description: row.querySelector('.sc-route-desc')?.value.trim() || ''
    })).filter(rt => rt.title || rt.description);

    const accommodations = [...document.querySelectorAll('#scStaysList .sc-dyn-row')].map(row => ({
      name: row.querySelector('.sc-stay-name')?.value.trim() || '',
      details: row.querySelector('.sc-stay-details')?.value.trim() || ''
    })).filter(ac => ac.name || ac.details);

    const sights = [...document.querySelectorAll('#scSightsList .sc-dyn-row')].map(row => ({
      name: row.querySelector('.sc-sight-name')?.value.trim() || '',
      description: row.querySelector('.sc-sight-desc')?.value.trim() || ''
    })).filter(sg => sg.name || sg.description);

    const existingOrgs = siteContentCache?.contact?.organisers || [];
    const organisers = [...document.querySelectorAll('#scOrganisersList .sc-dyn-row')].map((row, idx) => {
      const email = row.querySelector('.sc-org-email')?.value.trim() || '';
      const prev = existingOrgs[idx];
      const mailtoEmail = (prev && prev.email === email && prev.mailtoEmail) ? prev.mailtoEmail : '';
      return {
        name: row.querySelector('.sc-org-name')?.value.trim() || '',
        role: row.querySelector('.sc-org-role')?.value.trim() || '',
        affiliation: row.querySelector('.sc-org-affil')?.value.trim() || '',
        note: row.querySelector('.sc-org-note')?.value.trim() || '',
        email,
        ...(mailtoEmail ? { mailtoEmail } : {}),
        linkLabel: row.querySelector('.sc-org-linklabel')?.value.trim() || '',
        linkUrl: row.querySelector('.sc-org-linkurl')?.value.trim() || '',
        phone: row.querySelector('.sc-org-phone')?.value.trim() || ''
      };
    }).filter(o => o.name);

    const aboutP1 = val('scHomeAboutP1');
    const aboutP2 = val('scHomeAboutP2');

    return {
      general: {
        conferenceName: val('scConfName'),
        acronym: val('scAcronym'),
        fullTitle: val('scFullTitle'),
        organizer: val('scOrganizer'),
        shortLocation: val('scShortLocation'),
        venue: val('scVenue'),
        heroLead: val('scHeroLead'),
        heroTitleLines: lines('scHeroTitleLines'),
        contactEmail: val('scCtEmail'),
        footerCopyright: val('scFooterCopyright'),
        footerCreditText: val('scFooterCreditText'),
        footerCreditLinkLabel: val('scFooterCreditLabel'),
        footerCreditLinkUrl: val('scFooterCreditUrl')
      },
      dates: {
        abstractDeadline: val('scDateAbstract'),
        abstractDecisions: val('scDateAbsDec'),
        fullPaperDeadline: val('scDateFullPaper'),
        earlyBird: val('scDateEarlyBird'),
        paperDecisions: val('scDatePaperDec'),
        cameraReadyDeadline: val('scDateCameraReady'),
        onsiteRegistration: val('scDateOnsite'),
        conferenceStart: val('scDateStart'),
        conferenceEnd: val('scDateEnd'),
        deadlineNote: val('scDeadlineNote')
      },
      fees: {
        categories: {
          'local-author': { label: val('scFeeLocalAuthorLabel'), amount: val('scFeeLocalAuthorAmt') },
          'local-student': { label: val('scFeeLocalStudentLabel'), amount: val('scFeeLocalStudentAmt') },
          'international-author': { label: val('scFeeIntlAuthorLabel'), amount: val('scFeeIntlAuthorAmt') },
          'international-student': { label: val('scFeeIntlStudentLabel'), amount: val('scFeeIntlStudentAmt') }
        },
        registrationNotes: lines('scRegNotes')
      },
      home: {
        aboutHeading: val('scHomeAboutHeading'),
        aboutParagraphs: [aboutP1, aboutP2].filter(Boolean),
        contributionsHeading: val('scHomeContribHeading'),
        contributionsList: lines('scHomeContribList'),
        contributionsNote: val('scHomeContribNote'),
        timelineHeading: val('scHomeTimelineHeading'),
        ctaHeading: val('scHomeCtaHeading'),
        tracksHeading: val('scHomeTracksHeading'),
        tracksSubheading: val('scHomeTracksSub'),
        feesHeading: val('scHomeFeesHeading'),
        feesSubheading: val('scHomeFeesSub'),
        committeeHeading: val('scHomeCommitteeHeading'),
        committeeSubheading: val('scHomeCommitteeSub')
      },
      guidelines: {
        heroTitle: val('scGlHeroTitle'),
        heroSubtitle: val('scGlHeroSubtitle'),
        templatesIntro: val('scGlTemplatesIntro'),
        fileExamplePrimary: val('scGlFileExample1'),
        fileExampleSecondary: val('scGlFileExample2'),
        stages,
        stagesFootnote: val('scGlStagesFootnote'),
        abstractRules: lines('scGlAbstractRules'),
        fullPaperSpecs,
        reviewPolicy: lines('scGlReviewPolicy'),
        checklist: lines('scGlChecklist')
      },
      venue: {
        heroTitle: val('scVnHeroTitle'),
        heroLocation: val('scVnHeroLocation'),
        factsDurationLabel: val('scVnDurationLabel'),
        weatherTemp: val('scVnWeatherTemp'),
        weatherLabel: val('scVnWeatherLabel'),
        modeValue: val('scVnModeVal'),
        modeLabel: val('scVnModeLabel'),
        venueSectionHeading: val('scVnSectionHeading'),
        hostTag: val('scVnHostTag'),
        hostName: val('scVnHostName'),
        hostAddress: val('scVnHostAddress'),
        mapEmbedUrl: val('scVnMapUrl'),
        directionsUrl: val('scVnDirectionsUrl'),
        travelHeading: val('scVnTravelHeading'),
        routes,
        stayHeading: val('scVnStayHeading'),
        accommodations,
        accommodationNoteTitle: val('scVnStayNoteTitle'),
        accommodationNoteText: val('scVnStayNoteText'),
        visaHeading: val('scVnVisaHeading'),
        exploreHeading: val('scVnExploreHeading'),
        visaItems: lines('scVnVisaItems'),
        sights
      },
      contact: {
        heroTitle: val('scCtHeroTitle'),
        heroSubtitle: val('scCtHeroSubtitle'),
        secretariatTitle: val('scCtSecretariatTitle'),
        email: val('scCtEmail'),
        phoneDisplay: val('scCtPhoneDisplay'),
        phoneExt: val('scCtPhoneExt'),
        footerPhoneExt: val('scCtFooterExt'),
        addressLines: lines('scCtAddressLines'),
        footerAddress: val('scCtFooterAddress'),
        mapEmbedUrl: val('scCtMapUrl'),
        querySectionTitle: val('scCtQueryTitle'),
        querySectionIntro: val('scCtQueryIntro'),
        organisersHeading: val('scCtOrganisersHeading'),
        organisers
      }
    };
  }

  async function loadSiteContent() {
    showSiteContentNotice('');
    try {
      const sc = await api('/api/staff/site-content');
      populateSiteContentForm(sc);
    } catch (err) {
      showSiteContentNotice(err.message, 'bad');
    }
  }

  function switchSiteContentSubtab(subtab) {
    activeSiteContentSubtab = subtab;
    document.querySelectorAll('.sc-subtab').forEach(btn => {
      const isCur = btn.dataset.scTab === subtab;
      btn.className = isCur ? 'btn btn--sm btn--primary sc-subtab' : 'btn btn--sm btn--ghost sc-subtab';
    });
    document.querySelectorAll('.sc-subview').forEach(v => { v.hidden = true; });
    const target = document.getElementById(`scView_${subtab}`);
    if (target) target.hidden = false;
    const bottomSaveWrap = document.getElementById('btnSaveSiteContentBottom')?.closest('.form-actions');
    if (bottomSaveWrap) bottomSaveWrap.hidden = subtab === 'datafile';
  }

  function initSiteContentAdmin() {
    document.querySelectorAll('.sc-subtab').forEach(btn => {
      btn.addEventListener('click', () => switchSiteContentSubtab(btn.dataset.scTab));
    });

    document.getElementById('btnAddStageRow')?.addEventListener('click', () => appendDynamicRow('scStagesList', makeStageRowHtml()));
    document.getElementById('btnAddSpecRow')?.addEventListener('click', () => appendDynamicRow('scSpecsList', makeSpecRowHtml()));
    document.getElementById('btnAddRouteRow')?.addEventListener('click', () => appendDynamicRow('scRoutesList', makeRouteRowHtml()));
    document.getElementById('btnAddStayRow')?.addEventListener('click', () => appendDynamicRow('scStaysList', makeTwoColRowHtml({}, 'sc-stay-name', 'sc-stay-details', 'Hotel Name', 'Location / Tier')));
    document.getElementById('btnAddSightRow')?.addEventListener('click', () => appendDynamicRow('scSightsList', makeTwoColRowHtml({}, 'sc-sight-name', 'sc-sight-desc', 'Landmark', 'Description')));
    document.getElementById('btnAddOrganiserRow')?.addEventListener('click', () => appendDynamicRow('scOrganisersList', makeOrganiserRowHtml()));

    async function saveSiteContentFromForm() {
      const topBtn = document.getElementById('btnSaveSiteContentTop');
      const botBtn = document.getElementById('btnSaveSiteContentBottom');
      [topBtn, botBtn].forEach(b => { if (b) { b.disabled = true; b.textContent = 'Saving...'; } });
      showSiteContentNotice('');
      try {
        const payload = collectSiteContentPayload();
        const res = await api('/api/staff/site-content', { method: 'PUT', body: payload });
        populateSiteContentForm(res.content);
        showSiteContentNotice('All website content saved and synchronized across all pages, APIs, and ConferAI.', 'ok');
        showToast('Website content saved & synchronized!', 'ok');
      } catch (err) {
        showSiteContentNotice(err.message, 'bad');
        showToast(err.message, 'bad');
      } finally {
        [topBtn, botBtn].forEach(b => { if (b) { b.disabled = false; b.textContent = 'Save All Website Content'; } });
      }
    }

    document.getElementById('siteContentForm')?.addEventListener('submit', event => {
      event.preventDefault();
      saveSiteContentFromForm();
    });
    document.getElementById('btnSaveSiteContentTop')?.addEventListener('click', saveSiteContentFromForm);

    document.getElementById('btnSyncSiteContent')?.addEventListener('click', async () => {
      const btn = document.getElementById('btnSyncSiteContent');
      if (btn) { btn.disabled = true; btn.textContent = 'Syncing...'; }
      try {
        const res = await api('/api/staff/site-content/sync', { method: 'POST' });
        populateSiteContentForm(res.content);
        showSiteContentNotice('All collections (tracks, organizing committee, settings) and ConferAI knowledge base synchronized.', 'ok');
        showToast('Data & AI KB synchronized.', 'ok');
      } catch (err) {
        showSiteContentNotice(err.message, 'bad');
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'Sync Data & AI KB'; }
      }
    });

    document.getElementById('btnDownloadSiteJson')?.addEventListener('click', () => {
      const raw = document.getElementById('scRawJsonTextarea')?.value || JSON.stringify(siteContentCache || {}, null, 2);
      const blob = new Blob([raw], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'site_content.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    });

    document.getElementById('btnApplyRawSiteJson')?.addEventListener('click', async () => {
      const btn = document.getElementById('btnApplyRawSiteJson');
      const rawText = document.getElementById('scRawJsonTextarea')?.value || '';
      let parsed;
      try {
        parsed = JSON.parse(rawText);
      } catch (err) {
        showSiteContentNotice(`Invalid JSON: ${err.message}`, 'bad');
        return;
      }
      if (btn) { btn.disabled = true; btn.textContent = 'Applying...'; }
      try {
        const res = await api('/api/staff/site-content', { method: 'PUT', body: parsed });
        populateSiteContentForm(res.content);
        showSiteContentNotice('site_content.json applied and synchronized across the portal.', 'ok');
        showToast('JSON data applied & synchronized.', 'ok');
      } catch (err) {
        showSiteContentNotice(err.message, 'bad');
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'Apply & Save JSON'; }
      }
    });

    document.getElementById('btnResetSiteContentStep1')?.addEventListener('click', () => {
      document.getElementById('scResetConfirmBar').hidden = false;
      document.getElementById('btnResetSiteContentStep1').hidden = true;
    });
    document.getElementById('btnResetSiteContentCancel')?.addEventListener('click', () => {
      document.getElementById('scResetConfirmBar').hidden = true;
      document.getElementById('btnResetSiteContentStep1').hidden = false;
    });
    document.getElementById('btnResetSiteContentConfirm')?.addEventListener('click', async () => {
      const btn = document.getElementById('btnResetSiteContentConfirm');
      btn.disabled = true;
      try {
        const res = await api('/api/staff/site-content/reset', { method: 'POST' });
        populateSiteContentForm(res.content);
        document.getElementById('scResetConfirmBar').hidden = true;
        document.getElementById('btnResetSiteContentStep1').hidden = false;
        showSiteContentNotice('Website content reset to official defaults and synchronized.', 'ok');
        showToast('Website content reset to defaults.', 'ok');
      } catch (err) {
        showSiteContentNotice(err.message, 'bad');
      } finally {
        btn.disabled = false;
      }
    });
  }

  // ========================================================
  // AI CHATBOT CONTROL CENTER (ADMIN ONLY)
  // ========================================================
  let kbDocumentsCache = [];

  function showCbAlert(msg, isBad = false) {
    const alertBox = document.getElementById('cbAlert');
    if (!alertBox) return;
    alertBox.className = `notice notice--${isBad ? 'bad' : 'ok'}`;
    alertBox.textContent = msg;
    alertBox.hidden = false;
    alertBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    setTimeout(() => { alertBox.hidden = true; }, 5000);
  }

  function initChatbotAdmin() {
    document.querySelectorAll('.cb-subtab').forEach(btn => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.cbTab;
        activeChatbotSubtab = tab;
        document.querySelectorAll('.cb-subtab').forEach(b => {
          b.className = b === btn ? 'btn btn--sm btn--primary cb-subtab' : 'btn btn--sm btn--ghost cb-subtab';
        });
        document.querySelectorAll('.cb-subview').forEach(v => { v.hidden = true; });
        const viewEl = document.getElementById(`cbView_${tab}`);
        if (viewEl) viewEl.hidden = false;
        loadChatbotSubtab(tab);
      });
    });

    document.getElementById('cbSettingsForm')?.addEventListener('submit', async event => {
      event.preventDefault();
      const payload = {
        enabled: document.getElementById('cbEnabled')?.checked,
        systemPrompt: document.getElementById('cbSystemPrompt')?.value.trim(),
        topK: Number(document.getElementById('cbTopK')?.value) || 4,
        similarityThreshold: Number(document.getElementById('cbSimThreshold')?.value) || 0.15
      };
      try {
        await api('/api/chatbot/admin/settings', { method: 'PUT', body: payload });
        showCbAlert('Chatbot settings saved successfully.');
      } catch (err) {
        showCbAlert(err.message, true);
      }
    });

    document.getElementById('btnUploadDoc')?.addEventListener('click', () => {
      document.getElementById('cbUploadNotice').hidden = true;
      cbUploadModal.showModal();
    });

    document.getElementById('btnReindexAll')?.addEventListener('click', async () => {
      if (!confirm('Re-index all documents in the knowledge base?')) return;
      try {
        await api('/api/chatbot/admin/documents/reindex-all', { method: 'POST' });
        showCbAlert('Knowledge base re-indexed successfully.');
        loadKnowledgeBaseTab();
      } catch (err) {
        showCbAlert(err.message, true);
      }
    });

    document.getElementById('cbUploadForm')?.addEventListener('submit', async event => {
      event.preventDefault();
      const fileInput = document.getElementById('cbUploadFile');
      if (!fileInput.files.length) return;
      const formData = new FormData();
      formData.append('file', fileInput.files[0]);
      formData.append('title', document.getElementById('cbUploadDocTitle').value.trim());
      formData.append('category', document.getElementById('cbUploadCategory').value);
      formData.append('priority', document.getElementById('cbUploadPriority').value);

      try {
        const res = await fetch('/api/chatbot/admin/documents/upload', { method: 'POST', body: formData });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Upload failed');
        cbUploadModal.close();
        showCbAlert(`Document "${data.document.title}" uploaded and indexed into ${data.document.chunkCount} chunks.`);
        loadKnowledgeBaseTab();
      } catch (err) {
        document.getElementById('cbUploadNotice').textContent = err.message;
        document.getElementById('cbUploadNotice').hidden = false;
      }
    });

    document.getElementById('btnClearConvLogs')?.addEventListener('click', async () => {
      if (!confirm('Clear all conversation audit logs?')) return;
      try {
        await api('/api/chatbot/admin/conversations', { method: 'DELETE' });
        showCbAlert('Conversation logs cleared.');
        loadConversationsTab();
      } catch (err) { showCbAlert(err.message, true); }
    });
  }

  async function loadChatbotSubtab(tab) {
    if (tab === 'overview') await loadOverviewTab();
    else if (tab === 'settings') await loadSettingsTab();
    else if (tab === 'knowledge') await loadKnowledgeBaseTab();
    else if (tab === 'providers') await loadProvidersTab();
    else if (tab === 'conversations') await loadConversationsTab();
  }

  async function loadOverviewTab() {
    try {
      const data = await api('/api/chatbot/admin/dashboard');
      document.getElementById('kpiTotalConv').textContent = data.analytics.totalConversations || 0;
      document.getElementById('kpiTotalMsgs').textContent = data.analytics.totalMessages || 0;
      document.getElementById('kpiTodayMsgs').textContent = data.analytics.todayMessages || 0;
      document.getElementById('kpiAvgLatency').textContent = `${data.analytics.avgResponseTimeMs || 0} ms`;
      document.getElementById('kpiFallbacks').textContent = data.analytics.fallbackUsageCount || 0;
      document.getElementById('kpiTotalDocs').textContent = data.knowledgeBase.totalDocs || 0;
      document.getElementById('kpiIndexedChunks').textContent = data.knowledgeBase.totalChunks || 0;
      document.getElementById('kpiFailedJobs').textContent = data.knowledgeBase.failedDocs || 0;

      const provRows = document.getElementById('cbProviderHealthRows');
      if (provRows && Array.isArray(data.providers)) {
        provRows.innerHTML = data.providers.map(p => `
          <tr>
            <td><strong>#${p.priority}</strong></td>
            <td><strong>${e(p.name)}</strong></td>
            <td><code>${e(p.model)}</code></td>
            <td>${p.enabled ? (p.hasKey ? '<span class="pill pill--ok">Ready</span>' : '<span class="pill pill--warn">No Key</span>') : '<span class="pill pill--bad">Disabled</span>'}</td>
            <td>${p.stats?.lastResponseTimeMs ? `${p.stats.lastResponseTimeMs} ms` : '—'}</td>
            <td>${p.stats?.totalRequests || 0} (${p.stats?.successfulRequests || 0} ok)</td>
            <td>${p.stats?.failedRequests ? `<strong style="color:var(--red)">${p.stats.failedRequests}</strong>` : '0'}</td>
            <td><span class="muted small">${e(p.stats?.lastError || 'None')}</span></td>
          </tr>
        `).join('');
      }
    } catch { /* optional */ }
  }

  async function loadSettingsTab() {
    try {
      const data = await api('/api/chatbot/admin/settings');
      document.getElementById('cbEnabled').checked = data.enabled !== false;
      document.getElementById('cbSystemPrompt').value = data.systemPrompt || '';
      document.getElementById('cbTopK').value = data.topK || 4;
      document.getElementById('cbSimThreshold').value = data.similarityThreshold || 0.15;
    } catch (err) { showCbAlert(err.message, true); }
  }

  async function loadKnowledgeBaseTab() {
    try {
      kbDocumentsCache = await api('/api/chatbot/admin/documents');
      const tbody = document.getElementById('cbDocRows');
      if (!tbody) return;
      if (!kbDocumentsCache.length) {
        tbody.innerHTML = '<tr><td colspan="7" class="empty">No knowledge documents indexed yet.</td></tr>';
        return;
      }
      tbody.innerHTML = kbDocumentsCache.map(d => `
        <tr>
          <td><strong>${e(d.title)}</strong></td>
          <td><span class="small muted">${e(d.category || 'General')}</span></td>
          <td><span class="id-chip small">${e(d.type || 'doc')}</span></td>
          <td><strong>${d.chunkCount || 0}</strong></td>
          <td><time class="muted small">${formatDate(d.updatedAt || d.createdAt)}</time></td>
          <td>${d.enabled ? '<span class="pill pill--ok">Indexed</span>' : '<span class="pill pill--warn">Disabled</span>'}</td>
          <td>
            <div style="display:flex;gap:0.35rem;">
              <button type="button" class="btn btn--ghost btn--sm btn-cb-chunks" data-id="${e(d.id)}">Chunks</button>
              ${!d.isCore ? `<button type="button" class="btn btn--ghost btn--sm btn-cb-del" data-id="${e(d.id)}" style="color:var(--red)">&times;</button>` : ''}
            </div>
          </td>
        </tr>
      `).join('');

      tbody.querySelectorAll('.btn-cb-chunks').forEach(b => {
        b.addEventListener('click', async () => {
          const res = await api(`/api/chatbot/admin/documents/${encodeURIComponent(b.dataset.id)}/chunks`);
          document.getElementById('cbChunksId').textContent = b.dataset.id;
          document.getElementById('cbChunksTitle').textContent = res.document.title;
          document.getElementById('cbChunksBody').innerHTML = (res.chunks || []).map((c, i) => `
            <div class="card card--flat" style="padding:0.75rem;background:var(--tint);font-size:0.85rem;">
              <strong>Chunk #${i + 1} &middot; Section: ${e(c.section || '')}</strong>
              <div style="margin-top:0.25rem;white-space:pre-wrap;">${e(c.text)}</div>
            </div>
          `).join('');
          cbChunksModal.showModal();
        });
      });

      tbody.querySelectorAll('.btn-cb-del').forEach(b => {
        b.addEventListener('click', async () => {
          if (!confirm('Delete this knowledge document?')) return;
          await api(`/api/chatbot/admin/documents/${encodeURIComponent(b.dataset.id)}`, { method: 'DELETE' });
          loadKnowledgeBaseTab();
        });
      });
    } catch (err) { showCbAlert(err.message, true); }
  }

  let adminProvidersCache = [];

  async function loadProvidersTab() {
    try {
      adminProvidersCache = await api('/api/chatbot/admin/providers');
      const tbody = document.getElementById('cbProviderConfigRows');
      if (!tbody) return;
      if (!adminProvidersCache.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="empty">No AI inference providers configured.</td></tr>';
        return;
      }
      tbody.innerHTML = adminProvidersCache.map(p => `
        <tr>
          <td><strong>#${p.priority}</strong></td>
          <td>
            <strong>${e(p.name)}</strong>
            <br><span class="muted small">${e(p.baseUrl || '')}</span>
          </td>
          <td><code>${e(p.model)}</code></td>
          <td>
            ${p.hasKey
          ? `<span class="pill pill--ok small" title="API key is safely stored and active">Configured (${e(p.apiKey || '••••')})</span>`
          : '<span class="pill pill--warn small">Missing API Key</span>'}
          </td>
          <td>
            ${p.enabled
          ? '<span class="pill pill--ok small">Enabled</span>'
          : '<span class="pill pill--bad small">Disabled</span>'}
          </td>
          <td>
            <div style="display:flex;gap:0.35rem;flex-wrap:wrap;">
              <button type="button" class="btn btn--primary btn--sm btn-edit-provider" data-id="${e(p.id)}">Edit</button>
              <button type="button" class="btn btn--ghost btn--sm btn-test-provider" data-id="${e(p.id)}">Test</button>
            </div>
          </td>
        </tr>
      `).join('');

      tbody.querySelectorAll('.btn-edit-provider').forEach(b => {
        b.addEventListener('click', () => openEditProviderModal(b.dataset.id));
      });

      tbody.querySelectorAll('.btn-test-provider').forEach(b => {
        b.addEventListener('click', async () => {
          const btn = b;
          const origText = btn.textContent;
          btn.disabled = true;
          btn.textContent = 'Testing...';
          try {
            const res = await api(`/api/chatbot/admin/providers/${encodeURIComponent(btn.dataset.id)}/test`, { method: 'POST' });
            if (res.success) {
              showToast(`Connection successful (${res.model}, ${res.latencyMs}ms).`, 'ok');
            } else {
              showToast(`Connection failed: ${res.error || 'Unknown error'}`, 'bad');
            }
          } catch (err) {
            showToast(`Provider test error: ${err.message}`, 'bad');
          } finally {
            btn.disabled = false;
            btn.textContent = origText;
          }
        });
      });
    } catch (err) { showCbAlert(err.message, true); }
  }

  function openEditProviderModal(providerId) {
    const p = (adminProvidersCache || []).find(x => x.id === providerId);
    if (!p) {
      console.warn('Provider not found in cache:', providerId);
      return;
    }

    const modal = document.getElementById('cbEditProviderModal');
    if (!modal) {
      console.error('Modal #cbEditProviderModal not found in DOM');
      return;
    }

    const notice = document.getElementById('cbEditProviderNotice');
    const testBox = document.getElementById('cbTestResultBox');
    if (notice) notice.hidden = true;
    if (testBox) testBox.hidden = true;

    const idInput = document.getElementById('editProviderId');
    if (idInput) idInput.value = p.id;

    const chip = document.getElementById('editProviderChip') || document.getElementById('cbEditProviderChip');
    if (chip) chip.textContent = (p.id || '').toUpperCase();

    const titleEl = document.getElementById('cbProviderModalTitle');
    if (titleEl) titleEl.textContent = `Configure ${p.name || p.id}`;

    const nameInput = document.getElementById('editProviderName');
    if (nameInput) nameInput.value = p.name || '';

    const priorityInput = document.getElementById('editProviderPriority');
    if (priorityInput) priorityInput.value = p.priority || 1;

    const baseUrlInput = document.getElementById('editProviderBaseUrl');
    if (baseUrlInput) baseUrlInput.value = p.baseUrl || '';

    const enabledInput = document.getElementById('editProviderEnabled');
    if (enabledInput) enabledInput.checked = Boolean(p.enabled);

    const apiKeyInput = document.getElementById('editProviderApiKey');
    if (apiKeyInput) {
      apiKeyInput.value = '';
      apiKeyInput.type = 'password';
    }

    const toggleBtn = document.getElementById('btnToggleApiKeyVisibility');
    if (toggleBtn) toggleBtn.textContent = 'Show';

    const keyMaskedSpan = document.getElementById('editProviderKeyMasked');
    if (keyMaskedSpan) {
      if (p.hasKey) {
        keyMaskedSpan.className = 'pill pill--ok small';
        keyMaskedSpan.textContent = `Configured (${p.apiKey || '••••••••'})`;
      } else {
        keyMaskedSpan.className = 'pill pill--warn small';
        keyMaskedSpan.textContent = 'Not Configured (Missing Key)';
      }
    }

    // Populate model dropdown with available models for this provider
    const modelSelect = document.getElementById('editProviderModelSelect');
    const customModelInput = document.getElementById('editProviderModelCustom');
    const available = p.modelsAvailable || [];

    // Add common models based on provider if list is short
    const providerDefaults = {
      openrouter: ['x-ai/grok-2', 'meta-llama/llama-3.3-70b-instruct', 'google/gemini-2.5-flash', 'liquid/lfm-2.5-2.6b:free'],
      mistral: ['mistral-small-latest', 'mistral-medium-latest', 'mistral-large-latest', 'open-mistral-7b'],
      groq: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'mixtral-8x7b-32768', 'qwen/qwen3.8-27b'],
      cerebras: ['llama3.1-70b', 'llama3.1-8b'],
      custom: ['gpt-4o-mini', 'gpt-4o']
    };
    const combinedModels = [...new Set([...available, ...(providerDefaults[p.id] || [])])];

    if (modelSelect) {
      modelSelect.innerHTML = combinedModels.map(m => `<option value="${e(m)}"${m === p.model ? ' selected' : ''}>${e(m)}</option>`).join('') +
        `<option value="__custom__"${!combinedModels.includes(p.model) ? ' selected' : ''}>-- Custom Model Identifier --</option>`;

      modelSelect.onchange = () => {
        if (modelSelect.value === '__custom__') {
          if (customModelInput) {
            customModelInput.focus();
            customModelInput.select();
          }
        } else {
          if (customModelInput) customModelInput.value = modelSelect.value;
        }
      };
    }

    if (customModelInput) {
      customModelInput.value = p.model || '';
      customModelInput.oninput = () => {
        if (modelSelect) {
          if ([...modelSelect.options].some(opt => opt.value === customModelInput.value)) {
            modelSelect.value = customModelInput.value;
          } else {
            modelSelect.value = '__custom__';
          }
        }
      };
    }

    if (typeof modal.showModal === 'function') {
      modal.showModal();
    } else {
      modal.removeAttribute('hidden');
      modal.setAttribute('open', '');
    }
  }

  // Set up provider modal event listeners (API key toggle, test connection, save)
  const btnToggleApiKey = document.getElementById('btnToggleApiKeyVisibility');
  const apiKeyInput = document.getElementById('editProviderApiKey');
  btnToggleApiKey?.addEventListener('click', () => {
    if (!apiKeyInput) return;
    const isPass = apiKeyInput.type === 'password';
    apiKeyInput.type = isPass ? 'text' : 'password';
    btnToggleApiKey.textContent = isPass ? 'Hide' : 'Show';
  });

  document.getElementById('btnTestProvider')?.addEventListener('click', async () => {
    const testBox = document.getElementById('cbTestResultBox');
    const btn = document.getElementById('btnTestProvider');
    const providerId = document.getElementById('editProviderId')?.value;
    const newKey = document.getElementById('editProviderApiKey')?.value.trim();

    if (!providerId) return;

    if (testBox) testBox.hidden = true;
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Testing connection...';
    }

    // If admin entered a new key in the input, temporarily save it first before testing
    if (newKey) {
      try {
        const selectedModel = document.getElementById('editProviderModelSelect')?.value;
        const customModel = document.getElementById('editProviderModelCustom')?.value.trim();
        const testModel = (selectedModel === '__custom__' || !selectedModel) ? customModel : (customModel || selectedModel);

        await api(`/api/chatbot/admin/providers/${encodeURIComponent(providerId)}`, {
          method: 'PUT',
          body: {
            apiKey: newKey,
            model: testModel,
            baseUrl: document.getElementById('editProviderBaseUrl')?.value.trim()
          }
        });
      } catch (err) {
        if (testBox) {
          testBox.className = 'notice notice--bad';
          testBox.textContent = `Could not update credentials for test: ${err.message}`;
          testBox.hidden = false;
        }
        if (btn) {
          btn.disabled = false;
          btn.textContent = '⚡ Test Live Connection';
        }
        return;
      }
    }

    try {
      const res = await api(`/api/chatbot/admin/providers/${encodeURIComponent(providerId)}/test`, { method: 'POST' });
      if (testBox) {
        if (res.success) {
          testBox.className = 'notice notice--ok';
          testBox.innerHTML = `<strong>✓ Connection Verified!</strong><br>Model: <code>${e(res.model)}</code> &middot; Latency: <strong>${res.latencyMs}ms</strong><br><span class="small muted">Sample reply: "${e(res.response || 'SITED_OK')}"</span>`;
        } else {
          testBox.className = 'notice notice--bad';
          testBox.innerHTML = `<strong>✕ Connection Failed:</strong> ${e(res.error || 'Provider rejected request.')}`;
        }
      }
    } catch (err) {
      if (testBox) {
        testBox.className = 'notice notice--bad';
        testBox.textContent = `Test Error: ${err.message}`;
      }
    } finally {
      if (testBox) testBox.hidden = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = '⚡ Test Live Connection';
      }
    }
  });

  document.getElementById('cbEditProviderForm')?.addEventListener('submit', async event => {
    event.preventDefault();
    const notice = document.getElementById('cbEditProviderNotice');
    const saveBtn = document.getElementById('btnSaveProvider');
    const providerId = document.getElementById('editProviderId')?.value;

    if (!providerId) {
      if (notice) {
        notice.textContent = 'No provider selected.';
        notice.hidden = false;
      }
      return;
    }

    const selectedModelChoice = document.getElementById('editProviderModelSelect')?.value;
    const customModelValue = document.getElementById('editProviderModelCustom')?.value.trim();
    const chosenModel = (selectedModelChoice === '__custom__' || !selectedModelChoice) ? customModelValue : (customModelValue || selectedModelChoice);

    if (!chosenModel) {
      if (notice) {
        notice.textContent = 'Please select or specify an AI model identifier.';
        notice.hidden = false;
      }
      return;
    }

    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving...';
    }
    if (notice) notice.hidden = true;

    try {
      const body = {
        name: document.getElementById('editProviderName')?.value.trim(),
        priority: Number(document.getElementById('editProviderPriority')?.value) || 1,
        baseUrl: document.getElementById('editProviderBaseUrl')?.value.trim(),
        model: chosenModel,
        enabled: Boolean(document.getElementById('editProviderEnabled')?.checked)
      };

      const newKey = document.getElementById('editProviderApiKey')?.value.trim();
      if (newKey) {
        body.apiKey = newKey;
      }

      await api(`/api/chatbot/admin/providers/${encodeURIComponent(providerId)}`, {
        method: 'PUT',
        body
      });

      const modal = document.getElementById('cbEditProviderModal');
      if (modal) {
        if (typeof modal.close === 'function') modal.close();
        else {
          modal.removeAttribute('open');
          modal.setAttribute('hidden', '');
        }
      }
      showCbAlert(`Configuration for ${body.name || providerId} updated successfully!`);
      await loadProvidersTab();
      await loadChatbotDashboard();
    } catch (err) {
      if (notice) {
        notice.textContent = err.message;
        notice.hidden = false;
      }
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save Configuration';
      }
    }
  });

  async function loadConversationsTab() {
    try {
      const data = await api('/api/chatbot/admin/conversations?limit=60');
      const tbody = document.getElementById('cbConvRows');
      if (!tbody) return;
      const convs = data.conversations || [];
      if (!convs.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="empty">No conversations logged yet.</td></tr>';
        return;
      }
      tbody.innerHTML = convs.map(c => `
        <tr>
          <td><time class="muted small">${formatDate(c.timestamp)}</time></td>
          <td><strong>${e((c.userQuery || '').slice(0, 45))}</strong></td>
          <td><span class="small muted">${e((c.botResponse || '').slice(0, 50))}&hellip;</span></td>
          <td><span class="pill pill--info small">${e(c.providerName || c.provider || '')}</span></td>
          <td>${c.responseTimeMs ? `${c.responseTimeMs}ms` : '—'}</td>
          <td>${(c.sources || []).length}</td>
        </tr>
      `).join('');
    } catch (err) { showCbAlert(err.message, true); }
  }

  // Initial load
  load();
});
