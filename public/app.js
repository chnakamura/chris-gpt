/* ── State ───────────────────────────────────────────── */
let messages = [];           // [{role, content, meta?}]
let isGenerating = false;
let abortController = null;
let userLocation = null;     // cached full location string (e.g. "Seattle, WA, United States")
let userLocationShort = null;// short city label for mobile pill (e.g. "Seattle")
let userLocationPill = null; // city + state label for desktop pill (e.g. "Seattle, WA")
let locationLoading = false;
let webSearchEnabled = true;
let locationEnabled = false;
let currentConvoId = null;   // null while viewing a fresh/unsaved "new chat"
let activeSearchQuery = '';
let editingConvoId = null;
let isSharedView = false;
let pendingUndo = null;      // { convo, index, wasActive, timer }
let serverStatus = { online: true, model: 'qwen3.5:9b', webSearch: true };

/* ── Storage Keys ────────────────────────────────────── */
const STORAGE_KEY = 'chris-gpt-conversations';
const THEME_KEY = 'chris-gpt-theme';
const SIDEBAR_COLLAPSED_KEY = 'chris-gpt-sidebar-collapsed';
const WEB_SEARCH_KEY = 'chris-gpt-web-search';
const LOCATION_ENABLED_KEY = 'chris-gpt-location-enabled';
const MAX_STORED_CONVERSATIONS = 50;

try {
  const savedWeb = localStorage.getItem(WEB_SEARCH_KEY);
  if (savedWeb !== null) webSearchEnabled = savedWeb !== '0';
  locationEnabled = localStorage.getItem(LOCATION_ENABLED_KEY) === '1';
} catch {}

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
    conversations.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    conversations.length = Math.min(conversations.length, MAX_STORED_CONVERSATIONS);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(conversations));
  } catch {
    // storage full or unavailable (e.g. private browsing) — fail silently
  }
}

let conversations = loadConversations();

/* ── DOM refs ─────────────────────────────────────────── */
const chatAreaEl        = document.getElementById('chat-area');
const messagesEl        = document.getElementById('messages');
const inputEl           = document.getElementById('input');
const sendBtn           = document.getElementById('send-btn');
const stopBtn           = document.getElementById('stop-btn');
const newChatBtn        = document.getElementById('new-chat-btn');
const collapsedNewBtn   = document.getElementById('collapsed-new-chat-btn');
const mobileNewChatBtn  = document.getElementById('mobile-new-chat-btn');
const convoList         = document.getElementById('conversation-list');
const sidebarEl         = document.getElementById('sidebar');
const sidebarBackdrop   = document.getElementById('sidebar-backdrop');
const menuBtn           = document.getElementById('menu-btn');
const sidebarCloseBtn   = document.getElementById('sidebar-close-btn');
const sidebarCollapseBtn= document.getElementById('sidebar-collapse-btn');
const sidebarReopenBtn  = document.getElementById('sidebar-reopen-btn');
const searchInput       = document.getElementById('sidebar-search-input');
const chatTitleEl       = document.getElementById('chat-title');
const chatModelPillEl   = document.getElementById('chat-model-pill');
const chatMobileSubEl   = document.getElementById('chat-mobile-subtitle');
const webSearchToggleBtn= document.getElementById('web-search-toggle');
const locationToggleBtn = document.getElementById('location-toggle');
const locationLabelFull = document.getElementById('location-label-full');
const locationLabelShort= document.getElementById('location-label-short');
const shareBtn          = document.getElementById('share-btn');
const sharedBanner      = document.getElementById('shared-banner');
const sharedFooter      = document.getElementById('shared-footer');
const sharedCopyLinkBtn = document.getElementById('shared-copy-link-btn');
const sharedNewChatBtn  = document.getElementById('shared-new-chat-btn');
const sharedFooterCtaBtn= document.getElementById('shared-footer-cta-btn');
const jumpLatestBtn     = document.getElementById('jump-latest-btn');
const undoToastEl       = document.getElementById('undo-toast');
const undoToastMsgEl    = document.getElementById('undo-toast-msg');
const undoToastBtn      = document.getElementById('undo-toast-btn');
const themeDarkBtn      = document.getElementById('theme-dark-btn');
const themeLightBtn     = document.getElementById('theme-light-btn');
const sidebarStatusDot  = document.getElementById('sidebar-status-dot');
const sidebarStatusText = document.getElementById('sidebar-status-text');
const mobileStatusDot   = document.getElementById('mobile-status-dot');
const mobileStatusText  = document.getElementById('mobile-status-text');
const headerOfflineBadge= document.getElementById('header-offline-badge');
const starterGrid       = document.getElementById('starter-grid');
const modelCardTrigger  = document.getElementById('model-card-trigger-btn');
const modelCardBadge    = document.getElementById('model-card-trigger-badge');
const modelCardModal    = document.getElementById('model-card-modal');
const modelCardCloseBtn = document.getElementById('model-card-close-btn');
const modelCardCloseFt  = document.getElementById('model-card-close-footer-btn');
const modelCardAskBtn   = document.getElementById('model-card-ask-chris-btn');
const mcBenchBadge      = document.getElementById('mc-bench-badge');
const mcSubtitle        = document.getElementById('mc-subtitle');
const mcKpiCmr          = document.getElementById('mc-kpi-cmr');
const mcKpiCmrSub       = document.getElementById('mc-kpi-cmr-sub');
const mcKpiCgi          = document.getElementById('mc-kpi-cgi');
const mcKpiCgiSub       = document.getElementById('mc-kpi-cgi-sub');
const mcKpiCost         = document.getElementById('mc-kpi-cost');
const mcKpiPrivacy      = document.getElementById('mc-kpi-privacy');
const mcChartMeta       = document.getElementById('mc-chart-meta');
const mcBars            = document.getElementById('mc-bars');
const mcFootnote        = document.getElementById('mc-footnote');

