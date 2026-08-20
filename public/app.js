/* ── State ───────────────────────────────────────────── */
let messages = [];           // [{role, content}] — user/assistant only
let isGenerating = false;
let abortController = null;
let userLocation = null;     // cached city string after first geolocation
let locationRequested = false;
let currentConvoId = null;   // null while viewing a fresh/unsaved "new chat"

/* ── Conversation persistence (localStorage, no login) ── */
const STORAGE_KEY = 'chris-gpt-conversations';
const MAX_STORED_CONVERSATIONS = 50;

function loadConversations() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveConversations() {
  try {
    conversations.sort((a, b) => b.updatedAt - a.updatedAt);
    conversations.length = Math.min(conversations.length, MAX_STORED_CONVERSATIONS);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(conversations));
  } catch {
    // storage full or unavailable (e.g. private browsing) — fail silently
  }
}

let conversations = loadConversations();

/* ── Location ─────────────────────────────────────────── */
async function requestLocation() {
  if (locationRequested) return;
  locationRequested = true;
  if (!navigator.geolocation) return;
  try {
    const pos = await new Promise((resolve, reject) =>
      navigator.geolocation.getCurrentPosition(resolve, reject, { timeout: 5000 })
    );
    const { latitude, longitude } = pos.coords;
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?lat=${latitude}&lon=${longitude}&format=json`,
      { headers: { 'Accept-Language': 'en' } }
    );
    const data = await res.json();
    const a = data.address;
    userLocation = [a.city || a.town || a.village || a.county, a.state, a.country]
      .filter(Boolean).join(', ');
  } catch {
    // denied or unavailable — fine, we just won't send location
  }
}

/* ── DOM refs ─────────────────────────────────────────── */
const messagesEl   = document.getElementById('messages');
let   welcomeEl    = document.getElementById('welcome');
const inputEl      = document.getElementById('input');
const sendBtn      = document.getElementById('send-btn');
const stopBtn      = document.getElementById('stop-btn');
const newChatBtn   = document.getElementById('new-chat-btn');
const convoList    = document.getElementById('conversation-list');
const sidebarEl    = document.getElementById('sidebar');
const sidebarBackdrop  = document.getElementById('sidebar-backdrop');
const menuBtn      = document.getElementById('menu-btn');
const sidebarCloseBtn  = document.getElementById('sidebar-close-btn');
const chatHeaderEl = document.getElementById('chat-header');
const shareBtn     = document.getElementById('share-btn');
const sharedBanner = document.getElementById('shared-banner');
const sharedNewChatBtn = document.getElementById('shared-new-chat-btn');

/* ── Mobile sidebar drawer ─────────────────────────────── */
function openSidebar() {
  sidebarEl.classList.add('open');
  sidebarBackdrop.classList.add('visible');
}

function closeSidebar() {
  sidebarEl.classList.remove('open');
  sidebarBackdrop.classList.remove('visible');
}

menuBtn.addEventListener('click', openSidebar);
sidebarCloseBtn.addEventListener('click', closeSidebar);
sidebarBackdrop.addEventListener('click', closeSidebar);

/* ── Marked config ────────────────────────────────────── */
window.addEventListener('load', () => {
  if (window.marked) {
    marked.setOptions({
      gfm: true,
      breaks: true,
      highlight: (code, lang) => {
        if (window.hljs) {
          if (lang && hljs.getLanguage(lang)) {
            return hljs.highlight(code, { language: lang }).value;
          }
          return hljs.highlightAuto(code).value;
        }
        return code;
      },
    });
  }
});

/* ── Helpers ──────────────────────────────────────────── */
function scrollToBottom(force = false) {
  const threshold = 80;
  const nearBottom =
    messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < threshold;
  if (force || nearBottom) {
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }
}

function renderMarkdown(text) {
  if (!window.marked) return escapeHtml(text).replace(/\n/g, '<br>');
  return marked.parse(text);
}

function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function addCopyButtons(container) {
  container.querySelectorAll('pre').forEach(pre => {
    if (pre.querySelector('.code-header')) return; // already processed

    const codeEl = pre.querySelector('code');
    const lang = [...(codeEl?.classList ?? [])]
      .find(c => c.startsWith('language-'))
      ?.replace('language-', '') ?? '';

    const header = document.createElement('div');
    header.className = 'code-header';

    const langSpan = document.createElement('span');
    langSpan.className = 'code-lang';
    langSpan.textContent = lang || 'code';

    const copyBtn = document.createElement('button');
    copyBtn.className = 'copy-btn';
    copyBtn.textContent = 'Copy';
    copyBtn.addEventListener('click', () => {
      const text = codeEl?.innerText ?? pre.innerText;
      navigator.clipboard.writeText(text).then(() => {
        copyBtn.textContent = 'Copied!';
        copyBtn.classList.add('copied');
        setTimeout(() => {
          copyBtn.textContent = 'Copy';
          copyBtn.classList.remove('copied');
        }, 1800);
      });
    });

    header.appendChild(langSpan);
    header.appendChild(copyBtn);
    pre.insertBefore(header, pre.firstChild);
  });
}

/* ── Message rendering ────────────────────────────────── */
function appendUserMessage(text) {
  welcomeEl?.remove();

  const row = document.createElement('div');
  row.className = 'message user';

  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  bubble.textContent = text;

  row.appendChild(bubble);
  messagesEl.appendChild(row);
  scrollToBottom(true);
}

const LOADING_QUIPS = [
  'please be patient, this is running on a mac mini',
  'asking a computer under a desk, one moment...',
  'the mac mini is doing its best',
  'warming up the hamster wheel...',
  'yes, this is actually running locally. no, the fan is fine',
  'mac mini: "i got this." (it does not got this)',
  'converting electricity into words, please hold',
  'the mac mini appreciates your patience',
];

function appendAssistantPlaceholder() {
  welcomeEl?.remove();

  const row = document.createElement('div');
  row.className = 'message assistant';

  const thinkingBlock = document.createElement('div');
  thinkingBlock.className = 'thinking-block hidden';
  thinkingBlock.innerHTML = `
    <button type="button" class="thinking-header">
      <span class="thinking-spinner"></span>
      <span class="thinking-label">Thinking...</span>
      <svg class="thinking-chevron" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="m6 9 6 6 6-6"/></svg>
    </button>
    <div class="thinking-body"></div>
  `;
  const thinkingLabel = thinkingBlock.querySelector('.thinking-label');
  const thinkingBody  = thinkingBlock.querySelector('.thinking-body');
  thinkingBlock.querySelector('.thinking-header').addEventListener('click', () => {
    if (thinkingBlock.classList.contains('done')) {
      thinkingBlock.classList.toggle('expanded');
    }
  });

  const searchPill = document.createElement('div');
  searchPill.className = 'search-pill hidden';

  const bubble = document.createElement('div');
  bubble.className = 'bubble';

  const cursor = document.createElement('span');
  cursor.className = 'cursor';

  const quip = LOADING_QUIPS[Math.floor(Math.random() * LOADING_QUIPS.length)];
  const loading = document.createElement('span');
  loading.className = 'loading-quip';
  loading.textContent = quip;

  row.appendChild(thinkingBlock);
  row.appendChild(searchPill);
  row.appendChild(bubble);
  row.appendChild(cursor);
  row.appendChild(loading);
  messagesEl.appendChild(row);
  scrollToBottom(true);

  return { bubble, cursor, row, loading, searchPill, thinkingBlock, thinkingLabel, thinkingBody };
}

/* ── Core send logic ──────────────────────────────────── */
async function sendMessage() {
  const text = inputEl.value.trim();
  if (!text || isGenerating) return;

  // update UI
  inputEl.value = '';
  autoResize(inputEl);
  setGenerating(true);

  // add to history + DOM
  messages.push({ role: 'user', content: text });
  appendUserMessage(text);

  const { bubble, cursor, row, loading, searchPill, thinkingBlock, thinkingLabel, thinkingBody } = appendAssistantPlaceholder();
  let accumulated = '';
  let thinkStart = null;
  let thinkTimer = null;

  function stopThinking() {
    if (thinkTimer) clearInterval(thinkTimer);
    thinkTimer = null;
    if (thinkStart) {
      const secs = Math.max(1, Math.round((Date.now() - thinkStart) / 1000));
      thinkingLabel.textContent = `Thought for ${secs}s`;
      thinkingBlock.classList.add('done');
      thinkingBlock.classList.remove('expanded');
    }
  }

  try {
    abortController = new AbortController();

    // get location on first message (no-op after that)
    await requestLocation();

    const context = {
      time: new Date().toLocaleString('en-US', {
        weekday: 'long', year: 'numeric', month: 'long',
        day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
      }),
      location: userLocation,
    };

    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages, context }),
      signal: abortController.signal,
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      throw new Error(err.error || `HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const payload = line.slice(6).trim();

        if (payload === '[DONE]') break;

        try {
          const data = JSON.parse(payload);
          if (data.error) throw new Error(data.error);
          if (data.thinking) {
            loading.remove();
            if (!thinkStart) {
              thinkStart = Date.now();
              thinkingBlock.classList.remove('hidden');
              thinkingBlock.classList.add('expanded');
              thinkTimer = setInterval(() => {
                thinkingLabel.textContent = `Thinking... ${Math.round((Date.now() - thinkStart) / 1000)}s`;
              }, 1000);
            }
            thinkingBody.textContent += data.thinking;
            thinkingBody.scrollTop = thinkingBody.scrollHeight;
            scrollToBottom();
          }
          if (data.status === 'searching') {
            loading.remove();
            searchPill.classList.remove('hidden');
            searchPill.innerHTML = `
              <span class="search-pill-spinner"></span>
              <span class="search-pill-label">Searching for "<em>${escapeHtml(data.query)}</em>"</span>
            `;
          }
          if (data.status === 'search_done') {
            searchPill.innerHTML = `
              <div class="search-pill-header">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/></svg>
                Searched the web
              </div>
              <div class="search-sources">
                ${(data.sources || []).map(s => {
                  const domain = (() => { try { return new URL(s.url).hostname; } catch { return ''; } })();
                  return `<a href="${escapeHtml(s.url)}" target="_blank" rel="noopener" class="source-link">
                    <img src="https://www.google.com/s2/favicons?domain=${domain}&sz=16" width="14" height="14" onerror="this.style.display='none'">
                    <span>${escapeHtml(s.title)}</span>
                  </a>`;
                }).join('')}
              </div>
            `;
          }
          if (data.content) {
            loading.remove();
            if (thinkTimer) stopThinking();
            accumulated += data.content;
            bubble.innerHTML = renderMarkdown(accumulated);
            (bubble.lastElementChild || bubble).appendChild(cursor); // inline at end of last element
            scrollToBottom();
          }
        } catch (parseErr) {
          if (parseErr.message !== 'Unexpected end of JSON input') {
            throw parseErr;
          }
        }
      }
    }

    cursor.remove();
    addCopyButtons(bubble);
    scrollToBottom();

    if (accumulated) {
      const isFirstResponse = !currentConvoId;
      messages.push({ role: 'assistant', content: accumulated });
      persistCurrentConversation(text);
      if (isFirstResponse) generateShareTitleInBackground(currentConvoId);
    }

  } catch (err) {
    cursor.remove();
    if (err.name === 'AbortError') {
      // user stopped — keep whatever was accumulated
      if (accumulated) {
        const isFirstResponse = !currentConvoId;
        bubble.innerHTML = renderMarkdown(accumulated);
        addCopyButtons(bubble);
        messages.push({ role: 'assistant', content: accumulated });
        persistCurrentConversation(text);
        if (isFirstResponse) generateShareTitleInBackground(currentConvoId);
      } else {
        row.remove();
        // also remove the user message from history since there's no response
        messages.pop();
      }
    } else {
      bubble.innerHTML = `<span class="error-msg">Error: ${escapeHtml(err.message)}</span>`;
      messages.pop(); // remove the user msg from history so it can be retried
    }
  } finally {
    if (thinkTimer) stopThinking();
    setGenerating(false);
    abortController = null;
    inputEl.focus();
  }
}

