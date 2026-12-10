/**
 * ConferAI — SITED 2027 AI Conference Assistant Widget
 * RAG-grounded website chatbot client
 */
(function () {
  'use strict';

  // State
  let isOpen = false;
  let isLoading = false;
  let conversationId = sessionStorage.getItem('sited_conv_id') || `conv_${Date.now()}`;
  sessionStorage.setItem('sited_conv_id', conversationId);

  let history = [];
  try {
    const saved = sessionStorage.getItem('sited_conv_hist');
    if (saved) history = JSON.parse(saved);
  } catch { }

  const DEFAULT_WELCOME_MESSAGE = 'Welcome to ConferAI! How can I help you today?';

  let config = {
    enabled: true,
    welcomeMessage: DEFAULT_WELCOME_MESSAGE,
    suggestedQuestions: [
      'What are the 10 conference tracks and track chairs?',
      'What are the abstract and full paper deadlines?',
      'How much are the registration fees for authors and students?',
      'What are the paper formatting and similarity requirements?'
    ],
    showCitations: true
  };

  // Safe HTML escaper
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  // Lightweight markdown-to-html renderer
  function renderMarkdown(text) {
    if (!text) return '';
    let html = esc(text);

    // Links [Text](URL)
    html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (match, label, href) => {
      const cleanHref = href.trim();
      const isInternal = cleanHref.startsWith('/') || cleanHref.startsWith('#');
      const target = isInternal ? '' : ' target="_blank" rel="noopener"';
      return `<a href="${cleanHref}"${target}>${label}</a>`;
    });

    // Bold **text**
    html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

    // Italics *text*
    html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');

    // Code `code`
    html = html.replace(/`([^`]+)`/g, '<code>$1</code>');

    // Lists (- item)
    const lines = html.split('\n');
    let inList = false;
    const processed = [];

    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith('- ') || trimmed.startsWith('• ')) {
        if (!inList) {
          processed.push('<ul>');
          inList = true;
        }
        processed.push(`<li>${trimmed.slice(2)}</li>`);
      } else {
        if (inList) {
          processed.push('</ul>');
          inList = false;
        }
        if (trimmed) processed.push(`<p>${line}</p>`);
      }
    }
    if (inList) processed.push('</ul>');

    return processed.join('');
  }

  // DOM Elements
  let btnEl, winEl, bodyEl, inputEl, formEl, sendBtnEl;

  function initUI() {
    // Inject widget HTML
    const container = document.createElement('div');
    container.id = 'sited-chatbot-root';
    container.innerHTML = `
      <button class="sited-chat-btn" id="sitedChatToggle" type="button" aria-expanded="false" aria-controls="sitedChatWindow" aria-label="Open ConferAI">
    
        <span class="sited-chat-btn__label">ConferAI</span>
        <span class="sited-chat-btn__status-dot" aria-hidden="true"></span>
      </button>

      <section class="sited-chat-window" id="sitedChatWindow" role="dialog" aria-labelledby="sitedChatHeaderTitle" hidden>
        <header class="sited-chat-header">
          <div class="sited-chat-header__brand">
            <h2 class="sited-chat-header__title" id="sitedChatHeaderTitle">ConferAI</h2>
            <span class="sited-chat-header__status">
              <span class="sited-chat-header__status-dot" aria-hidden="true"></span>
              Developed and maintained by ASTC
            </span>
          </div>
          <div class="sited-chat-header__actions">
            <button class="sited-chat-header__btn" id="sitedChatReset" type="button" title="New conversation" aria-label="Start new conversation">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/></svg>
            </button>
            <button class="sited-chat-header__btn" id="sitedChatClose" type="button" title="Minimize chat" aria-label="Close chat window">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
            </button>
          </div>
        </header>

        <div class="sited-chat-inner-frame">
          <div class="sited-chat-body" id="sitedChatBody" role="log" aria-live="polite"></div>

          <footer class="sited-chat-footer">
            <form class="sited-chat-form" id="sitedChatForm">
              <input type="text" class="sited-chat-input" id="sitedChatInput" placeholder="Ask about tracks, guidelines, dates, fees..." maxlength="1000" autocomplete="off" required aria-label="Your message">
              <button class="sited-chat-send" id="sitedChatSend" type="submit" aria-label="Send message">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>
              </button>
            </form>
            <div class="sited-chat-disclaimer"><span>Powered by ASTC</span></div>
          </footer>
        </div>
      </section>
    `;

    document.body.appendChild(container);

    btnEl = document.getElementById('sitedChatToggle');
    winEl = document.getElementById('sitedChatWindow');
    bodyEl = document.getElementById('sitedChatBody');
    inputEl = document.getElementById('sitedChatInput');
    formEl = document.getElementById('sitedChatForm');
    sendBtnEl = document.getElementById('sitedChatSend');

    // Event listeners
    btnEl.addEventListener('click', toggleChat);
    document.getElementById('sitedChatClose').addEventListener('click', () => toggleChat(false));
    document.getElementById('sitedChatReset').addEventListener('click', resetConversation);

    formEl.addEventListener('submit', onFormSubmit);
    inputEl.addEventListener('keydown', onInputKeyDown);
    inputEl.addEventListener('input', autoResizeInput);

    // Fetch public configuration
    fetchConfig();
  }

  async function fetchConfig() {
    try {
      const res = await fetch('/api/chatbot/config');
      if (res.ok) {
        const fetched = await res.json();
        config = { ...config, ...fetched };
      }
    } catch { }

    if (!config.welcomeMessage || /probe\s*\d+|verification/i.test(config.welcomeMessage)) {
      config.welcomeMessage = DEFAULT_WELCOME_MESSAGE;
    }

    // Render stored or welcome messages
    if (history.length > 0) {
      for (const msg of history) {
        appendMessage(msg.role, msg.content ?? msg.text, msg.sources, false);
      }
    } else {
      appendWelcomeMessage();
    }
  }

  function appendWelcomeMessage() {
    const welcomeHtml = `
      <div class="sited-chat-welcome-card">
        <p>${esc(config.welcomeMessage)}</p>
      </div>
      <div class="sited-chat-chips">
        ${(config.suggestedQuestions || []).map(q => `
          <button class="sited-chat-chip" type="button" data-question="${esc(q)}">
            <span class="sited-chat-chip__text">${esc(q)}</span>
            <svg class="sited-chat-chip__chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>
          </button>
        `).join('')}
      </div>
    `;

    const msgEl = document.createElement('div');
    msgEl.className = 'sited-chat-welcome-section';
    msgEl.innerHTML = welcomeHtml;

    bodyEl.appendChild(msgEl);

    // Attach click listeners to chips
    msgEl.querySelectorAll('.sited-chat-chip').forEach(chip => {
      chip.addEventListener('click', () => {
        const q = chip.getAttribute('data-question');
        if (q) sendMessage(q);
      });
    });

    scrollToBottom();
  }

  function toggleChat(force) {
    isOpen = typeof force === 'boolean' ? force : !isOpen;
    winEl.hidden = !isOpen;
    btnEl.setAttribute('aria-expanded', String(isOpen));
    if (isOpen) {
      setTimeout(() => inputEl.focus(), 80);
      scrollToBottom();
    }
  }

  function resetConversation() {
    conversationId = `conv_${Date.now()}`;
    sessionStorage.setItem('sited_conv_id', conversationId);
    history = [];
    sessionStorage.removeItem('sited_conv_hist');
    bodyEl.innerHTML = '';
    appendWelcomeMessage();
  }

  function autoResizeInput() {
    if (inputEl && inputEl.tagName === 'TEXTAREA') {
      inputEl.style.height = 'auto';
      inputEl.style.height = Math.min(inputEl.scrollHeight, 100) + 'px';
    }
  }

  function onInputKeyDown(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      formEl.dispatchEvent(new Event('submit', { cancelable: true }));
    }
  }

  function onFormSubmit(e) {
    e.preventDefault();
    const query = inputEl.value.trim();
    if (!query || isLoading) return;
    sendMessage(query);
  }

  async function sendMessage(query) {
    inputEl.value = '';
    autoResizeInput();
    appendMessage('user', query);

    history.push({ role: 'user', content: query });
    sessionStorage.setItem('sited_conv_hist', JSON.stringify(history));

    isLoading = true;
    sendBtnEl.disabled = true;
    showTypingIndicator();

    try {
      const res = await fetch('/api/chatbot/message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: query,
          conversationId,
          history: history.slice(-6)
        })
      });

      removeTypingIndicator();

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Server returned ${res.status}`);
      }

      const data = await res.json();
      appendMessage('bot', data.reply, data.sources, true, data.providerName);

      history.push({ role: 'assistant', content: data.reply, sources: data.sources });
      sessionStorage.setItem('sited_conv_hist', JSON.stringify(history));
    } catch (err) {
      removeTypingIndicator();
      appendErrorMessage(err.message, query);
    } finally {
      isLoading = false;
      sendBtnEl.disabled = false;
      inputEl.focus();
    }
  }

  function appendMessage(role, text, sources = [], animate = true, providerName = '') {
    const isBot = role === 'bot' || role === 'assistant';
    const msgEl = document.createElement('div');
    msgEl.className = `sited-chat-msg sited-chat-msg--${isBot ? 'bot' : 'user'}`;

    let citationsHtml = '';
    if (isBot && sources && sources.length > 0) {
      citationsHtml = `
        <div class="sited-chat-sources">
          <span class="sited-chat-sources__label">Verified Sources:</span>
          ${sources.map(s => {
        const urlAttr = s.url ? `href="${esc(s.url)}" target="_blank" rel="noopener"` : '';
        return `<a class="sited-chat-citation" ${urlAttr}>
              <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M16 13H8M16 17H8M10 9H8"/></svg>
              <span>${esc(s.title)}${s.section && s.section !== 'General' ? ` (${esc(s.section)})` : ''}</span>
            </a>`;
      }).join('')}
        </div>
      `;
    }

    const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const metaText = isBot ? `ConferAI &middot; ${timeStr}` : timeStr;

    msgEl.innerHTML = `
      <div class="sited-chat-bubble">
        ${isBot ? renderMarkdown(text) : `<p>${esc(text)}</p>`}
        ${citationsHtml}
      </div>
      <div class="sited-chat-meta">${metaText}</div>
    `;

    bodyEl.appendChild(msgEl);
    scrollToBottom();
  }

  function appendErrorMessage(errorMsg, failedQuery) {
    const msgEl = document.createElement('div');
    msgEl.className = 'sited-chat-msg sited-chat-msg--bot';
    msgEl.innerHTML = `
      <div class="sited-chat-bubble" style="border-left: 3px solid var(--red, #E13130);">
        <p><strong>Connection Notice:</strong> ${esc(errorMsg)}</p>
        <button class="sited-chat-chip" type="button" id="sitedRetryBtn" style="margin-top:0.4rem">Retry Question</button>
      </div>
    `;
    bodyEl.appendChild(msgEl);

    const retryBtn = msgEl.querySelector('#sitedRetryBtn');
    if (retryBtn) {
      retryBtn.addEventListener('click', () => {
        msgEl.remove();
        sendMessage(failedQuery);
      });
    }

    scrollToBottom();
  }

  let typingEl = null;
  function showTypingIndicator() {
    if (typingEl) return;
    typingEl = document.createElement('div');
    typingEl.className = 'sited-chat-msg sited-chat-msg--bot';
    typingEl.innerHTML = `
      <div class="sited-chat-typing">
        <span class="sited-chat-typing__dot"></span>
        <span class="sited-chat-typing__dot"></span>
        <span class="sited-chat-typing__dot"></span>
      </div>
    `;
    bodyEl.appendChild(typingEl);
    scrollToBottom();
  }

  function removeTypingIndicator() {
    if (typingEl) {
      typingEl.remove();
      typingEl = null;
    }
  }

  function scrollToBottom() {
    bodyEl.scrollTop = bodyEl.scrollHeight;
  }

  // Initialize on DOMContentLoaded
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initUI);
  } else {
    initUI();
  }
})();