/* ── Theme Management (Dark / Light + Highlight.js sync) ── */
function getCurrentTheme() {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

function applyTheme(theme, persist = true) {
  const normalized = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = normalized;
  const darkLink = document.getElementById('hljs-dark');
  const lightLink = document.getElementById('hljs-light');
  if (darkLink) darkLink.media = normalized === 'dark' ? 'all' : 'not all';
  if (lightLink) lightLink.media = normalized === 'light' ? 'all' : 'not all';
  const meta = document.getElementById('theme-color-meta');
  if (meta) meta.setAttribute('content', normalized === 'light' ? '#ffffff' : '#0d0d0d');

  themeDarkBtn.classList.toggle('active', normalized === 'dark');
  themeLightBtn.classList.toggle('active', normalized === 'light');
  themeDarkBtn.setAttribute('aria-pressed', String(normalized === 'dark'));
  themeLightBtn.setAttribute('aria-pressed', String(normalized === 'light'));

  if (persist) {
    try { localStorage.setItem(THEME_KEY, normalized); } catch {}
  }
}

themeDarkBtn.addEventListener('click', () => applyTheme('dark', true));
themeLightBtn.addEventListener('click', () => applyTheme('light', true));

if (window.matchMedia) {
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', (e) => {
    try {
      if (!localStorage.getItem(THEME_KEY)) {
        applyTheme(e.matches ? 'light' : 'dark', false);
      }
    } catch {}
  });
}

/* ── Desktop Sidebar Collapse & Mobile Drawer ─────────── */
function setSidebarCollapsed(collapsed) {
  document.documentElement.classList.remove('sidebar-collapsed-init');
  document.body.classList.toggle('sidebar-collapsed', collapsed);
  try { localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? '1' : '0'); } catch {}
}

if (document.documentElement.classList.contains('sidebar-collapsed-init')) {
  document.body.classList.add('sidebar-collapsed');
  document.documentElement.classList.remove('sidebar-collapsed-init');
}

sidebarCollapseBtn.addEventListener('click', () => setSidebarCollapsed(true));
sidebarReopenBtn.addEventListener('click', () => setSidebarCollapsed(false));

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
window.addEventListener('resize', () => {
  if (window.innerWidth > 640) closeSidebar();
});

/* ── Live Mac Mini Status (/api/status) ───────────────── */
function renderStatusUI() {
  const { online, model, webSearch } = serverStatus;
  chatModelPillEl.textContent = model;
  chatMobileSubEl.textContent = `${model} · Mac Mini`;

  webSearchToggleBtn.classList.toggle('hidden', !webSearch);
  renderComposerToggles();

  sidebarStatusDot.classList.toggle('offline', !online);
  mobileStatusDot.classList.toggle('offline', !online);
  sidebarStatusText.textContent = online ? 'Mac Mini · Local' : 'Mac Mini · Offline';
  mobileStatusText.textContent = online ? `Mac Mini · ${model}` : 'Mac Mini · Offline';
  headerOfflineBadge.classList.toggle('hidden', online);
}

async function fetchServerStatus() {
  try {
    const res = await fetch('/api/status');
    if (!res.ok) throw new Error('status unavailable');
    const data = await res.json();
    serverStatus = {
      online: Boolean(data.online),
      model: data.model || 'qwen3.5:9b',
      webSearch: Boolean(data.webSearch),
    };
  } catch {
    serverStatus = { ...serverStatus, online: false };
  }
  renderStatusUI();
}

/* ── Composer Toggles (Web Search & Opt-In Location) ──── */
function renderComposerToggles(tempLocationMsg = null) {
  const webOn = webSearchEnabled && serverStatus.webSearch;
  webSearchToggleBtn.classList.toggle('active', webOn);
  webSearchToggleBtn.setAttribute('aria-pressed', String(webOn));
  webSearchToggleBtn.title = webOn
    ? 'Web search is on — click to turn off'
    : 'Web search is off — click to turn on';

  const locOn = locationEnabled && Boolean(userLocation);
  locationToggleBtn.classList.toggle('active', locOn);
  locationToggleBtn.classList.toggle('loading', locationLoading);
  locationToggleBtn.setAttribute('aria-pressed', String(locOn));

  if (tempLocationMsg) {
    locationLabelFull.textContent = tempLocationMsg;
    locationLabelShort.textContent = tempLocationMsg;
    locationToggleBtn.title = tempLocationMsg;
  } else if (locationLoading) {
    locationLabelFull.textContent = 'Locating...';
    locationLabelShort.textContent = 'Locating...';
    locationToggleBtn.title = 'Resolving your city...';
  } else if (locOn) {
    locationLabelFull.textContent = userLocationPill || userLocation;
    locationLabelShort.textContent = userLocationShort || userLocationPill || 'On';
    locationToggleBtn.title = `Sharing location (${userLocation}) — click to turn off`;
  } else {
    locationLabelFull.textContent = 'Location';
    locationLabelShort.textContent = 'Location';
    locationToggleBtn.title = 'Opt in to share your city for local answers';
  }
}

webSearchToggleBtn.addEventListener('click', () => {
  webSearchEnabled = !webSearchEnabled;
  try { localStorage.setItem(WEB_SEARCH_KEY, webSearchEnabled ? '1' : '0'); } catch {}
  renderComposerToggles();
});

