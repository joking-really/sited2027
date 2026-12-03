// SITED 2027 Unified Multi-Role Conference Portal Dashboard
// Supports: Admin, Track Chair, Reviewer, and Author roles.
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
  const authorDrawer = document.getElementById('authorDrawer');
  const notifModal = document.getElementById('notifModal');
  const profileModal = document.getElementById('profileModal');
  const addUserModal = document.getElementById('addUserModal');
  const deleteUserModal = document.getElementById('deleteUserModal');
  const addTrackModal = document.getElementById('addTrackModal');
  const cbUploadModal = document.getElementById('cbUploadModal');
  const cbUrlModal = document.getElementById('cbUrlModal');
  const cbChunksModal = document.getElementById('cbChunksModal');
  const cbConvModal = document.getElementById('cbConvModal');
  const cbEditProviderModal = document.getElementById('cbEditProviderModal');

  let me;
  let meta;
  let items = [];
  let reviewers = [];
  const initialParams = new URLSearchParams(window.location.search);
  const ALLOWED_ADMIN_TABS = new Set(['submissions', 'overview', 'users', 'tracks', 'logs', 'queries', 'chatbot', 'settings']);
  const requestedAdminTab = (initialParams.get('tab') || '').trim();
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
        } else if (activeAdminTab === 'logs') {
          await loadActivityLogs();
        } else if (activeAdminTab === 'queries') {
          await loadContactQueries();
        } else if (activeAdminTab === 'submissions') {
          renderAdminSubmissionsRows();
          if (drawer && drawer.open && openId) {
            openAdminDrawer(openId);
          }
        }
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
    drawer, screeningModal, reviewModal, assignReviewerModal,
    authorDrawer, notifModal, profileModal, addUserModal, deleteUserModal,
    addTrackModal, cbUploadModal, cbUrlModal, cbChunksModal, cbConvModal, cbEditProviderModal
  ].filter(Boolean);
  for (const dialog of allDialogs) {
    dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  }

  drawer?.addEventListener('close', () => { openId = null; });
  authorDrawer?.addEventListener('close', () => { currentAuthorSubId = null; });

  // Setup Notifications & Profile
  setupNotifications();
  setupProfileModal();

  // Load appropriate role view
  async function load() {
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
        renderTrackChair();
      } else if (me.role === 'reviewer') {
        items = await api('/api/staff/reviewer/assignments');
        renderReviewer();
      } else if (me.role === 'admin') {
        [items, reviewers] = await Promise.all([
          api('/api/staff/submissions'),
          api('/api/staff/reviewers').catch(() => [])
        ]);
        renderAdmin();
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

  function renderAdmin() {
    document.getElementById('dashTitle').textContent = 'Conference Administration';
    document.getElementById('roleLabel').textContent = 'Administrator';
    document.getElementById('adminContainer').hidden = false;
    document.getElementById('trackChairContainer').hidden = true;
    document.getElementById('reviewerContainer').hidden = true;
    document.getElementById('authorContainer').hidden = true;

    setupAdminTabsNav();
    switchAdminTab(activeAdminTab);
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
      for (const el of [status, theme, document.getElementById('search')]) {
        el.addEventListener('input', renderAdminSubmissionsRows);
      }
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
      const trackSelect = document.getElementById('newUserTracks');
      const trks = await api('/api/staff/tracks').catch(() => []);
      trackSelect.innerHTML = '<option value="">-- None / General --</option>' + trks.map(t => `<option value="${e(t.title)}">${e(t.no || '')} - ${e(t.title)}</option>`).join('');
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
      const trackSelect = document.getElementById('newUserTracks');
      const trks = await api('/api/staff/tracks').catch(() => []);
      trackSelect.innerHTML = '<option value="">-- General / Multi-disciplinary --</option>' + trks.map(t => `<option value="${e(t.title)}">${e(t.no || '')} - ${e(t.title)}</option>`).join('');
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
        const body = {
          username,
          role: document.getElementById('newUserRole').value,
          name,
          email,
          password,
          affiliation: document.getElementById('newUserAffiliation').value.trim(),
          department: document.getElementById('newUserDept').value.trim(),
          tracks: document.getElementById('newUserTracks').value ? [document.getElementById('newUserTracks').value] : []
        };
        await api('/api/staff/users', { method: 'POST', body });
        addUserModal.close();
        showToast('User account created successfully.', 'ok');
        loadAdminUsers();
      } catch (err) {
        nBox.textContent = err.message;
        nBox.hidden = false;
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

      // Load track chairs for assign dropdown
      const usersList = await api('/api/staff/users').catch(() => []);
      const chairs = usersList.filter(u => u.role === 'track_chair' || u.role === 'admin');
      const chairSelect = document.getElementById('trackChairUser');
      chairSelect.innerHTML = '<option value="">-- None Appointed Yet --</option>' + chairs.map(c => `<option value="${e(c.username)}">${e(c.name || c.username)} (${c.username})</option>`).join('');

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
          chairUsername: chairUserVal,
          chairAccount: chairUserVal,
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
          // Image was explicitly removed
          await api(`/api/staff/tracks/${encodeURIComponent(targetId)}/picture`, { method: 'DELETE' }).catch(() => { });
        }

        addTrackModal.close();
        loadAdminTracks();
      } catch (err) {
        nBox.textContent = err.message;
        nBox.hidden = false;
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save Track';
      }
    });

    // User filters
    document.getElementById('userSearch')?.addEventListener('input', renderAdminUserRows);
    document.getElementById('userRoleFilter')?.addEventListener('change', renderAdminUserRows);
    document.getElementById('userStatusFilter')?.addEventListener('change', renderAdminUserRows);

    initChatbotAdmin();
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
    else if (tab === 'logs') loadActivityLogs();
    else if (tab === 'queries') loadContactQueries();
    else if (tab === 'chatbot') loadChatbotSubtab(activeChatbotSubtab);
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
        const msg = `SMTP verification skipped (${res.reason || 'disabled'}).`;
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
      return;
    }

    tbody.innerHTML = shown.map(s => {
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
    if (openId) openAdminDrawer(openId);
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
    try {
      adminUsersCache = await api('/api/staff/users');
      renderAdminUserRows();
    } catch (err) {
      document.getElementById('userRows').innerHTML = `<tr><td colspan="9" class="notice notice--bad">${e(err.message)}</td></tr>`;
    }
  }

  function renderAdminUserRows() {
    const search = (document.getElementById('userSearch')?.value || '').trim().toLowerCase();
    const roleVal = document.getElementById('userRoleFilter')?.value || '';
    const statusVal = document.getElementById('userStatusFilter')?.value || '';

    const filtered = adminUsersCache.filter(u => {
      if (roleVal && u.role !== roleVal) return false;
      if (statusVal === 'active' && u.active === false) return false;
      if (statusVal === 'inactive' && u.active !== false) return false;
      if (!search) return true;
      return [u.username, u.name, u.email, u.affiliation].join(' ').toLowerCase().includes(search);
    });

    const tbody = document.getElementById('userRows');
    if (!filtered.length) {
      tbody.innerHTML = '<tr><td colspan="9" class="empty">No users match the criteria.</td></tr>';
      return;
    }

    tbody.innerHTML = filtered.map(u => {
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

      const rawTracks = (u.tracks || (u.track ? [u.track] : [])).join(', ');
      const tracksHtml = rawTracks ? e(rawTracks) : '<span class="muted">—</span>';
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
            <button type="button" class="btn btn--ghost btn--sm btn-toggle-user" data-user="${e(u.username)}" data-active="${u.active !== false}">
              ${u.active !== false ? 'Deactivate' : 'Activate'}
            </button>
            <button type="button" class="btn btn--ghost btn--sm btn-reset-pw" data-user="${e(u.username)}">Reset PW</button>
            <button type="button" class="btn btn--ghost btn--sm btn-delete-user" data-user="${e(u.username)}" style="color:var(--red);"${isSelf ? ' disabled title="Cannot delete your own active account"' : ''}>Delete</button>
          </div>
        </td>
      </tr>`;
    }).join('');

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
      b.addEventListener('click', async () => {
        const username = b.dataset.user;
        const newPw = prompt(`Enter new password for ${username} (min 6 characters):`);
        if (!newPw) return;
        try {
          await api(`/api/staff/users/${encodeURIComponent(username)}/reset-password`, { method: 'POST', body: { newPassword: newPw } });
          showToast(`Password for ${username} has been updated.`, 'ok');
        } catch (err) { showToast(err.message, 'bad'); }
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

      tbody.innerHTML = adminTracksCache.map(t => `
        <tr>
          <td><strong>${e(t.no || '')}</strong></td>
          <td>
            <div style="width:48px;height:32px;border-radius:4px;overflow:hidden;background:#e2e8f0;border:1px solid var(--line);display:flex;align-items:center;justify-content:center;">
              ${t.image ? `<img src="${e(t.image)}" alt="" style="width:100%;height:100%;object-fit:cover;">` : '<span style="font-size:0.65rem;color:var(--muted);">No Pic</span>'}
            </div>
          </td>
          <td><strong>${e((t.title || '').replace(/^track\s*\d+[\.\:\-]?\s*/i, '').replace(/^\d+[\.\:\-]?\s*/, '').trim())}</strong><br><span class="muted small">${e(t.summary || '')}</span></td>
          <td>${e(t.chair || t.chairName || '—')}</td>
          <td><code>${e(t.chairUsername || '—')}</code></td>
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
        </tr>
      `).join('');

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

          const usersList = await api('/api/staff/users').catch(() => []);
          const chairs = usersList.filter(u => u.role === 'track_chair' || u.role === 'admin');
          const chairSelect = document.getElementById('trackChairUser');
          chairSelect.innerHTML = '<option value="">-- None Appointed --</option>' + chairs.map(c => `<option value="${e(c.username)}"${c.username === track.chairUsername ? ' selected' : ''}>${e(c.name || c.username)} (${c.username})</option>`).join('');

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

  // Admin Activity Logs
  async function loadActivityLogs() {
    try {
      const logs = await api('/api/staff/activity-logs?limit=100');
      const tbody = document.getElementById('activityLogRows');
      if (!logs.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="empty">No audit activity logged yet.</td></tr>';
        return;
      }
      tbody.innerHTML = logs.map(l => {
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
    } catch (err) {
      document.getElementById('activityLogRows').innerHTML = `<tr><td colspan="6" class="notice notice--bad">${e(err.message)}</td></tr>`;
    }
  }

  async function loadContactQueries() {
    const tbody = document.getElementById('contactQueryRows');
    if (!tbody) return;
    try {
      const queries = await api('/api/contact/queries');
      if (!queries.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="empty">No contact inquiries submitted yet.</td></tr>';
        return;
      }
      tbody.innerHTML = queries.map(q => `
        <tr>
          <td style="white-space:nowrap;"><time class="small muted">${formatDate(q.createdAt, true)}</time></td>
          <td style="white-space:nowrap;"><span class="id-chip small">${e(q.id)}</span></td>
          <td><strong>${e(q.name)}</strong><br><a class="small" href="mailto:${e(q.email)}">${e(q.email)}</a></td>
          <td style="white-space:nowrap;">${q.submissionId ? `<span class="id-chip small">${e(q.submissionId)}</span>` : '<span class="muted small">—</span>'}</td>
          <td class="small"><strong>${e(q.category)}</strong></td>
          <td class="small" style="white-space:pre-line;word-break:break-word;">${e(q.message)}</td>
        </tr>`).join('');
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="6" class="notice notice--bad">${e(err.message)}</td></tr>`;
    }
  }

  // Admin Submission Drawer
  function openAdminDrawer(id) {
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

  function renderTrackChair() {
    const chairTracks = me.tracks || (me.track ? [me.track] : []);
    document.getElementById('dashTitle').textContent = `Track Chair Workspace – ${chairTracks.join(', ') || 'All Assigned Tracks'}`;
    document.getElementById('roleLabel').textContent = 'Track Chair';
    document.getElementById('adminContainer').hidden = true;
    document.getElementById('trackChairContainer').hidden = false;
    document.getElementById('reviewerContainer').hidden = true;
    document.getElementById('authorContainer').hidden = true;

    // Track Chair KPIs
    const total = items.length;
    const pendingScreening = items.filter(s => s.status === 'abstract_review').length;
    const fullPaperWaiting = items.filter(s => s.status === 'full_paper_due').length;
    const underReview = items.filter(s => s.status === 'under_review').length;
    const readyForRec = items.filter(s => s.status === 'under_review' && (s.reviews || []).length >= (meta?.minReviews || 2)).length;
    const decided = items.filter(s => ['accepted', 'rejected', 'confirmed'].includes(s.status)).length;

    document.getElementById('tcStats').innerHTML = [
      { label: 'Total Track Papers', count: total },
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

    // Search, filter, and modal listeners
    if (!tcListenersSetup) {
      document.getElementById('tcSearch')?.addEventListener('input', renderTrackChairRows);
      document.getElementById('tcFilterStage')?.addEventListener('change', renderTrackChairRows);
      setupTrackChairAssignModal();
      tcListenersSetup = true;
    }
  }

  function renderTrackChairRows() {
    const search = (document.getElementById('tcSearch')?.value || '').trim().toLowerCase();
    const stage = document.getElementById('tcFilterStage')?.value || '';

    const filtered = items.filter(s => {
      if (stage && s.workflowStage !== stage && s.status !== stage) return false;
      if (!search) return true;
      return [s.id, s.title, s.contact?.name, s.authors].join(' ').toLowerCase().includes(search);
    });

    const tbody = document.getElementById('tcRows');
    if (!filtered.length) {
      tbody.innerHTML = '<tr><td colspan="7" class="empty">No submissions match the current track filter.</td></tr>';
      return;
    }

    tbody.innerHTML = filtered.map(s => {
      const asgList = s.reviewerAssignments || [];
      const reviewersPills = asgList.length ? asgList.map(a => `
        <span class="pill small ${a.status === 'review_submitted' ? 'pill--ok' : 'pill--info'}" style="margin:2px;" title="${a.workType === 'screening_only' ? 'Type 1: Screening Only' : 'Type 2: Formal Review'}">
          ${e(a.reviewerName || a.reviewerUsername)} (${a.workType === 'screening_only' ? 'Screen' : 'Review'})
        </span>
      `).join('') : '<span class="muted small">None assigned</span>';

      return `<tr>
        <td><span class="id-chip">${e(s.id)}</span></td>
        <td><strong>${e(s.title)}</strong><br><span class="muted small">${e(s.theme || '')}</span></td>
        <td>${e(s.contact?.name || s.authors || '')}</td>
        <td><time class="muted small">${formatDate(s.createdAt)}</time></td>
        <td>${pill(s.label || s.status, s.tone || '')}</td>
        <td>${reviewersPills}</td>
        <td style="text-align:right;white-space:nowrap;">
          <div style="display:inline-flex;flex-wrap:wrap;gap:0.35rem;justify-content:flex-end;">
            <button type="button" class="btn btn--primary btn--sm btn-tc-open" data-id="${e(s.id)}">Open Paper &rarr;</button>
            <button type="button" class="btn btn--ghost btn--sm btn-tc-assign" data-id="${e(s.id)}">Assign Reviewer</button>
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

    document.getElementById('drawerBody').innerHTML = `
      <div class="btn-row" style="margin:0">
        ${pill(s.label || s.status, s.tone || '')}
        <span class="pill pill--info">${e(s.theme || '')}</span>
      </div>
      <div id="drawerNotice" class="notice" role="alert" hidden style="margin-top:0.75rem;"></div>

      ${documentsBox}
      ${stage1Panel}
      ${stage2Panel}
      ${stage3Panel}
      ${reviewsHtml}
      ${cameraReadyPanel}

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

  async function openTrackChairAssignModal(id) {
    currentAssignSubId = id;
    document.getElementById('assignModalSubId').textContent = id;
    document.getElementById('assignNotice').hidden = true;

    const assignForm = document.getElementById('assignReviewerForm');
    if (assignForm) {
      assignForm.reset();
      clearFieldErrors(assignForm);
    }
    const instrInput = document.getElementById('assignInstructions');
    if (instrInput) instrInput.value = '';
    const deadlineInput = document.getElementById('assignDeadline');
    if (deadlineInput) deadlineInput.value = meta?.dates?.paperDecisions || '2027-02-14';
    const formalRadio = document.querySelector('input[name="assignWorkType"][value="formal_review"]');
    if (formalRadio) formalRadio.checked = true;

    // Load available reviewers
    const revSelect = document.getElementById('assignReviewerSelect');
    try {
      const revs = await api('/api/staff/reviewers');
      const targetSub = items.find(x => x.id === id);
      revSelect.innerHTML = '<option value="">-- Choose Reviewer --</option>' + revs.map(r => {
        const uName = typeof r === 'string' ? r : r.username;
        const isAssigned = (targetSub?.reviewers || []).includes(uName) || (targetSub?.reviewerAssignments || []).some(a => a.reviewerUsername === uName);
        const wl = r.workload ? ` [Assigned: ${r.workload.assignedCount}, Completed: ${r.workload.completedReviews}]` : '';
        const flag = isAssigned ? ' (Already Assigned)' : '';
        const disp = typeof r === 'string' ? r : `${r.name || r.username} (${r.username})${r.track ? ' – ' + r.track : ''}${wl}${flag}`;
        return `<option value="${e(uName)}"${isAssigned ? ' disabled' : ''}>${e(disp)}</option>`;
      }).join('');
    } catch {
      revSelect.innerHTML = '<option value="">No reviewers available</option>';
    }

    assignReviewerModal.showModal();
  }

  function setupTrackChairAssignModal() {
    document.getElementById('assignReviewerForm')?.addEventListener('submit', async event => {
      event.preventDefault();
      clearFieldErrors(event.currentTarget);
      const nBox = document.getElementById('assignNotice');
      nBox.hidden = true;
      const reviewerUsername = document.getElementById('assignReviewerSelect').value;
      const workType = document.querySelector('input[name="assignWorkType"]:checked')?.value || 'formal_review';
      const deadline = document.getElementById('assignDeadline').value;
      const instructions = document.getElementById('assignInstructions').value.trim();

      if (!reviewerUsername) {
        showFieldError('assignReviewerSelect', 'Please select a reviewer.');
        nBox.textContent = 'Please select a reviewer.';
        nBox.hidden = false;
        return;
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
        nBox.textContent = err.message;
        nBox.hidden = false;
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

      return `
        <article class="card paper-card" style="display:flex;flex-direction:column;justify-content:space-between;border-top:4px solid ${isScreening ? 'var(--blue)' : 'var(--warm)'};">
          <div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.5rem;">
              <span class="id-chip">${e(asg.submissionId || sub.id)}</span>
              <div>
                <span class="pill ${isScreening ? 'pill--info' : 'pill--ok'} small">${isScreening ? 'Type 1: Screening Only' : 'Type 2: Formal Review'}</span>
                ${isCompleted ? '<span class="pill pill--ok small">Completed</span>' : '<span class="pill pill--warn small">Pending Review</span>'}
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
          </div>

          <div style="margin-top:1rem;padding-top:0.75rem;border-top:1px solid var(--line);display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:0.5rem;">
            <div style="display:flex;flex-wrap:wrap;gap:0.4rem;">
              <a href="/api/staff/submissions/${encodeURIComponent(asg.submissionId || sub.id)}/blind-pdf" class="btn btn--ghost btn--sm" target="_blank">Blind PDF</a>
              ${(sub.paperDocx || asg.paperDocx) ? `<a href="/api/staff/submissions/${encodeURIComponent(asg.submissionId || sub.id)}/files/${encodeURIComponent((sub.paperDocx || asg.paperDocx).storedName)}" class="btn btn--warm btn--sm" target="_blank">Word (.docx)</a>` : ''}
              ${(sub.paperPdf || asg.paperPdf) ? `<a href="/api/staff/submissions/${encodeURIComponent(asg.submissionId || sub.id)}/files/${encodeURIComponent((sub.paperPdf || asg.paperPdf).storedName)}" class="btn btn--primary btn--sm" target="_blank">PDF (.pdf)</a>` : (sub.paperFile ? `<a href="/api/staff/submissions/${encodeURIComponent(asg.submissionId || sub.id)}/files/${encodeURIComponent(sub.paperFile.storedName)}" class="btn btn--ghost btn--sm" target="_blank">Manuscript File</a>` : '')}
            </div>
            <div>
              ${isScreening ? `
                <button type="button" class="btn btn--warm btn--sm btn-open-screening" data-asg-id="${e(asg.id)}" data-sub-id="${e(asg.submissionId || sub.id)}">
                  ${isCompleted ? 'Edit Screening' : 'Submit Screening'}
                </button>
              ` : `
                <button type="button" class="btn btn--primary btn--sm btn-open-formal" data-asg-id="${e(asg.id)}" data-sub-id="${e(asg.submissionId || sub.id)}">
                  ${isCompleted ? 'Edit Formal Review' : 'Write Formal Review'}
                </button>
              `}
            </div>
          </div>
        </article>
      `;
    }).join('');

    // Attach screening & formal review dialog openers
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
