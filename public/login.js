document.addEventListener('DOMContentLoaded', async () => {
  const { api, noticeHtml, escapeHtml } = window.SITED;

  // 1. Tab Elements (Sign In vs Sign Up / Registration)
  const tabs = document.querySelectorAll('.auth-tab');
  const panels = {
    signin: document.getElementById('panelSignIn'),
    signup: document.getElementById('panelSignup') || document.getElementById('panelAuthor'),
    author: document.getElementById('panelSignup') || document.getElementById('panelAuthor')
  };

  function switchTab(name) {
    if (!panels[name]) name = 'signin';
    tabs.forEach(tab => {
      const active = tab.dataset.tab === name || (name === 'signup' && tab.dataset.tab === 'author') || (name === 'author' && tab.dataset.tab === 'signup');
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
    });
    Object.entries(panels).forEach(([key, panel]) => {
      if (panel) panel.hidden = (key !== name && !(name === 'signup' && key === 'author') && !(name === 'author' && key === 'signup'));
    });
    if (history.replaceState) {
      history.replaceState(null, '', `#${name}`);
    }
  }

  tabs.forEach(tab => {
    tab.addEventListener('click', () => switchTab(tab.dataset.tab));
  });

  document.querySelectorAll('[data-switch]').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.switch));
  });

  const initialHash = (location.hash || '').replace('#', '').toLowerCase();
  if (panels[initialHash]) {
    switchTab(initialHash);
  }

  // 2. Query Params & Admin Gateway Detection
  const urlParams = new URLSearchParams(window.location.search);
  const isAdminMode = urlParams.get('admin') === '1' || urlParams.get('role') === 'admin';

  const loginBtnText = document.getElementById('loginBtnText');
  const signInFooter = document.getElementById('signInFooter');

  if (isAdminMode) {
    const authEyebrow = document.querySelector('.auth-eyebrow');
    const authH1 = document.querySelector('.auth-header h1');
    const authP = document.querySelector('.auth-header p');
    const authTabs = document.querySelector('.auth-tabs');
    const signInHeading = document.getElementById('signInHeading');
    const signInSubtitle = document.getElementById('signInSubtitle');

    if (authEyebrow) authEyebrow.textContent = 'SITED 2027 · Restricted Administration Gateway';
    if (authH1) authH1.textContent = 'Conference Administration Sign In';
    if (authP) authP.textContent = 'Authorized SITED 2027 Administrators Only';
    if (authTabs) authTabs.hidden = true;
    if (signInHeading) signInHeading.textContent = 'Administrator Authentication';
    if (signInSubtitle) signInSubtitle.textContent = 'Please enter your administrator credentials to access the Administration Panel.';
    if (loginBtnText) loginBtnText.textContent = 'Sign In to Admin Panel';
    if (signInFooter) signInFooter.hidden = true;
    document.title = 'Conference Administration Sign In · SITED 2027';
  } else {
    if (loginBtnText) loginBtnText.textContent = 'Sign In';
  }

  // 3. Password Show/Hide Toggle
  const passwordInput = document.getElementById('password');
  const togglePasswordBtn = document.getElementById('togglePasswordBtn');
  const eyeIcon = document.getElementById('eyeIcon');

  if (togglePasswordBtn && passwordInput) {
    togglePasswordBtn.addEventListener('click', () => {
      const isPassword = passwordInput.type === 'password';
      passwordInput.type = isPassword ? 'text' : 'password';
      eyeIcon.innerHTML = isPassword
        ? '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/>'
        : '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>';
    });
  }

  // 4. Check if already authenticated
  try {
    const me = await api('/api/auth/me');
    if (me && me.username) {
      if (isAdminMode) {
        if (me.role === 'admin') {
          location.replace('/dashboard');
          return;
        } else {
          const loginNotice = document.getElementById('loginNotice');
          if (loginNotice) {
            loginNotice.className = 'notice notice--bad';
            loginNotice.innerHTML = `You are currently signed in as <strong>${escapeHtml(me.name || me.username)}</strong> (${(me.role || '').replace('_', ' ')}). Administrator credentials are required. <a href="/dashboard" style="font-weight:700;text-decoration:underline;">Go to your dashboard</a> or sign in below as an administrator.`;
            loginNotice.hidden = false;
          }
        }
      } else {
        const loginNotice = document.getElementById('loginNotice');
        if (loginNotice) {
          loginNotice.className = 'notice notice--ok';
          loginNotice.innerHTML = `You are currently signed in as <strong>${escapeHtml(me.name || me.username)}</strong> (${(me.role || '').replace('_', ' ')}). <a href="/dashboard" style="font-weight:700;text-decoration:underline;margin-left:0.5rem;">Go to Dashboard &rarr;</a>`;
          loginNotice.hidden = false;
        }
      }
    }
  } catch {
    /* Not signed in yet */
  }

  // 5. Unified Sign In Form Handler
  const loginForm = document.getElementById('loginForm');
  const loginNotice = document.getElementById('loginNotice');
  const loginBtn = document.getElementById('loginBtn');

  loginForm.addEventListener('submit', async event => {
    event.preventDefault();
    loginBtn.disabled = true;
    loginNotice.hidden = true;

    const username = loginForm.username.value.trim();
    const password = loginForm.password.value;

    if (!username || !password) {
      loginNotice.innerHTML = '<p><strong>Please enter both username/email and password.</strong></p>';
      loginNotice.hidden = false;
      loginBtn.disabled = false;
      return;
    }

    const payload = { username, password };
    if (isAdminMode) {
      payload.role = 'admin';
    }

    try {
      await api('/api/auth/login', {
        method: 'POST',
        body: payload
      });
      try {
        localStorage.removeItem('sited27-last');
        localStorage.removeItem('cited27-last');
        sessionStorage.removeItem('sited27-last');
        sessionStorage.removeItem('cited27-last');
      } catch { /* ignore */ }
      location.replace('/dashboard');
    } catch (error) {
      loginNotice.innerHTML = noticeHtml(error);
      loginNotice.hidden = false;
      loginForm.password.value = '';
      loginForm.password.focus();
      loginBtn.disabled = false;
    }
  });

  // 6. Multi-Role Sign Up & Registration Form Handler (3 Public Roles)
  const signupRoleChips = document.querySelectorAll('.signup-role-chip');
  const signupRoleInput = document.getElementById('signupRole');
  const signupTrackWrap = document.getElementById('signupTrackWrap');
  const signupBtnText = document.getElementById('signupBtnText');

  const signupRoleLabels = {
    author: 'Create Author Account',
    reviewer: 'Register as Reviewer',
    track_chair: 'Register as Track Chair'
  };

  signupRoleChips.forEach(chip => {
    chip.addEventListener('click', () => {
      const role = chip.dataset.role;
      if (signupRoleInput) signupRoleInput.value = role;

      signupRoleChips.forEach(c => {
        const isActive = c === chip;
        c.classList.toggle('is-active', isActive);
        c.style.borderColor = isActive ? 'var(--blue)' : 'var(--line)';
        c.style.background = isActive ? 'rgba(26,86,168,0.06)' : '#fff';
        c.style.color = isActive ? 'var(--base)' : 'var(--text)';
      });

      if (signupTrackWrap) {
        signupTrackWrap.hidden = !['track_chair', 'reviewer'].includes(role);
      }
      if (signupBtnText) {
        signupBtnText.textContent = signupRoleLabels[role] || 'Create Account';
      }
    });
  });

  // Dynamically load active conference tracks into signup dropdown directly from the tracks API
  async function loadSignupTracks() {
    const signupTrackSelect = document.getElementById('signupTrack');
    if (!signupTrackSelect) return;
    try {
      const tracksData = await api('/api/tracks');
      if (Array.isArray(tracksData) && tracksData.length > 0) {
        const currentVal = signupTrackSelect.value;
        signupTrackSelect.innerHTML = '<option value="">-- Select Relevant Conference Track --</option>' +
          tracksData.map((t, idx) => {
            const clean = String(t.title || '').replace(/^track\s*\d+[\.\:\-]?\s*/i, '').replace(/^\d+[\.\:\-]?\s*/, '').trim();
            const num = t.no ? parseInt(t.no, 10) : (idx + 1);
            const displayTitle = `${num}. ${clean}`;
            const isSel = currentVal && (currentVal === displayTitle || currentVal === clean || displayTitle.includes(currentVal) || currentVal.includes(clean));
            return `<option value="${escapeHtml(displayTitle)}"${isSel ? ' selected' : ''}>${escapeHtml(displayTitle)}</option>`;
          }).join('');
      }
    } catch {
      try {
        const meta = await api('/api/meta');
        if (Array.isArray(meta?.themes) && meta.themes.length > 0) {
          const currentVal = signupTrackSelect.value;
          signupTrackSelect.innerHTML = '<option value="">-- Select Relevant Conference Track --</option>' +
            meta.themes.map((t, idx) => {
              const clean = String(t || '').replace(/^track\s*\d+[\.\:\-]?\s*/i, '').replace(/^\d+[\.\:\-]?\s*/, '').trim();
              const displayTitle = `${idx + 1}. ${clean}`;
              const isSel = currentVal && (currentVal === displayTitle || currentVal === clean || displayTitle.includes(currentVal) || currentVal.includes(clean));
              return `<option value="${escapeHtml(displayTitle)}"${isSel ? ' selected' : ''}>${escapeHtml(displayTitle)}</option>`;
            }).join('');
        }
      } catch (err) {
        console.warn('Could not load conference tracks for signup:', err);
      }
    }
  }
  loadSignupTracks();

  const signupForm = document.getElementById('signupForm') || document.getElementById('authorForm');
  const signupNotice = document.getElementById('signupNotice') || document.getElementById('authorNotice');
  const signupBtn = document.getElementById('signupBtn') || document.getElementById('authorBtn');

  if (signupForm) {
    signupForm.addEventListener('submit', async event => {
      event.preventDefault();
      if (signupBtn) signupBtn.disabled = true;
      if (signupNotice) signupNotice.hidden = true;

      const name = (signupForm.name?.value || document.getElementById('signupName')?.value || '').trim();
      const email = (signupForm.email?.value || document.getElementById('signupEmail')?.value || '').trim();
      const role = signupRoleInput?.value || 'author';
      const affiliation = (signupForm.affiliation?.value || document.getElementById('signupAffiliation')?.value || '').trim();
      const country = (signupForm.country?.value || document.getElementById('signupCountry')?.value || 'Pakistan').trim();
      const track = (signupForm.track?.value || document.getElementById('signupTrack')?.value || '').trim();
      const password = signupForm.password?.value || document.getElementById('signupPassword')?.value || '';
      const confirmPassword = signupForm.confirmPassword?.value || document.getElementById('signupConfirmPassword')?.value || '';

      if (password !== confirmPassword) {
        if (signupNotice) {
          signupNotice.innerHTML = noticeHtml(new Error('Passwords do not match. Please re-enter.'));
          signupNotice.hidden = false;
        }
        if (signupBtn) signupBtn.disabled = false;
        (document.getElementById('signupConfirmPassword') || signupForm.confirmPassword)?.focus();
        return;
      }

      try {
        await api('/api/auth/register', {
          method: 'POST',
          body: { name, email, role, affiliation, country, track, password, confirmPassword }
        });
        location.replace('/dashboard');
      } catch (error) {
        if (signupNotice) {
          signupNotice.innerHTML = noticeHtml(error);
          signupNotice.hidden = false;
        }
        if (signupBtn) signupBtn.disabled = false;
      }
    });
  }

  // 7. Forgot Password Modal Handler
  const forgotModal = document.getElementById('forgotModal');
  const btnForgotPassword = document.getElementById('btnForgotPassword');
  const closeForgotModal = document.getElementById('closeForgotModal');
  const forgotForm = document.getElementById('forgotForm');
  const forgotNotice = document.getElementById('forgotNotice');
  const resetSection = document.getElementById('resetSection');
  const resetTokenInput = document.getElementById('resetToken');
  const resetTokenForm = document.getElementById('resetTokenForm');

  if (btnForgotPassword && forgotModal) {
    btnForgotPassword.addEventListener('click', () => {
      forgotNotice.hidden = true;
      resetSection.hidden = true;
      forgotModal.showModal();
    });

    closeForgotModal.addEventListener('click', () => forgotModal.close());
    forgotModal.addEventListener('click', e => {
      if (e.target === forgotModal) forgotModal.close();
    });

    forgotForm.addEventListener('submit', async e => {
      e.preventDefault();
      const email = document.getElementById('forgotEmail').value.trim();
      try {
        const res = await api('/api/auth/forgot-password', {
          method: 'POST',
          body: { email }
        });
        forgotNotice.className = 'notice notice--ok';
        forgotNotice.innerHTML = `<p>${res.message || 'Reset instructions generated.'}</p>`;
        forgotNotice.hidden = false;

        if (res.token) {
          resetSection.hidden = false;
          resetTokenInput.value = res.token;
        }
      } catch (err) {
        forgotNotice.className = 'notice notice--bad';
        forgotNotice.innerHTML = noticeHtml(err);
        forgotNotice.hidden = false;
      }
    });

    resetTokenForm.addEventListener('submit', async e => {
      e.preventDefault();
      const token = resetTokenInput.value.trim();
      const newPassword = document.getElementById('newResetPassword').value;

      try {
        const res = await api('/api/auth/reset-password', {
          method: 'POST',
          body: { token, newPassword }
        });
        forgotModal.close();
        if (loginNotice) {
          loginNotice.className = 'notice notice--ok';
          loginNotice.innerHTML = `<p>${escapeHtml(res.message || 'Password reset successfully! Please sign in with your new password.')}</p>`;
          loginNotice.hidden = false;
        }
      } catch (err) {
        forgotNotice.className = 'notice notice--bad';
        forgotNotice.innerHTML = noticeHtml(err);
        forgotNotice.hidden = false;
      }
    });
  }
});