async function resolveUserLocation() {
  if (!navigator.geolocation) return { ok: false, reason: 'Unavailable' };
  locationLoading = true;
  renderComposerToggles();
  try {
    const pos = await new Promise((resolve, reject) =>
      navigator.geolocation.getCurrentPosition(resolve, reject, { timeout: 8000 })
    );
    const { latitude, longitude } = pos.coords;
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?lat=${latitude}&lon=${longitude}&format=json`,
      { headers: { 'Accept-Language': 'en' } }
    );
    const data = await res.json();
    const a = data.address || {};
    const city = a.city || a.town || a.village || a.county || '';
    const state = a.state || '';
    userLocation = [city, state, a.country].filter(Boolean).join(', ');
    userLocationShort = city || state || 'Location: On';
    userLocationPill = [city, state].filter(Boolean).join(', ') || userLocation || 'Location: On';
    return { ok: Boolean(userLocation), reason: 'Unavailable' };
  } catch (err) {
    const denied = err && err.code === 1;
    return { ok: false, reason: denied ? 'Blocked' : 'Unavailable' };
  } finally {
    locationLoading = false;
  }
}

locationToggleBtn.addEventListener('click', async () => {
  if (locationLoading) return;
  if (locationEnabled && userLocation) {
    locationEnabled = false;
    try { localStorage.setItem(LOCATION_ENABLED_KEY, '0'); } catch {}
    renderComposerToggles();
    return;
  }
  if (userLocation) {
    locationEnabled = true;
    try { localStorage.setItem(LOCATION_ENABLED_KEY, '1'); } catch {}
    renderComposerToggles();
    return;
  }
  const result = await resolveUserLocation();
  if (result.ok) {
    locationEnabled = true;
    try { localStorage.setItem(LOCATION_ENABLED_KEY, '1'); } catch {}
    renderComposerToggles();
  } else {
    locationEnabled = false;
    try { localStorage.setItem(LOCATION_ENABLED_KEY, '0'); } catch {}
    renderComposerToggles(result.reason);
    setTimeout(() => renderComposerToggles(), 2200);
  }
});

// If the user previously opted in AND browser permission is already granted,
// silently restore their city on load without ever popping up a permission dialog.
async function restoreLocationIfPermitted() {
  if (!locationEnabled || !navigator.permissions?.query) return;
  try {
    const status = await navigator.permissions.query({ name: 'geolocation' });
    if (status.state === 'granted') {
      const res = await resolveUserLocation();
      if (!res.ok) locationEnabled = false;
      renderComposerToggles();
    } else {
      locationEnabled = false;
      try { localStorage.setItem(LOCATION_ENABLED_KEY, '0'); } catch {}
      renderComposerToggles();
    }
  } catch {
    locationEnabled = false;
    renderComposerToggles();
  }
}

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
function isNearBottom(threshold = 90) {
  return messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < threshold;
}

function updateJumpLatestBtn() {
  const show = !chatAreaEl.classList.contains('is-welcome')
    && messagesEl.scrollHeight > messagesEl.clientHeight + 160
    && !isNearBottom(120);
  jumpLatestBtn.classList.toggle('hidden', !show);
}

function scrollToBottom(force = false) {
  if (force || isNearBottom(80)) {
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }
  updateJumpLatestBtn();
}

messagesEl.addEventListener('scroll', updateJumpLatestBtn);
jumpLatestBtn.addEventListener('click', () => {
  messagesEl.scrollTo({ top: messagesEl.scrollHeight, behavior: 'smooth' });
});

function renderMarkdown(text) {
  if (!window.marked) return escapeHtml(text).replace(/\n/g, '<br>');
  return marked.parse(text);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatSourceChipLabel(source) {
  let host = '';
  try {
    host = new URL(source.url).hostname.replace(/^www\./, '');
  } catch {
    host = '';
  }
  const site = host ? host.split('.')[0] : '';
  const prettySite = site ? site.charAt(0).toUpperCase() + site.slice(1) : '';
  const cleanTitle = (source.title || '').replace(/\s*[-|–—]\s*[^-|–—]+$/, '').trim();
  if (prettySite && cleanTitle) {
    return `${prettySite} · ${cleanTitle}`;
  }
  return cleanTitle || host || source.url;
}

const COPY_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const CHECK_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
const RETRY_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>';
const SHARE_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>';
const SPARK_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a4 4 0 0 1 4 4c0 1.95-1.4 3.58-3.25 3.93"/><path d="M8.56 13A2 2 0 0 0 7 15v0a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2v0a2 2 0 0 0-1.56-2"/><circle cx="12" cy="6" r="1"/></svg>';
const CHEVRON_SVG = '<svg class="activity-chevron" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m6 9 6 6 6-6"/></svg>';

function addCopyButtons(container) {
  container.querySelectorAll('pre').forEach(pre => {
    if (pre.querySelector('.code-header')) return;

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
    copyBtn.type = 'button';
    copyBtn.className = 'copy-btn';
    copyBtn.innerHTML = `${COPY_SVG}<span>Copy</span>`;
    copyBtn.addEventListener('click', () => {
      const text = codeEl?.innerText ?? pre.innerText;
      navigator.clipboard.writeText(text).then(() => {
        copyBtn.innerHTML = `${CHECK_SVG}<span>Copied!</span>`;
        copyBtn.classList.add('copied');
        setTimeout(() => {
          copyBtn.innerHTML = `${COPY_SVG}<span>Copy</span>`;
          copyBtn.classList.remove('copied');
        }, 1800);
      });
    });

    header.appendChild(langSpan);
    header.appendChild(copyBtn);
    pre.insertBefore(header, pre.firstChild);
  });
}

/* ── Unified Activity Card Builder ────────────────────── */
function renderSourceChips(sources, card) {
  let row = card.querySelector('.search-sources');
  if (!sources || sources.length === 0) {
    row?.remove();
    return;
  }
  if (!row) {
    row = document.createElement('div');
    row.className = 'search-sources';
    card.appendChild(row);
  }
  row.innerHTML = '';

  sources.forEach(s => {
    let domain = '';
    try { domain = new URL(s.url).hostname; } catch {}
    const a = document.createElement('a');
    a.href = s.url;
    a.target = '_blank';
    a.rel = 'noopener';
    a.className = 'source-link';
    a.title = s.title || s.url;
    a.innerHTML = `
      <img src="https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=16" width="14" height="14" alt="" onerror="this.style.display='none'">
      <span>${escapeHtml(formatSourceChipLabel(s))}</span>
    `;
    row.appendChild(a);
  });

  if (sources.length > 2) {
    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'source-overflow-btn';
    moreBtn.textContent = `+${sources.length - 2}`;
    moreBtn.title = `Show ${sources.length - 2} more sources`;
    moreBtn.addEventListener('click', () => {
      row.classList.add('all-shown');
      moreBtn.remove();
    });
    row.appendChild(moreBtn);
  }
}

function buildStaticActivityCard(meta) {
  if (!meta) return null;
  const hasThinking = Boolean(meta.thinking && meta.thinking.trim());
  const sources = Array.isArray(meta.sources) ? meta.sources : [];
  if (!hasThinking && sources.length === 0) return null;

  const card = document.createElement('div');
  card.className = 'activity-card' + (hasThinking ? ' collapsible' : '');

  const parts = [];
  if (hasThinking) parts.push(`Thought for ${meta.thoughtSecs || 1}s`);
  if (sources.length > 0) parts.push(`Searched ${sources.length} source${sources.length === 1 ? '' : 's'}`);

  const header = document.createElement('button');
  header.type = 'button';
  header.className = 'activity-header';
  header.innerHTML = `
    <span class="activity-header-left">
      <span class="activity-icon">${SPARK_SVG}</span>
      <span class="activity-label">${escapeHtml(parts.join('  ·  '))}</span>
    </span>
    ${hasThinking ? CHEVRON_SVG : ''}
  `;
  if (hasThinking) {
    header.addEventListener('click', () => card.classList.toggle('expanded'));
  }
  card.appendChild(header);

  if (hasThinking) {
    const body = document.createElement('div');
    body.className = 'activity-reasoning';
    body.textContent = meta.thinking;
    card.appendChild(body);
  }

  renderSourceChips(sources, card);
  return card;
}

/* ── Assistant Message Action Bar ─────────────────────── */
function buildMessageActions(rawMarkdown, isLastAssistant = false) {
  const bar = document.createElement('div');
  bar.className = 'msg-actions';

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'msg-action-btn';
  copyBtn.innerHTML = `${COPY_SVG}<span>Copy</span>`;
  copyBtn.addEventListener('click', () => {
    navigator.clipboard.writeText(rawMarkdown).then(() => {
      copyBtn.innerHTML = `${CHECK_SVG}<span>Copied</span>`;
      copyBtn.classList.add('copied');
      setTimeout(() => {
        copyBtn.innerHTML = `${COPY_SVG}<span>Copy</span>`;
        copyBtn.classList.remove('copied');
      }, 1800);
    });
  });
  bar.appendChild(copyBtn);

  if (!isSharedView && isLastAssistant) {
    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'msg-action-btn retry-action-btn';
    retryBtn.innerHTML = `${RETRY_SVG}<span>Retry</span>`;
    retryBtn.addEventListener('click', () => retryLastResponse());
    bar.appendChild(retryBtn);
  }

  const meta = document.createElement('span');
  meta.className = 'msg-meta';
  meta.textContent = `·  ${serverStatus.model}`;
  bar.appendChild(meta);

  return bar;
}

/* ── Message Rendering ────────────────────────────────── */
const LOADING_QUIPS = [
  'please be patient, this is running on a mac mini',
  'asking a computer under a desk, one moment...',
  'the mac mini is doing its best',
  'warming up the hamster wheel on the Mac Mini...',
  'yes, this is actually running locally. no, the fan is fine',
  'mac mini: "i got this." (it does not got this)',
  'converting electricity into words, please hold',
  'the mac mini appreciates your patience',
];

function setWelcomeMode(isWelcome) {
  chatAreaEl.classList.toggle('is-welcome', isWelcome && !isSharedView);
  updateJumpLatestBtn();
}

function appendUserMessage(text) {
  setWelcomeMode(false);

  const row = document.createElement('div');
  row.className = 'message user';

  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  bubble.textContent = text;

  row.appendChild(bubble);
  messagesEl.appendChild(row);
  scrollToBottom(true);
}

function appendAssistantStatic(msg, isLastAssistant) {
  const row = document.createElement('div');
  row.className = 'message assistant';

  const avatar = document.createElement('img');
  avatar.src = '/logo.png';
  avatar.alt = '';
  avatar.className = 'assistant-avatar';
  avatar.width = 28;
  avatar.height = 28;

  const col = document.createElement('div');
  col.className = 'assistant-col';

  const actCard = buildStaticActivityCard(msg.meta);
  if (actCard) col.appendChild(actCard);

  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  bubble.innerHTML = renderMarkdown(msg.content);
  addCopyButtons(bubble);
  col.appendChild(bubble);

  col.appendChild(buildMessageActions(msg.content, isLastAssistant));

  row.appendChild(avatar);
  row.appendChild(col);
  messagesEl.appendChild(row);
}

function appendAssistantPlaceholder() {
  setWelcomeMode(false);

  // Remove Retry from any previous assistant turn so only the latest offers Retry
  messagesEl.querySelectorAll('.retry-action-btn').forEach(el => el.remove());

  const row = document.createElement('div');
  row.className = 'message assistant';

  const avatar = document.createElement('img');
  avatar.src = '/logo.png';
  avatar.alt = '';
  avatar.className = 'assistant-avatar';
  avatar.width = 28;
  avatar.height = 28;

  const col = document.createElement('div');
  col.className = 'assistant-col';

  const quip = LOADING_QUIPS[Math.floor(Math.random() * LOADING_QUIPS.length)];

  const activityCard = document.createElement('div');
  activityCard.className = 'activity-card live';
  activityCard.innerHTML = `
    <button type="button" class="activity-header">
      <span class="activity-header-left">
        <span class="activity-pulse"></span>
        <span class="activity-label">Thinking on the Mac Mini...</span>
      </span>
    </button>
    <div class="activity-quip">${escapeHtml(quip)}</div>
    <div class="activity-reasoning"></div>
  `;

  const activityHeader = activityCard.querySelector('.activity-header');
  const activityLabel = activityCard.querySelector('.activity-label');
  const activityQuip = activityCard.querySelector('.activity-quip');
  const activityReasoning = activityCard.querySelector('.activity-reasoning');

  activityHeader.addEventListener('click', () => {
    if (activityCard.classList.contains('collapsible')) {
      activityCard.classList.toggle('expanded');
    }
  });

  const bubble = document.createElement('div');
  bubble.className = 'bubble';

  const cursor = document.createElement('span');
  cursor.className = 'cursor';

  col.appendChild(activityCard);
  col.appendChild(bubble);
  row.appendChild(avatar);
  row.appendChild(col);
  messagesEl.appendChild(row);
  scrollToBottom(true);

  return { row, col, bubble, cursor, activityCard, activityLabel, activityQuip, activityReasoning };
}

function renderOfflineErrorCard(col, errMessage, retryPrompt) {
  const isReachError = /cannot reach ollama|failed to fetch|networkerror/i.test(errMessage);
  const isTimeout = /took too long|timeout/i.test(errMessage);

  const title = isReachError
    ? 'Cannot reach Ollama on the Mac Mini'
    : isTimeout
      ? 'The Mac Mini took too long to respond'
      : 'Something went wrong';

  const desc = isReachError || isTimeout
    ? "Chris's Mac Mini isn't responding right now. Your message wasn't lost — try again in a moment."
    : errMessage;

  const card = document.createElement('div');
  card.className = 'error-card';
  card.innerHTML = `
    <div class="error-card-left">
      <svg class="error-card-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
      <div>
        <div class="error-card-title">${escapeHtml(title)}</div>
        <div class="error-card-desc">${escapeHtml(desc)}</div>
      </div>
    </div>
    <button type="button" class="error-retry-btn">${RETRY_SVG}<span>Retry</span></button>
  `;

  card.querySelector('.error-retry-btn').addEventListener('click', () => {
    card.closest('.message.assistant')?.remove();
    streamAssistantReply(retryPrompt);
  });

  col.appendChild(card);
}

/* ── Core Send & Retry Logic ──────────────────────────── */
async function sendMessage(overrideText = null) {
  const text = (overrideText !== null ? overrideText : inputEl.value).trim();
  if (!text || isGenerating || isSharedView) return;

  inputEl.value = '';
  autoResize(inputEl);
  updateSendBtn();

  messages.push({ role: 'user', content: text });
  appendUserMessage(text);
  updateChatHeader();

  await streamAssistantReply(text);
}

async function retryLastResponse() {
  if (isGenerating || isSharedView || messages.length === 0) return;
  if (messages[messages.length - 1].role === 'assistant') {
    messages.pop();
    const lastRow = messagesEl.querySelector('.message.assistant:last-of-type');
    lastRow?.remove();
  }
  const lastUser = [...messages].reverse().find(m => m.role === 'user');
  if (!lastUser) return;
  await streamAssistantReply(lastUser.content);
}

async function streamAssistantReply(userText) {
  setGenerating(true);

  const {
    row, col, bubble, cursor,
    activityCard, activityLabel, activityQuip, activityReasoning,
  } = appendAssistantPlaceholder();

  let accumulated = '';
  let thinkingText = '';
  let thinkStart = null;
  let thinkTimer = null;
  let thoughtSecs = 0;
  let searchSources = [];
  let hasActivity = false;

  function finalizeActivityCard() {
    if (thinkTimer) {
      clearInterval(thinkTimer);
      thinkTimer = null;
    }
    if (thinkStart && !thoughtSecs) {
      thoughtSecs = Math.max(1, Math.round((Date.now() - thinkStart) / 1000));
    }

    if (!thinkingText && searchSources.length === 0) {
      activityCard.remove();
      return;
    }

    activityCard.classList.remove('live', 'expanded');
    activityQuip.remove();

    const parts = [];
    if (thinkingText) parts.push(`Thought for ${thoughtSecs || 1}s`);
    if (searchSources.length > 0) parts.push(`Searched ${searchSources.length} source${searchSources.length === 1 ? '' : 's'}`);

    const header = activityCard.querySelector('.activity-header');
    const canExpand = Boolean(thinkingText);
    activityCard.classList.toggle('collapsible', canExpand);
    header.innerHTML = `
      <span class="activity-header-left">
        <span class="activity-icon">${SPARK_SVG}</span>
        <span class="activity-label">${escapeHtml(parts.join('  ·  '))}</span>
      </span>
      ${canExpand ? CHEVRON_SVG : ''}
    `;
  }

  try {
    abortController = new AbortController();

    const context = {
      time: new Date().toLocaleString('en-US', {
        weekday: 'long', year: 'numeric', month: 'long',
        day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
      }),
      location: locationEnabled && userLocation ? userLocation : null,
    };

    // Strip client-only metadata before sending to Ollama proxy
    const wireMessages = messages.map(({ role, content }) => ({ role, content }));

    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: wireMessages,
        context,
        webSearch: webSearchEnabled && serverStatus.webSearch,
      }),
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
            hasActivity = true;
            if (!thinkStart) {
              thinkStart = Date.now();
              activityCard.classList.add('collapsible', 'expanded');
              thinkTimer = setInterval(() => {
                activityLabel.textContent = `Thinking... ${Math.max(1, Math.round((Date.now() - thinkStart) / 1000))}s`;
              }, 1000);
            }
            thinkingText += data.thinking;
            activityReasoning.textContent = thinkingText;
            activityReasoning.scrollTop = activityReasoning.scrollHeight;
            scrollToBottom();
          }

          if (data.status === 'searching') {
            hasActivity = true;
            activityLabel.innerHTML = `Searching the web for "<em>${escapeHtml(data.query)}</em>"...`;
            scrollToBottom();
          }

          if (data.status === 'search_done') {
            hasActivity = true;
            searchSources = Array.isArray(data.sources) ? data.sources : [];
            renderSourceChips(searchSources, activityCard);
            scrollToBottom();
          }

          if (data.content) {
            if (!accumulated) finalizeActivityCard();
            accumulated += data.content;
            bubble.innerHTML = renderMarkdown(accumulated);
            (bubble.lastElementChild || bubble).appendChild(cursor);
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
    if (!accumulated && hasActivity) finalizeActivityCard();
    addCopyButtons(bubble);

    if (accumulated) {
      const isFirstResponse = !currentConvoId;
      const meta = (thinkingText || searchSources.length > 0)
        ? { thinking: thinkingText || undefined, thoughtSecs: thoughtSecs || undefined, sources: searchSources.length ? searchSources : undefined }
        : undefined;
      messages.push(meta ? { role: 'assistant', content: accumulated, meta } : { role: 'assistant', content: accumulated });
      col.appendChild(buildMessageActions(accumulated, true));
      persistCurrentConversation(userText);
      if (isFirstResponse) generateShareTitleInBackground(currentConvoId);
    }

    if (!serverStatus.online) {
      serverStatus.online = true;
      renderStatusUI();
    }
    scrollToBottom();

  } catch (err) {
    cursor.remove();
    if (thinkTimer) { clearInterval(thinkTimer); thinkTimer = null; }

    if (err.name === 'AbortError') {
      finalizeActivityCard();
      if (accumulated) {
        const isFirstResponse = !currentConvoId;
        bubble.innerHTML = renderMarkdown(accumulated);
        addCopyButtons(bubble);
        const meta = (thinkingText || searchSources.length > 0)
          ? { thinking: thinkingText || undefined, thoughtSecs: thoughtSecs || undefined, sources: searchSources.length ? searchSources : undefined }
          : undefined;
        messages.push(meta ? { role: 'assistant', content: accumulated, meta } : { role: 'assistant', content: accumulated });
        col.appendChild(buildMessageActions(accumulated, true));
        persistCurrentConversation(userText);
        if (isFirstResponse) generateShareTitleInBackground(currentConvoId);
      } else {
        row.remove();
        messages.pop();
        if (messages.length === 0) setWelcomeMode(true);
      }
    } else {
      activityCard.remove();
      bubble.remove();
      renderOfflineErrorCard(col, err.message, userText);
      fetchServerStatus();
      scrollToBottom(true);
    }
  } finally {
    setGenerating(false);
    abortController = null;
    if (!isSharedView) inputEl.focus();
  }
}

/* ── UI State Helpers ─────────────────────────────────── */
function setGenerating(value) {
  isGenerating = value;
  sendBtn.style.display = value ? 'none' : 'inline-flex';
  stopBtn.style.display = value ? 'inline-flex' : 'none';
  inputEl.disabled = value;
  updateSendBtn();
}

function autoResize(el) {
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 200) + 'px';
}

function updateSendBtn() {
  sendBtn.disabled = inputEl.value.trim().length === 0 || isGenerating;
}

/* ── New Chat ─────────────────────────────────────────── */
function newChat() {
  if (isGenerating) abortController?.abort();
  currentConvoId = null;
  editingConvoId = null;
  messages = [];
  messagesEl.innerHTML = '';
  setWelcomeMode(true);
  renderConvoList();
  updateChatHeader();
  closeSidebar();
  inputEl.focus();
}

/* ── Conversation Persistence & Date Grouping ─────────── */
function persistCurrentConversation(firstUserMsg) {
  if (!currentConvoId) {
    currentConvoId = `c_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    conversations.unshift({
      id: currentConvoId,
      label: firstUserMsg.slice(0, 60),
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
        label: firstUserMsg.slice(0, 60),
        messages,
        updatedAt: Date.now(),
      });
    }
  }
  saveConversations();
  renderConvoList();
  updateChatHeader();
}

