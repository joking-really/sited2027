// Contact Us "Send Us a Query" form handler
document.addEventListener('DOMContentLoaded', async () => {
  const { api, escapeHtml, noticeHtml } = window.SITED;
  const form = document.getElementById('contactQueryForm');
  if (!form) return;

  const notice = document.getElementById('queryNotice');
  const submitBtn = document.getElementById('querySubmitBtn');

  function showFieldError(id, message) {
    const el = document.getElementById(id);
    if (el) el.setAttribute('aria-invalid', 'true');
    const errEl = document.getElementById(`err-${id}`);
    if (errEl) errEl.textContent = message || '';
  }

  function clearFieldErrors() {
    form.querySelectorAll('.field-error').forEach(el => { el.textContent = ''; });
    form.querySelectorAll('[aria-invalid="true"]').forEach(el => { el.removeAttribute('aria-invalid'); });
  }

  // Prefill from logged-in user session if available
  try {
    const me = await api('/api/auth/me');
    if (me && me.username) {
      if (form.name && !form.name.value.trim()) form.name.value = me.name || '';
      if (form.email && !form.email.value.trim()) form.email.value = me.email || '';
    }
  } catch { /* visitor is not signed in */ }

  // Prefill submissionId or category from URL query params if supplied
  const params = new URLSearchParams(window.location.search);
  const paramId = params.get('id') || params.get('submissionId');
  if (paramId && form.submissionId && !form.submissionId.value.trim()) {
    form.submissionId.value = paramId;
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    clearFieldErrors();
    notice.hidden = true;

    const name = form.name.value.trim();
    const email = form.email.value.trim();
    const submissionId = form.submissionId.value.trim();
    const category = form.category.value.trim();
    const message = form.message.value.trim();

    let firstInvalid = null;
    if (name.length < 2) {
      showFieldError('queryName', 'Please enter your full name.');
      firstInvalid = firstInvalid || form.name;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showFieldError('queryEmail', 'Please enter a valid email address.');
      firstInvalid = firstInvalid || form.email;
    }
    if (!category) {
      showFieldError('queryCategory', 'Please choose an inquiry category.');
      firstInvalid = firstInvalid || form.category;
    }
    if (message.length < 10) {
      showFieldError('queryMessage', 'Please describe your query in at least 10 characters.');
      firstInvalid = firstInvalid || form.message;
    }

    if (firstInvalid) {
      notice.className = 'notice notice--bad';
      notice.innerHTML = '<p><strong>Please complete the highlighted required fields.</strong></p>';
      notice.hidden = false;
      firstInvalid.focus();
      return;
    }

    submitBtn.disabled = true;
    const origText = submitBtn.textContent;
    submitBtn.textContent = 'Sending...';

    try {
      const res = await api('/api/contact/query', {
        method: 'POST',
        body: { name, email, submissionId, category, message }
      });
      notice.className = 'notice notice--ok';
      notice.innerHTML = `<p><strong>Query submitted (${escapeHtml(res.id)}).</strong> ${escapeHtml(res.message || 'Our team will reply to your email shortly.')}</p>`;
      notice.hidden = false;
      form.message.value = '';
      form.submissionId.value = '';
    } catch (error) {
      notice.className = 'notice notice--bad';
      notice.innerHTML = noticeHtml(error);
      notice.hidden = false;
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = origText;
    }
  });
});
