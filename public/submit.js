// Abstract submission form: options from the API, live counters, fee preview, draft autosave, and Author Auth Modal.
document.addEventListener('DOMContentLoaded', async () => {
  const { api, escapeHtml, noticeHtml } = window.SITED;
  const form = document.getElementById('abstractForm');
  const notice = document.getElementById('formNotice');
  const button = document.getElementById('submitBtn');
  const DRAFT_KEY = 'sited27-abstract-draft';
  const LEGACY_DRAFT_KEY = 'cited27-abstract-draft';
  let meta;
  let currentUser = null;

  const words = value => (value.match(/\S+/g) || []).length;
  const keywords = value => value.split(';').map(k => k.trim()).filter(Boolean).length;

  function showFieldError(fieldOrId, msg) {
    const id = typeof fieldOrId === 'string' ? fieldOrId : fieldOrId?.id;
    if (typeof fieldOrId === 'object' && fieldOrId && typeof fieldOrId.setAttribute === 'function') {
      fieldOrId.setAttribute('aria-invalid', 'true');
    } else if (id) {
      document.getElementById(id)?.setAttribute('aria-invalid', 'true');
    }
    const errEl = document.getElementById(`err-${id}`);
    if (errEl) errEl.textContent = msg || '';
  }

  function clearFieldErrors(rootEl) {
    if (!rootEl) return;
    rootEl.querySelectorAll('.field-error').forEach(el => { el.textContent = ''; });
    rootEl.querySelectorAll('[aria-invalid="true"]').forEach(el => { el.removeAttribute('aria-invalid'); });
  }

  try {
    meta = await api('/api/meta');
  } catch (error) {
    notice.hidden = false;
    notice.innerHTML = noticeHtml(error);
    return;
  }
  const themes = (meta.themes || []).map((t, idx) => {
    const clean = String(t || '').trim();
    if (!/^\d+\.\s*/.test(clean)) {
      return `${idx + 1}. ${clean}`;
    }
    return clean;
  });
  form.theme.innerHTML = '<option value="">Choose the closest theme</option>' + themes.map(t => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');
  const urlParams = new URLSearchParams(window.location.search);
  const requestedTheme = urlParams.get('theme') || urlParams.get('track');
  if (requestedTheme) {
    const match = themes.find(t => t.toLowerCase().includes(requestedTheme.toLowerCase()) || requestedTheme.toLowerCase().includes(t.toLowerCase()));
    if (match) form.theme.value = match;
  }
  const paperTypes = ['Review', 'Original Research'];
  form.paperType.innerHTML = paperTypes.map(t => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');
  document.querySelectorAll('[data-max-mb]').forEach(el => { el.textContent = meta.maxUploadMb; });

  // Restore a saved draft (text fields and choices only; files can't be restored).
  try {
    const draft = JSON.parse(localStorage.getItem(DRAFT_KEY) || localStorage.getItem(LEGACY_DRAFT_KEY) || '{}');
    for (const [name, value] of Object.entries(draft)) {
      const field = form.elements[name];
      if (!field || field.type === 'file') continue;
      if (field instanceof RadioNodeList) field.value = value;
      else if (field.type === 'checkbox') field.checked = value === 'yes';
      else if (field.tagName === 'SELECT') {
        if ([...field.options].some(o => o.value === value)) field.value = value;
      } else field.value = value;
    }
  } catch { /* a broken draft is simply ignored */ }

  function saveDraft() {
    const data = {};
    for (const [name, value] of new FormData(form)) if (typeof value === 'string') data[name] = value;
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(data)); } catch { /* storage full or blocked */ }
  }

  function updateCounters() {
    document.querySelectorAll('[data-count]').forEach(counter => {
      const value = form.elements[counter.dataset.count].value;
      const n = counter.dataset.unit === 'keywords' ? keywords(value) : words(value);
      const min = Number(counter.dataset.min);
      const max = Number(counter.dataset.max);
      const ok = n >= min && n <= max;
      counter.textContent = counter.dataset.unit === 'keywords' ? `${n} of 4–6 keywords` : min > 1 ? `${n} words (200–300)` : `${n} / ${max} words`;
      counter.classList.toggle('is-ok', ok && n > 0);
      counter.classList.toggle('is-bad', n > 0 && !ok);
    });
  }

  function updateFee() {
    const fee = meta.fees[`${form.region.value}-${form.student.value === 'yes' ? 'student' : 'author'}`];
    document.getElementById('feeAmount').textContent = fee.amount;
    document.getElementById('feeLabel').textContent = `${fee.label}, per paper`;
  }

  function updateFileName() {
    const themeNo = (form.theme.value.match(/^\d+/) || ['Theme'])[0];
    const surname = form.contactName.value.trim().split(/\s+/).pop()?.replace(/[^\p{L}\p{N}-]/gu, '') || 'Surname';
    document.getElementById('fileName').textContent = `${themeNo}_${surname}_Abstract.docx`;
  }

  function updatePresenter() {
    document.getElementById('presenterFields').hidden = !form.presenterDifferent.checked;
  }

  form.addEventListener('input', () => {
    updateCounters();
    updateFee();
    updateFileName();
    updatePresenter();
    saveDraft();
  });
  updateCounters();
  updateFee();
  updateFileName();
  updatePresenter();

  // Author session handling & form pre-filling
  const authorBanner = document.getElementById('authorSessionBanner');

  function prefillAuthorFields(user) {
    if (!user) return;
    if (form.contactName && (!form.contactName.value || form.contactName.value.trim() === '')) {
      form.contactName.value = user.name || user.username || '';
    }
    if (form.contactEmail && (!form.contactEmail.value || form.contactEmail.value.trim() === '')) {
      form.contactEmail.value = user.email || '';
    }
    if (form.country && (!form.country.value || form.country.value.trim() === '' || form.country.value === 'Pakistan')) {
      form.country.value = user.country || 'Pakistan';
    }
    if (form.authors && (!form.authors.value || form.authors.value.trim() === '')) {
      const parts = [
        user.name || user.username,
        user.department,
        user.affiliation,
        user.country || 'Pakistan'
      ].filter(Boolean);
      form.authors.value = parts.join(', ');
    }
    if (user.country && user.country.toLowerCase() !== 'pakistan') {
      const intlRadio = form.querySelector('input[name="region"][value="international"]');
      if (intlRadio) intlRadio.checked = true;
    }
    updateFileName();
    updateFee();
    saveDraft();
  }

  function updateUserBanner(user) {
    if (!authorBanner) return;
    if (user && user.username) {
      authorBanner.innerHTML = `<div><span>Signed in as <strong>${escapeHtml(user.name || user.username)}</strong> (${escapeHtml(user.email || user.username)})</span></div><div style="display:flex;align-items:center;gap:0.5rem;"><span class="pill pill--ok small">Author Verified</span><a href="/login" class="small muted" style="text-decoration:underline;">Switch Account</a></div>`;
      authorBanner.hidden = false;
    } else {
      authorBanner.hidden = true;
    }
  }

  // Author Account Required Popup Modal
  const authModal = document.getElementById('submitAuthModal');
  const closeAuthModalBtn = document.getElementById('closeSubmitAuthModal');
  const modalTabSignup = document.getElementById('modalTabSignup');
  const modalTabSignin = document.getElementById('modalTabSignin');
  const modalSignupForm = document.getElementById('modalSignupForm');
  const modalSigninForm = document.getElementById('modalSigninForm');
  const modalAuthNotice = document.getElementById('modalAuthNotice');

  function switchModalTab(tabName) {
    const isSignup = tabName === 'signup';
    if (modalTabSignup) {
      modalTabSignup.classList.toggle('is-active', isSignup);
      modalTabSignup.setAttribute('aria-selected', String(isSignup));
      modalTabSignup.style.background = isSignup ? '#fff' : 'transparent';
      modalTabSignup.style.color = isSignup ? 'var(--blue)' : 'var(--muted)';
      modalTabSignup.style.boxShadow = isSignup ? '0 2px 6px rgba(12,35,64,0.08)' : 'none';
    }
    if (modalTabSignin) {
      modalTabSignin.classList.toggle('is-active', !isSignup);
      modalTabSignin.setAttribute('aria-selected', String(!isSignup));
      modalTabSignin.style.background = !isSignup ? '#fff' : 'transparent';
      modalTabSignin.style.color = !isSignup ? 'var(--blue)' : 'var(--muted)';
      modalTabSignin.style.boxShadow = !isSignup ? '0 2px 6px rgba(12,35,64,0.08)' : 'none';
    }
    if (modalSignupForm) modalSignupForm.hidden = !isSignup;
    if (modalSigninForm) modalSigninForm.hidden = isSignup;
    if (modalAuthNotice) modalAuthNotice.hidden = true;
  }

  if (modalTabSignup && modalTabSignin) {
    modalTabSignup.addEventListener('click', () => switchModalTab('signup'));
    modalTabSignin.addEventListener('click', () => switchModalTab('signin'));
  }

  if (closeAuthModalBtn && authModal) {
    closeAuthModalBtn.addEventListener('click', () => authModal.close());
    authModal.addEventListener('click', e => {
      if (e.target === authModal) authModal.close();
    });
  }

  // Modal Sign Up Handler (4 core fields: name, email, password, confirmPassword)
  if (modalSignupForm) {
    modalSignupForm.addEventListener('submit', async event => {
      event.preventDefault();
      clearFieldErrors(modalSignupForm);
      if (modalAuthNotice) modalAuthNotice.hidden = true;
      const btn = document.getElementById('btnModalSignup');

      const nameEl = document.getElementById('modalAuthorName');
      const emailEl = document.getElementById('modalAuthorEmail');
      const passEl = document.getElementById('modalAuthorPassword');
      const confirmEl = document.getElementById('modalAuthorConfirmPassword');

      const name = (nameEl?.value || '').trim();
      const email = (emailEl?.value || '').trim();
      const password = passEl?.value || '';
      const confirmPassword = confirmEl?.value || '';

      let hasErr = false;
      if (!name || name.length < 2) {
        showFieldError(nameEl, 'Please enter your full name (at least 2 characters).');
        hasErr = true;
      }
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        showFieldError(emailEl, 'Please enter a valid email address.');
        hasErr = true;
      }
      if (!password || password.length < 6) {
        showFieldError(passEl, 'Password must be at least 6 characters long.');
        hasErr = true;
      }
      if (password !== confirmPassword) {
        showFieldError(confirmEl, 'Passwords do not match.');
        hasErr = true;
      }
      if (hasErr) {
        modalAuthNotice.innerHTML = '<p>Please correct the highlighted fields below.</p>';
        modalAuthNotice.hidden = false;
        return;
      }

      btn.disabled = true;
      btn.innerHTML = '<span class="spinner" aria-hidden="true"></span> Creating Account…';

      try {
        const res = await api('/api/auth/register', {
          method: 'POST',
          body: {
            name,
            email,
            role: 'author',
            password,
            confirmPassword
          }
        });

        currentUser = res.user || { name, email };
        prefillAuthorFields(currentUser);
        updateUserBanner(currentUser);
        authModal.close();
      } catch (err) {
        modalAuthNotice.innerHTML = noticeHtml(err);
        modalAuthNotice.hidden = false;
      } finally {
        btn.disabled = false;
        btn.innerHTML = '<span>Create Account &amp; Continue to Submit</span><svg class="icon icon--move"><use href="#i-arrow"/></svg>';
      }
    });
  }

  // Modal Sign In Handler
  if (modalSigninForm) {
    modalSigninForm.addEventListener('submit', async event => {
      event.preventDefault();
      clearFieldErrors(modalSigninForm);
      if (modalAuthNotice) modalAuthNotice.hidden = true;
      const btn = document.getElementById('btnModalSignin');

      const userEl = document.getElementById('modalSigninUsername');
      const passEl = document.getElementById('modalSigninPassword');
      const username = (userEl?.value || '').trim();
      const password = passEl?.value || '';

      let hasErr = false;
      if (!username) {
        showFieldError(userEl, 'Please enter your email address or username.');
        hasErr = true;
      }
      if (!password) {
        showFieldError(passEl, 'Please enter your password.');
        hasErr = true;
      }
      if (hasErr) {
        modalAuthNotice.innerHTML = '<p>Please enter both your email/username and password.</p>';
        modalAuthNotice.hidden = false;
        return;
      }

      btn.disabled = true;
      btn.innerHTML = '<span class="spinner" aria-hidden="true"></span> Signing In…';

      try {
        const res = await api('/api/auth/login', {
          method: 'POST',
          body: { username, password }
        });

        currentUser = res.user || await api('/api/auth/me');
        prefillAuthorFields(currentUser);
        updateUserBanner(currentUser);
        authModal.close();
      } catch (err) {
        modalAuthNotice.innerHTML = noticeHtml(err);
        modalAuthNotice.hidden = false;
      } finally {
        btn.disabled = false;
        btn.innerHTML = '<span>Sign In &amp; Continue</span><svg class="icon icon--move"><use href="#i-arrow"/></svg>';
      }
    });
  }

  // Check initial user authentication on page load
  try {
    const me = await api('/api/auth/me');
    if (me && me.username) {
      currentUser = me;
      prefillAuthorFields(currentUser);
      updateUserBanner(currentUser);
    } else if (authModal) {
      authModal.showModal();
    }
  } catch {
    currentUser = null;
    if (authModal) {
      authModal.showModal();
    }
  }

  function clientProblems() {
    clearFieldErrors(form);
    const problems = [];
    const required = { title: 'title', theme: 'theme', abstract: 'abstract', keywords: 'keywords', authors: 'author list', country: 'country', contactName: 'corresponding author', contactEmail: 'email' };
    for (const [name, label] of Object.entries(required)) {
      const field = form.elements[name];
      const empty = !field.value.trim();
      if (empty) {
        const msg = `Fill in the ${label}.`;
        problems.push(msg);
        showFieldError(field, msg);
      }
    }
    if (words(form.title.value) > 20) {
      const msg = 'Keep the title to 20 words or fewer.';
      problems.push(msg);
      showFieldError(form.title, msg);
    }
    const n = words(form.abstract.value);
    if (form.abstract.value.trim() && (n < 200 || n > 300)) {
      const msg = `The abstract should be 200–300 words (it has ${n}).`;
      problems.push(msg);
      showFieldError(form.abstract, msg);
    }
    const k = keywords(form.keywords.value);
    if (form.keywords.value.trim() && (k < 4 || k > 6)) {
      const msg = `Give 4–6 keywords separated by semicolons (you have ${k}).`;
      problems.push(msg);
      showFieldError(form.keywords, msg);
    }
    if (form.contactEmail.value && !form.contactEmail.checkValidity()) {
      const msg = 'Check the email address.';
      problems.push(msg);
      showFieldError(form.contactEmail, msg);
    }
    if (form.presenterDifferent.checked && (!form.presenterName.value.trim() || !form.presenterEmail.value.trim())) {
      const msg = "Add the presenting author's name and email.";
      problems.push(msg);
      if (!form.presenterName.value.trim()) showFieldError(form.presenterName, "Add the presenting author's name.");
      if (!form.presenterEmail.value.trim()) showFieldError(form.presenterEmail, "Add the presenting author's email.");
    }
    if (!form.abstractFile.files.length) {
      const msg = 'Attach your initial paper or abstract file (.pdf or .docx).';
      problems.push(msg);
      showFieldError(form.abstractFile, msg);
    } else if (form.abstractFile.files[0].size > meta.maxUploadMb * 1048576) {
      const msg = `The file is larger than ${meta.maxUploadMb} MB.`;
      problems.push(msg);
      showFieldError(form.abstractFile, msg);
    }
    if (!form.originality.checked || !form.policies.checked) {
      const msg = 'Tick both declarations.';
      problems.push(msg);
      showFieldError('declarations', msg);
    }
    return problems;
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();

    if (!currentUser) {
      if (authModal) {
        switchModalTab('signup');
        if (modalAuthNotice) {
          modalAuthNotice.className = 'notice notice--bad';
          modalAuthNotice.innerHTML = '<p><strong>Author Account Required:</strong> Please create an account or sign in before submitting your abstract.</p>';
          modalAuthNotice.hidden = false;
        }
        authModal.showModal();
      }
      return;
    }

    const problems = clientProblems();
    if (problems.length) {
      notice.innerHTML = noticeHtml({ message: 'Almost there. Please fix these first:', problems });
      notice.hidden = false;
      notice.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    notice.hidden = true;
    button.disabled = true;
    button.innerHTML = '<span class="spinner" aria-hidden="true"></span> Sending your abstract…';
    try {
      const result = await api('/api/submissions', { body: new FormData(form) });
      try {
        localStorage.removeItem(DRAFT_KEY);
        localStorage.removeItem(LEGACY_DRAFT_KEY);
        localStorage.removeItem('sited27-last');
        localStorage.removeItem('cited27-last');
        sessionStorage.setItem('sited27-last', JSON.stringify({
          id: result.id,
          email: result.email,
          username: currentUser?.username || null,
          authenticated: Boolean(currentUser?.username)
        }));
      } catch { /* fine without storage */ }
      document.getElementById('formLayout').hidden = true;
      document.getElementById('successTitle').textContent = `Thank you, ${result.name}. Your abstract is in.`;
      document.getElementById('successId').textContent = result.id;
      document.getElementById('successEmail').textContent = result.email;
      document.getElementById('trackLink').href = `/tracker?id=${encodeURIComponent(result.id)}`;
      const success = document.getElementById('success');
      success.hidden = false;
      success.focus();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (error) {
      notice.innerHTML = noticeHtml(error);
      notice.hidden = false;
      notice.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } finally {
      button.disabled = false;
      button.textContent = 'Submit abstract';
    }
  });

  document.getElementById('copyId').addEventListener('click', async event => {
    try {
      await navigator.clipboard.writeText(document.getElementById('successId').textContent);
      event.target.textContent = 'Copied';
    } catch {
      event.target.textContent = 'Select and copy';
    }
  });
});