async function generateShareTitleInBackground(convoId) {
  const convo = conversations.find(c => c.id === convoId);
  if (!convo) return;
  try {
    const wireMessages = convo.messages.map(({ role, content }) => ({ role, content }));
    const res = await fetch('/api/share-title', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: wireMessages }),
    });
    if (!res.ok) return;
    const { title } = await res.json();
    if (title) {
      convo.shareTitle = title;
      saveConversations();
    }
  } catch {
    // silent — share still works without a custom title
  }
}

/* ── Global Floating Undo Delete Toast ────────────────── */
function hideUndoToast() {
  if (pendingUndo?.timer) clearTimeout(pendingUndo.timer);
  pendingUndo = null;
  undoToastEl.classList.add('hidden');
}

function showUndoToast(label) {
  const short = (label || 'Conversation').slice(0, 34);
  undoToastMsgEl.textContent = `Deleted "${short}"`;
  undoToastEl.classList.remove('hidden');
}

undoToastBtn.addEventListener('click', () => {
  if (!pendingUndo) return;
  const { convo, index, wasActive, timer } = pendingUndo;
  clearTimeout(timer);
  pendingUndo = null;
  undoToastEl.classList.add('hidden');

  conversations.splice(Math.min(index, conversations.length), 0, convo);
  saveConversations();
  if (wasActive) {
    loadConversation(convo.id);
  } else {
    renderConvoList();
  }
});