/* ── UI state helpers ─────────────────────────────────── */
function setGenerating(value) {
  isGenerating = value;
  sendBtn.style.display = value ? 'none' : 'flex';
  stopBtn.style.display = value ? 'flex' : 'none';
  inputEl.disabled = value;
}

function autoResize(el) {
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 200) + 'px';
}

function updateSendBtn() {
  sendBtn.disabled = inputEl.value.trim().length === 0 || isGenerating;
}

/* ── New chat ─────────────────────────────────────────── */
function newChat() {
  if (isGenerating) {
    abortController?.abort();
  }
  currentConvoId = null;
  messages = [];
  messagesEl.innerHTML = '';

  // restore welcome screen
  const welcome = document.createElement('div');
  welcome.id = 'welcome';
  welcome.className = 'welcome';
  welcome.innerHTML = `
    <h1 class="welcome-title">Chris-GPT</h1>
    <p class="welcome-subtitle">How can I help you today?</p>
  `;
  messagesEl.appendChild(welcome);
  welcomeEl = welcome;
  renderConvoList();
  updateChatHeader();
  closeSidebar();
  inputEl.focus();
}

/* ── Conversation list (persisted to localStorage) ────── */
function persistCurrentConversation(firstUserMsg) {
  if (!currentConvoId) {
    currentConvoId = `c_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    conversations.unshift({
      id: currentConvoId,
      label: firstUserMsg.slice(0, 40),
      messages,
      updatedAt: Date.now(),
    });
  } else {
    const convo = conversations.find(c => c.id === currentConvoId);
    if (convo) {
      convo.messages = messages;
      convo.updatedAt = Date.now();
    } else {
      conversations.unshift({
        id: currentConvoId,
        label: firstUserMsg.slice(0, 40),
        messages,
        updatedAt: Date.now(),
      });
    }
  }
  saveConversations();
  renderConvoList();
  updateChatHeader();
}

// Fires once per conversation, right after its first response — silent,
// non-blocking background work so the title is already sitting on the convo
// object by the time (if ever) someone hits Share, instead of making them
// wait on an LLM call at share time. Failure just means shareConversation()
// falls back to a generic title later; nothing surfaces to the user here.
async function generateShareTitleInBackground(convoId) {
  const convo = conversations.find(c => c.id === convoId);
  if (!convo) return;
  try {
    const res = await fetch('/api/share-title', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: convo.messages }),
    });
    if (!res.ok) return;
    const { title } = await res.json();
    if (title) {
      convo.shareTitle = title;
      saveConversations();
    }
  } catch {
    // silent — share still works, just without a custom title
  }
}

function deleteConversation(id) {
  const idx = conversations.findIndex(c => c.id === id);
  if (idx === -1) return;
  conversations.splice(idx, 1);
  saveConversations();
  if (id === currentConvoId) {
    newChat();
  } else {
    renderConvoList();
  }
}

function renderConvoList() {
  convoList.innerHTML = '';
  conversations.forEach(item => {
    const row = document.createElement('div');
    row.className = 'convo-row';

    const btn = document.createElement('button');
    btn.className = 'convo-item' + (item.id === currentConvoId ? ' active' : '');
    btn.textContent = item.label || 'Conversation';
    btn.title = item.label;
    btn.addEventListener('click', () => loadConversation(item.id));

    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'convo-delete-btn';
    deleteBtn.title = 'Delete conversation';
    deleteBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/></svg>';
    deleteBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (confirm(`Delete "${item.label || 'this conversation'}"?`)) {
        deleteConversation(item.id);
      }
    });

    row.appendChild(btn);
    row.appendChild(deleteBtn);
    convoList.appendChild(row);
  });
}

function renderConversationMessages(msgs) {
  messagesEl.innerHTML = '';
  msgs.forEach(m => {
    if (m.role === 'user') {
      appendUserMessage(m.content);
    } else if (m.role === 'assistant') {
      const row = document.createElement('div');
      row.className = 'message assistant';
      const bubble = document.createElement('div');
      bubble.className = 'bubble';
      bubble.innerHTML = renderMarkdown(m.content);
      row.appendChild(bubble);
      messagesEl.appendChild(row);
      addCopyButtons(bubble);
    }
  });
  scrollToBottom(true);
}

function loadConversation(id) {
  closeSidebar();
  if (id === currentConvoId) return;
  if (isGenerating) abortController?.abort();
  const convo = conversations.find(c => c.id === id);
  if (!convo) return;
  currentConvoId = id;
  messages = convo.messages;
  renderConversationMessages(messages);
  renderConvoList();
  updateChatHeader();
  inputEl.blur();
}

function updateChatHeader() {
  chatHeaderEl.classList.toggle('hidden', !currentConvoId);
}

/* ── Share links ──
 * Every share is POSTed to dpaste.com (no auth, open CORS) as { title,
 * messages } and linked as /s/<id> — a path segment, not a query string or
 * fragment, so the server can always see it and inject a real preview
 * (title/description) for link unfurls in iMessage/Slack/Twitter/etc.
 * That's a deliberate trade-off: conversations now pass through a third
 * party (and the Mac Mini sees the id, though it still stores nothing) in
 * exchange for share links that actually look like something when pasted,
 * instead of a generic card. Nothing is persisted on the Mac Mini itself
 * either way.
 *
 * The title is generated once per conversation, silently in the
 * background right after its first response (see
 * generateShareTitleInBackground below) — not at share time — so clicking
 * Share never has to wait on an LLM call. If it hasn't finished (or
 * failed) by the time someone shares, convo.shareTitle is just undefined
 * and the server falls back to "Chris-GPT" as the preview title.
 *
 * If dpaste fails for any reason, we fall back to the old fully-local
 * #share=<base64> inline link — longer and preview-less, but still works
 * and touches nothing external. Old #share=<base64>, #share=p:<id>, and
 * ?s=<id> links already shared before this change keep working too. */
const DPASTE_API_URL = 'https://dpaste.com/api/v2/';

function encodeShare(msgs) {
  const bytes = new TextEncoder().encode(JSON.stringify(msgs));
  let binary = '';
  bytes.forEach(b => { binary += String.fromCharCode(b); });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeShare(str) {
  str = str.replace(/-/g, '+').replace(/_/g, '/');
  while (str.length % 4) str += '=';
  const binary = atob(str);
  const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function createPaste(data) {
  const res = await fetch(DPASTE_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      content: JSON.stringify(data),
      syntax: 'json',
      expiry_days: '365',
    }),
  });
  if (!res.ok) throw new Error(`dpaste returned ${res.status}`);
  const pasteUrl = (await res.text()).trim();
  const id = pasteUrl.split('/').filter(Boolean).pop();
  if (!id) throw new Error('dpaste response missing paste id');
  return id;
}

async function fetchPaste(id) {
  const res = await fetch(`https://dpaste.com/${id}.txt`);
  if (!res.ok) throw new Error(`dpaste returned ${res.status}`);
  const parsed = JSON.parse(await res.text());
  // Current format: { title, messages }. Shares made before titles existed
  // stored a bare messages array — still honored.
  return Array.isArray(parsed) ? parsed : parsed.messages;
}

async function shareConversation() {
  if (!currentConvoId) return;
  const convo = conversations.find(c => c.id === currentConvoId);
  if (!convo || convo.messages.length === 0) return;

  let url = `${location.origin}/#share=${encodeShare(convo.messages)}`;
  try {
    const id = await createPaste({ title: convo.shareTitle || null, messages: convo.messages });
    url = `${location.origin}/s/${id}`;
  } catch (err) {
    // dpaste unreachable/rate-limited/etc — fall back to the fully-local
    // inline link so sharing still works, just without a rich preview.
    console.warn('Paste-backed share link failed, falling back to inline:', err);
  }
  try {
    await navigator.clipboard.writeText(url);
    shareBtn.classList.add('copied');
    shareBtn.querySelector('svg').outerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>';
    shareBtn.lastChild.textContent = ' Copied!';
    setTimeout(() => {
      shareBtn.classList.remove('copied');
      shareBtn.querySelector('svg').outerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>';
      shareBtn.lastChild.textContent = ' Share';
    }, 1800);
  } catch {
    // clipboard unavailable — fall back to a prompt so the link is still usable
    window.prompt('Copy this link:', url);
  }
}

function enterSharedView(msgs) {
  document.body.classList.add('shared-view');
  sharedBanner.classList.remove('hidden');
  welcomeEl?.remove();
  renderConversationMessages(msgs);
}

function exitSharedView() {
  document.body.classList.remove('shared-view');
  sharedBanner.classList.add('hidden');
  history.replaceState(null, '', '/'); // back to a clean root, regardless of which share format we arrived from
  newChat();
}

async function checkForSharedConversation() {
  // Current format: /s/<dpaste id> — a path segment, not a query string, so
  // it can't be silently dropped the way ?s= was observed to be by some step
  // in iMessage's link-preview crawl (server-visible either way; gets a real
  // preview card). Legacy formats below are still honored so already-shared
  // links never break.
  const pathMatch = location.pathname.match(/^\/s\/([A-Za-z0-9]+)$/);
  const sParam = new URLSearchParams(location.search).get('s');
  const hashPayload = location.hash.startsWith('#share=') ? location.hash.slice('#share='.length) : null;
  if (!pathMatch && sParam === null && hashPayload === null) return false;

  try {
    const msgs = pathMatch ? await fetchPaste(pathMatch[1])
      : sParam !== null ? await fetchPaste(sParam)
      : hashPayload.startsWith('p:') ? await fetchPaste(hashPayload.slice(2))
      : decodeShare(hashPayload);
    if (!Array.isArray(msgs) || msgs.length === 0) return false;
    enterSharedView(msgs);
    return true;
  } catch {
    return false; // malformed/tampered link, expired paste, or dpaste down — fall through to the normal app
  }
}

/* ── Event listeners ──────────────────────────────────── */
inputEl.addEventListener('input', () => {
  autoResize(inputEl);
  updateSendBtn();
});

inputEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
});

sendBtn.addEventListener('click', sendMessage);

stopBtn.addEventListener('click', () => {
  abortController?.abort();
});

newChatBtn.addEventListener('click', newChat);
shareBtn.addEventListener('click', shareConversation);
sharedNewChatBtn.addEventListener('click', exitSharedView);

// initial state
updateSendBtn();
renderConvoList();
checkForSharedConversation();