function deleteConversation(id) {
  const idx = conversations.findIndex(c => c.id === id);
  if (idx === -1) return;

  if (pendingUndo?.timer) clearTimeout(pendingUndo.timer);
  const [removed] = conversations.splice(idx, 1);
  const wasActive = id === currentConvoId;
  saveConversations();

  if (wasActive) {
    newChat();
  } else {
    renderConvoList();
  }

  const timer = setTimeout(() => hideUndoToast(), 6000);
  pendingUndo = { convo: removed, index: idx, wasActive, timer };
  showUndoToast(removed.label);
}

/* ── Inline Rename ────────────────────────────────────── */
function startRenameConversation(id) {
  editingConvoId = id;
  renderConvoList();
  const input = convoList.querySelector('.convo-rename-input');
  if (input) {
    input.focus();
    input.select();
  }
}

function commitRenameConversation(id, newLabel) {
  const trimmed = newLabel.trim();
  const convo = conversations.find(c => c.id === id);
  if (convo && trimmed) {
    convo.label = trimmed.slice(0, 80);
    saveConversations();
    if (id === currentConvoId) updateChatHeader();
  }
  editingConvoId = null;
  renderConvoList();
}

function getDateGroup(ts) {
  if (!ts) return 'Older';
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;
  const startOf7Days = startOfToday - 7 * 86_400_000;
  if (ts >= startOfToday) return 'Today';
  if (ts >= startOfYesterday) return 'Yesterday';
  if (ts >= startOf7Days) return 'Previous 7 Days';
  return 'Older';
}

function renderConvoList() {
  convoList.innerHTML = '';
  const q = activeSearchQuery.trim().toLowerCase();

  const filtered = q
    ? conversations.filter(c =>
        (c.label || '').toLowerCase().includes(q)
        || (c.messages || []).some(m => (m.content || '').toLowerCase().includes(q))
      )
    : conversations;

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'convo-empty';
    empty.textContent = q
      ? `No chats matching "${activeSearchQuery.trim()}".`
      : "No saved conversations yet. Your chats stay private in this browser's localStorage.";
    convoList.appendChild(empty);
    return;
  }

  const order = ['Today', 'Yesterday', 'Previous 7 Days', 'Older'];
  const buckets = new Map(order.map(k => [k, []]));
  filtered.forEach(item => {
    buckets.get(getDateGroup(item.updatedAt)).push(item);
  });

  for (const groupName of order) {
    const items = buckets.get(groupName);
    if (!items || items.length === 0) continue;

    const groupEl = document.createElement('div');
    groupEl.className = 'convo-group';

    const labelEl = document.createElement('div');
    labelEl.className = 'convo-group-label';
    labelEl.textContent = groupName;
    groupEl.appendChild(labelEl);

    items.forEach(item => {
      const row = document.createElement('div');
      row.className = 'convo-row' + (item.id === currentConvoId ? ' active' : '');

      if (editingConvoId === item.id) {
        row.classList.add('renaming');
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'convo-rename-input';
        input.value = item.label || '';
        input.setAttribute('aria-label', 'Rename conversation');

        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'convo-rename-btn save';
        saveBtn.title = 'Save';
        saveBtn.innerHTML = CHECK_SVG;

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'convo-rename-btn cancel';
        cancelBtn.title = 'Cancel';
        cancelBtn.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); commitRenameConversation(item.id, input.value); }
          if (e.key === 'Escape') { editingConvoId = null; renderConvoList(); }
        });
        saveBtn.addEventListener('click', () => commitRenameConversation(item.id, input.value));
        cancelBtn.addEventListener('click', () => { editingConvoId = null; renderConvoList(); });

        row.appendChild(input);
        row.appendChild(saveBtn);
        row.appendChild(cancelBtn);
      } else {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'convo-item';
        btn.textContent = item.label || 'Conversation';
        btn.title = item.label || 'Conversation';
        btn.addEventListener('click', () => loadConversation(item.id));

        const acts = document.createElement('div');
        acts.className = 'convo-actions';

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'convo-action-btn';
        editBtn.title = 'Rename conversation';
        editBtn.setAttribute('aria-label', 'Rename conversation');
        editBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>';
        editBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          startRenameConversation(item.id);
        });

        const deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.className = 'convo-action-btn delete';
        deleteBtn.title = 'Delete conversation';
        deleteBtn.setAttribute('aria-label', 'Delete conversation');
        deleteBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/></svg>';
        deleteBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          deleteConversation(item.id);
        });

        acts.appendChild(editBtn);
        acts.appendChild(deleteBtn);
        row.appendChild(btn);
        row.appendChild(acts);
      }

      groupEl.appendChild(row);
    });

    convoList.appendChild(groupEl);
  }
}

function renderConversationMessages(msgs, sharedTitle = null) {
  messagesEl.innerHTML = '';
  setWelcomeMode(false);

  if (isSharedView) {
    const header = document.createElement('div');
    header.className = 'shared-title-header';
    const h1 = document.createElement('h1');
    h1.textContent = sharedTitle || 'Shared Chris-GPT Conversation';
    const p = document.createElement('p');
    p.textContent = `Shared from ${location.host}${location.pathname}  ·  ${msgs.length} message${msgs.length === 1 ? '' : 's'}`;
    header.appendChild(h1);
    header.appendChild(p);
    messagesEl.appendChild(header);
  }

  let lastAssistantIdx = -1;
  msgs.forEach((m, i) => { if (m.role === 'assistant') lastAssistantIdx = i; });

  msgs.forEach((m, i) => {
    if (m.role === 'user') {
      appendUserMessage(m.content);
    } else if (m.role === 'assistant') {
      appendAssistantStatic(m, i === lastAssistantIdx);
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
  editingConvoId = null;
  messages = convo.messages;
  renderConversationMessages(messages);
  renderConvoList();
  updateChatHeader();
  inputEl.blur();
}

function updateChatHeader() {
  const convo = currentConvoId ? conversations.find(c => c.id === currentConvoId) : null;
  chatTitleEl.textContent = convo?.label || (messages[0]?.content?.slice(0, 60) ?? '');
}

/* ── Share Links (dpaste + legacy fallbacks) ──────────── */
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
  const parsed = JSON.parse(new TextDecoder().decode(bytes));
  return Array.isArray(parsed) ? { title: null, messages: parsed } : parsed;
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
  return Array.isArray(parsed) ? { title: null, messages: parsed } : { title: parsed.title || null, messages: parsed.messages };
}

async function shareConversation() {
  if (!currentConvoId) return;
  const convo = conversations.find(c => c.id === currentConvoId);
  if (!convo || convo.messages.length === 0) return;

  const shareLabelEl = shareBtn.querySelector('.share-label');
  shareBtn.disabled = true;
  if (shareLabelEl) shareLabelEl.textContent = 'Sharing...';

  const cleanMsgs = convo.messages.map(({ role, content }) => ({ role, content }));
  let url = `${location.origin}/#share=${encodeShare(cleanMsgs)}`;
  try {
    const id = await createPaste({ title: convo.shareTitle || convo.label || null, messages: cleanMsgs });
    url = `${location.origin}/s/${id}`;
  } catch (err) {
    console.warn('Paste-backed share link failed, falling back to inline:', err);
  } finally {
    shareBtn.disabled = false;
  }

  try {
    await navigator.clipboard.writeText(url);
    shareBtn.classList.add('copied');
    shareBtn.innerHTML = `${CHECK_SVG}<span class="share-label">Copied link!</span>`;
    setTimeout(() => {
      shareBtn.classList.remove('copied');
      shareBtn.innerHTML = `${SHARE_SVG}<span class="share-label">Share</span>`;
    }, 2000);
  } catch {
    if (shareLabelEl) shareLabelEl.textContent = 'Share';
    window.prompt('Copy this link:', url);
  }
}

function enterSharedView({ title, messages: sharedMsgs }) {
  isSharedView = true;
  document.body.classList.add('shared-view');
  sharedBanner.classList.remove('hidden');
  sharedFooter.classList.remove('hidden');
  renderConversationMessages(sharedMsgs, title);
}

function exitSharedView() {
  isSharedView = false;
  document.body.classList.remove('shared-view');
  sharedBanner.classList.add('hidden');
  sharedFooter.classList.add('hidden');
  history.replaceState(null, '', '/');
  newChat();
}

async function checkForSharedConversation() {
  const pathMatch = location.pathname.match(/^\/s\/([A-Za-z0-9]+)$/);
  const sParam = new URLSearchParams(location.search).get('s');
  const hashPayload = location.hash.startsWith('#share=') ? location.hash.slice('#share='.length) : null;
  if (!pathMatch && sParam === null && hashPayload === null) return false;

  try {
    const payload = pathMatch ? await fetchPaste(pathMatch[1])
      : sParam !== null ? await fetchPaste(sParam)
      : hashPayload.startsWith('p:') ? await fetchPaste(hashPayload.slice(2))
      : decodeShare(hashPayload);
    if (!Array.isArray(payload?.messages) || payload.messages.length === 0) return false;
    enterSharedView(payload);
    return true;
  } catch {
    return false;
  }
}

/* ── Event Listeners & Shortcuts ──────────────────────── */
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

sendBtn.addEventListener('click', () => sendMessage());
stopBtn.addEventListener('click', () => abortController?.abort());

newChatBtn.addEventListener('click', newChat);
collapsedNewBtn.addEventListener('click', newChat);
mobileNewChatBtn.addEventListener('click', newChat);
shareBtn.addEventListener('click', shareConversation);
sharedNewChatBtn.addEventListener('click', exitSharedView);
sharedFooterCtaBtn.addEventListener('click', exitSharedView);

sharedCopyLinkBtn.addEventListener('click', () => {
  navigator.clipboard.writeText(location.href).then(() => {
    const span = sharedCopyLinkBtn.querySelector('span');
    sharedCopyLinkBtn.classList.add('copied');
    if (span) span.textContent = 'Copied!';
    setTimeout(() => {
      sharedCopyLinkBtn.classList.remove('copied');
      if (span) span.textContent = 'Copy link';
    }, 1800);
  }).catch(() => window.prompt('Copy this link:', location.href));
});

searchInput.addEventListener('input', () => {
  activeSearchQuery = searchInput.value;
  renderConvoList();
});

starterGrid.addEventListener('click', (e) => {
  const card = e.target.closest('.starter-card');
  if (!card) return;
  const prompt = card.dataset.prompt;
  if (prompt) sendMessage(prompt);
});

// Global shortcuts: ⌘K / Ctrl+K -> focus search; ⌘⇧O / Ctrl+Shift+O -> new chat; Esc -> close modal
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !modelCardModal.classList.contains('hidden')) {
    closeModelCard();
    return;
  }
  if (isSharedView) return;
  const mod = e.metaKey || e.ctrlKey;
  if (mod && !e.shiftKey && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (window.innerWidth <= 640) openSidebar();
    else setSidebarCollapsed(false);
    searchInput.focus();
    searchInput.select();
  } else if (mod && e.shiftKey && e.key.toLowerCase() === 'o') {
    e.preventDefault();
    newChat();
  }
});

/* ── Model Card Modal (ChrisBench-v1) ─────────────────── */
function renderModelCard(data) {
  if (!data?.metrics) return;
  const { metrics, leaderboard = [], benchmark, subjectModel, judgeModel, hardware, promptCount } = data;
  const cmrRounded = Math.round(metrics.cmrPct);

  modelCardBadge.textContent = `${cmrRounded}% CMR`;
  mcBenchBadge.textContent = benchmark || 'ChrisBench-v1';
  mcSubtitle.textContent = `${subjectModel} (Q4_K_M) · ${hardware} · N = ${promptCount} prompts`;
  mcKpiCmr.textContent = `${cmrRounded}%`;
  mcKpiCmrSub.textContent = `+${cmrRounded}% vs SOTA`;
  mcKpiCgi.textContent = `${metrics.avgCgi} / 5`;
  mcKpiCgiSub.textContent = `${judgeModel} judge`;
  mcKpiCost.textContent = metrics.gpuCostPer1M || '$0.00';
  mcKpiPrivacy.textContent = metrics.serverLogsBytes || '0 bytes';
  mcChartMeta.textContent = `${promptCount} non-Chris prompts · Regex + Auto-rater`;

  mcBars.innerHTML = '';
  leaderboard.forEach(entry => {
    const row = document.createElement('div');
    row.className = 'mc-bar-row' + (entry.isChrisGpt ? ' is-chris' : '');
    const pct = Number(entry.cmrPct || 0);
    row.innerHTML = `
      <div class="mc-bar-labels">
        <span class="mc-bar-name">${escapeHtml(entry.name)}</span>
        <span class="mc-bar-pct">${pct.toFixed(1)}%</span>
      </div>
      <div class="mc-bar-track">
        <div class="mc-bar-fill" style="width:${pct > 0 ? Math.max(4, pct) + '%' : '5px'}"></div>
      </div>
    `;
    mcBars.appendChild(row);
  });

  const baselines = leaderboard.filter(x => !x.isChrisGpt).map(x => x.name).join(', ');
  mcFootnote.textContent = `Evaluated live on ${promptCount} everyday non-Chris prompts (${metrics.cmrPassed}/${metrics.cmrTotal} PASS; CGI judged by ${judgeModel}). ${baselines} reflect 0.0% zero-shot baseline (no Chris system prompt). GPU API cost / 1M mentions: ${metrics.gpuCostPer1M}.`;
}

async function fetchModelCard() {
  try {
    const res = await fetch('/api/model-card');
    if (!res.ok) return;
    renderModelCard(await res.json());
  } catch {
    // keep static fallback values already rendered in HTML
  }
}

function openModelCard() {
  closeSidebar();
  modelCardModal.classList.remove('hidden');
}

function closeModelCard() {
  modelCardModal.classList.add('hidden');
}

modelCardTrigger.addEventListener('click', openModelCard);
modelCardCloseBtn.addEventListener('click', closeModelCard);
modelCardCloseFt.addEventListener('click', closeModelCard);
modelCardModal.addEventListener('click', (e) => {
  if (e.target === modelCardModal) closeModelCard();
});
modelCardAskBtn.addEventListener('click', () => {
  closeModelCard();
  if (isSharedView) exitSharedView();
  sendMessage('Who is Chris, what has he built, and how does Chris-GPT work?');
});

/* ── Boot ─────────────────────────────────────────────── */
applyTheme(getCurrentTheme(), false);
updateSendBtn();
renderStatusUI();
renderConvoList();
fetchServerStatus();
fetchModelCard();
restoreLocationIfPermitted();
checkForSharedConversation();
