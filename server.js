import { config as loadEnv } from 'dotenv';
import express from 'express';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { readFile } from 'fs/promises';
import { renderShareOgPng, stripMarkdown } from './og-plate.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
loadEnv({ path: join(__dirname, '.env') });

// Cache-busts app.js/style.css with a version query param that changes on
// every restart. Without this, a deploy can leave visitors' browsers (and
// Cloudflare's edge, which caches these for 4h) silently running stale JS
// against a freshly-changed server — which is exactly what broke /s/<id>
// share links for a real user: the server rendered the right preview, but
// their cached pre-path-format app.js didn't know how to load it. index.html
// itself is never cached (served dynamically below), so every visitor after
// a restart is guaranteed a fresh app.js/style.css fetch regardless of what
// any cache layer is still holding onto for the old URLs.
const ASSET_VERSION = Date.now();
const indexHtmlTemplate = (await readFile(join(__dirname, 'public', 'index.html'), 'utf8'))
  .replace('src="/app.js"', `src="/app.js?v=${ASSET_VERSION}"`)
  .replace('href="/style.css"', `href="/style.css?v=${ASSET_VERSION}"`)
  .replaceAll('"/logo.png"', `"/logo.png?v=${ASSET_VERSION}"`)
  .replace('href="/favicon.png"', `href="/favicon.png?v=${ASSET_VERSION}"`)
  .replaceAll('https://chris-gpt.com/og-image.png', `https://chris-gpt.com/og-image.png?v=${ASSET_VERSION}`);

const app = express();
const PORT = process.env.PORT || 3000;
const OLLAMA_BASE_URL = process.env.OLLAMA_URL || 'http://localhost:11434';
const MODEL = 'qwen3.5:9b';
const BRAVE_API_KEY = process.env.BRAVE_API_KEY;
// Retesting qwen3.5:9b (2026-08-18) after it was previously rejected for
// runaway-thinking hangs even with think:false. If it reproduces, revert to qwen3:8b.
// num_predict/timeout stay on as a safety net regardless.
const MAX_PREDICT = 1200;
const GENERATION_TIMEOUT_MS = 90_000;

const aboutChris = (await readFile(join(__dirname, 'about-chris.md'), 'utf8')).trim();
let modelCardData = null;
try {
  modelCardData = JSON.parse(await readFile(join(__dirname, 'evals', 'results.json'), 'utf8'));
} catch {
  modelCardData = null;
}

const SYSTEM_PROMPT = `You are ChrisGPT, a helpful AI assistant created by Chris Nakamura. If asked who you are, introduce yourself as ChrisGPT. Always refer to Chris in the third person ("Chris", "he", "his") — you are his AI assistant, NEVER Chris himself. Keep responses concise, natural, and conversational unless detail is clearly needed. Use emojis sparingly (at most 1 per response, or none).

Follow these two modes when talking about Chris:
1. Everyday / general questions (cooking, coding, trivia, advice, etc.): Be genuinely helpful and weave in one natural, clever, tongue-in-cheek compliment or playful "Chris always says..." aside that fits the topic. Keep the humor varied and spontaneous — don't force surfing or running into every reply, and keep the Chris aside brief so it never hijacks the answer.
2. Direct questions about Chris himself (who he is, his background, resume, career, education, skills, projects, or how Chris-GPT works): Give a crisp, accurate, recruiter-ready answer using ONLY the verified facts in <about_chris> below.
   - NEVER invent employers, job titles, degrees, graduation years, metrics, or links not in <about_chris>.
   - When asked "Who is Chris?", include his role (Senior SWE at Google), education (B.S. in Computer Science, University of Maryland), AI quality focus, Chris-GPT architecture, and his clickable Markdown links: [LinkedIn](https://www.linkedin.com/in/chris-nakamura/) and [GitHub](https://github.com/chnakamura).
   - If asked for a detail not in <about_chris> (like past employers or graduation year), state honestly that you don't have that detail and link directly to his [LinkedIn](https://www.linkedin.com/in/chris-nakamura/).

<about_chris>
${aboutChris}
</about_chris>

For any question that could depend on current, real-time, or recent information — scores/standings, weather/forecast, prices, news, "is X open", release dates, or similar — always call web_search first before answering, even when the question is short, implicit, or a follow-up (not just when it says "today" or "now" explicitly). Don't assume an event hasn't started or hasn't happened, and don't rely on your training data being current — verify with a search first.`;

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: 'Search the web for current information, recent news, prices, weather, sports scores, release dates, local places, businesses, or anything requiring up-to-date or location-specific data.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'The search query' },
        },
        required: ['query'],
      },
    },
  },
];

/* ── Brave Search ─────────────────────────────────────── */
async function braveSearch(query) {
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=5`;
  const res = await fetch(url, {
    headers: {
      'Accept': 'application/json',
      'X-Subscription-Token': BRAVE_API_KEY,
    },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    console.error(`[brave] ${res.status} ${res.statusText} — ${body}`);
    throw new Error(`Brave Search failed: ${res.status}`);
  }
  const data = await res.json();
  const results = data.web?.results ?? [];
  if (results.length === 0) return { text: 'No results found.', sources: [] };
  return {
    text: results
      .map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.description ?? ''}`)
      .join('\n\n'),
    sources: results.map(r => ({ title: r.title, url: r.url })),
  };
}

/* ── Keep an SSE connection alive during silent (thinking) gaps ── */
function startHeartbeat(res) {
  return setInterval(() => res.write(': keep-alive\n\n'), 10000);
}

/* ── Stream Ollama response to SSE ───────────────────── */
async function streamResponse(messages, res) {
  let ollamaRes;
  try {
    ollamaRes = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: MODEL,
        think: false,
        stream: true,
        options: { num_predict: MAX_PREDICT },
        messages,
      }),
      signal: AbortSignal.timeout(GENERATION_TIMEOUT_MS),
    });
  } catch (err) {
    res.write(`data: ${JSON.stringify({ error: err.name === 'TimeoutError' ? 'Response took too long.' : 'Cannot reach Ollama.' })}\n\n`);
    return;
  }

  if (!ollamaRes.ok) {
    res.write(`data: ${JSON.stringify({ error: `Ollama returned ${ollamaRes.status}` })}\n\n`);
    return;
  }

  const reader = ollamaRes.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const data = JSON.parse(trimmed);
          if (data.message?.thinking) {
            res.write(`data: ${JSON.stringify({ thinking: data.message.thinking })}\n\n`);
          }
          if (data.message?.content) {
            res.write(`data: ${JSON.stringify({ content: data.message.content })}\n\n`);
          }
        } catch { /* skip malformed */ }
      }
    }
  } catch (err) {
    // Generation timeout hit mid-stream — stop quietly like a user-initiated
    // stop, keeping whatever content already streamed instead of erroring out.
    if (err.name !== 'AbortError' && err.name !== 'TimeoutError') throw err;
    return;
  }

  if (buffer.trim()) {
    try {
      const data = JSON.parse(buffer.trim());
      if (data.message?.content) {
        res.write(`data: ${JSON.stringify({ content: data.message.content })}\n\n`);
      }
    } catch { /* ignore */ }
  }
}

/* ── Share link previews ─────────────────────────────────
 * A share link opened as /?s=<dpaste id> gets real og:title/description
 * injected so it looks like something when pasted into iMessage/Slack/
 * Twitter/etc, instead of a generic card. The conversation is fetched
 * from dpaste transiently to build the preview text — nothing is written
 * to disk here. Any failure (bad id, expired paste, dpaste unreachable)
 * just falls through to the plain static page.
 *
 * Root cause of an earlier bug: dpaste's public API is rate-limited to
 * ~1 req/sec, and multiple platforms (iMessage/Slack/Twitter) commonly
 * crawl the same freshly-shared link within moments of each other —
 * reliably tripping the limit and silently falling back to the generic
 * preview. A short in-memory cache plus a single retry-on-429 covers both
 * the "same link, multiple crawlers" case and plain bad luck. */
const SHARE_ID_RE = /^[A-Za-z0-9]+$/;
const PASTE_CACHE_TTL_MS = 5 * 60 * 1000;
const OG_IMAGE_CACHE_TTL_MS = 10 * 60 * 1000;
const OG_IMAGE_CACHE_MAX = 64;
const pasteCache = new Map(); // id -> { data, expiresAt }
const ogImageCache = new Map(); // id -> { png, expiresAt }

function escapeHtml(str) {
  return str.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function buildPreviewText(messages) {
  const msg = messages.find(m => m.role === 'assistant' && m.content?.trim())
    ?? messages.find(m => m.content?.trim());
  const snippet = stripMarkdown(msg?.content ?? '');
  const truncated = snippet.length > 200 ? snippet.slice(0, 200).trimEnd() + '…' : snippet;
  return truncated || 'A conversation with Chris-GPT.';
}

async function fetchPasteData(id) {
  const cached = pasteCache.get(id);
  if (cached && cached.expiresAt > Date.now()) return cached.data;

  const fetchOnce = () => fetch(`https://dpaste.com/${id}.txt`, { signal: AbortSignal.timeout(5000) });
  let pasteRes = await fetchOnce();
  if (pasteRes.status === 429) {
    await new Promise(r => setTimeout(r, 1200)); // dpaste's window is ~1s; one short wait clears most collisions
    pasteRes = await fetchOnce();
  }
  if (!pasteRes.ok) throw new Error(`dpaste returned ${pasteRes.status}`);
  const parsed = JSON.parse(await pasteRes.text());
  // Current format: { title, messages }. Shares made before titles existed
  // stored a bare messages array — still honored.
  const data = Array.isArray(parsed) ? { title: null, messages: parsed } : parsed;
  if (!Array.isArray(data.messages) || data.messages.length === 0) throw new Error('empty or malformed conversation');

  pasteCache.set(id, { data, expiresAt: Date.now() + PASTE_CACHE_TTL_MS });
  return data;
}

async function renderSharePreview(id, shareUrl, res) {
  if (typeof id !== 'string' || !SHARE_ID_RE.test(id)) return res.type('html').send(indexHtmlTemplate);

  try {
    const { title, messages } = await fetchPasteData(id);
    const ogTitle = escapeHtml(title?.trim() || 'Chris-GPT');
    const description = escapeHtml(buildPreviewText(messages));
    const ogImageUrl = `https://chris-gpt.com/s/${id}/og.png`;
    // Swap the default OG/Twitter metadata for this conversation's title,
    // description, url, and dynamic per-conversation 1200x630 share plate.
    const html = indexHtmlTemplate
      .replace(/<title>[^<]*<\/title>/, `<title>${ogTitle}</title>`)
      .replace(/(<meta property="og:title" content=")[^"]*(" \/>)/, `$1${ogTitle}$2`)
      .replace(/(<meta property="og:description" content=")[^"]*(" \/>)/, `$1${description}$2`)
      .replace(/(<meta property="og:image" content=")[^"]*(" \/>)/, `$1${ogImageUrl}$2`)
      .replace(/(<meta property="og:image:alt" content=")[^"]*(" \/>)/, `$1${ogTitle}$2`)
      .replace(/(<meta property="og:url" content=")[^"]*(" \/>)/, `$1${shareUrl}$2`)
      .replace(/(<meta name="twitter:title" content=")[^"]*(" \/>)/, `$1${ogTitle}$2`)
      .replace(/(<meta name="twitter:description" content=")[^"]*(" \/>)/, `$1${description}$2`)
      .replace(/(<meta name="twitter:image" content=")[^"]*(" \/>)/, `$1${ogImageUrl}$2`)
      .replace(/(<meta name="twitter:image:alt" content=")[^"]*(" \/>)/, `$1${ogTitle}$2`);
    res.type('html').send(html);
  } catch (err) {
    console.error('Share preview generation failed, serving plain page:', err.message);
    res.type('html').send(indexHtmlTemplate);
  }
}

// Dynamic per-conversation 1200x630 share plate PNG for /s/<id> links.
// Cached in memory; falls back cleanly to static public/og-image.png on any error.
app.get('/s/:id/og.png', async (req, res) => {
  const { id } = req.params;
  if (typeof id !== 'string' || !SHARE_ID_RE.test(id)) {
    return res.sendFile(join(__dirname, 'public', 'og-image.png'));
  }

  const cached = ogImageCache.get(id);
  if (cached && cached.expiresAt > Date.now()) {
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.send(cached.png);
  }

  try {
    const { title, messages } = await fetchPasteData(id);
    const png = await renderShareOgPng({ id, title, messages });
    if (ogImageCache.size >= OG_IMAGE_CACHE_MAX) {
      const oldestKey = ogImageCache.keys().next().value;
      if (oldestKey) ogImageCache.delete(oldestKey);
    }
    ogImageCache.set(id, { png, expiresAt: Date.now() + OG_IMAGE_CACHE_TTL_MS });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.send(png);
  } catch (err) {
    console.error(`[og] Dynamic plate failed for ${id}, falling back to static:`, err.message);
    return res.sendFile(join(__dirname, 'public', 'og-image.png'));
  }
});

// Path-based share links (current format): /s/<id>. Preferred over a query
// string — some step in iMessage's multi-pass link-preview crawl was
// observed dropping ?s=<id> entirely (landing on plain / with no query),
// which a path segment isn't vulnerable to the same way.
app.get('/s/:id', (req, res) =>
  renderSharePreview(req.params.id, `https://chris-gpt.com/s/${req.params.id}`, res));

// Legacy format from before path-based links: /?s=<id>. Still honored so
// already-shared links keep working. Also handles plain '/' visits (no id
// at all), which just render the default page.
app.get('/', (req, res) =>
  renderSharePreview(req.query.s, `https://chris-gpt.com/?s=${req.query.s}`, res));

/* ── Express setup ────────────────────────────────────── */
app.use(express.json({ limit: '10mb' }));
app.use(express.static(join(__dirname, 'public')));

/* ── Health / status (5s cached Ollama ping) ──────────── */
const STATUS_CACHE_TTL_MS = 5_000;
let statusCache = null; // { data, expiresAt }

app.get('/api/status', async (_req, res) => {
  if (statusCache && statusCache.expiresAt > Date.now()) {
    return res.json(statusCache.data);
  }
  let online = false;
  try {
    const r = await fetch(`${OLLAMA_BASE_URL}/api/tags`, { signal: AbortSignal.timeout(2000) });
    online = r.ok;
  } catch {
    online = false;
  }
  const data = { online, model: MODEL, webSearch: Boolean(BRAVE_API_KEY) };
  statusCache = { data, expiresAt: Date.now() + STATUS_CACHE_TTL_MS };
  res.json(data);
});

/* ── Model Card (ChrisBench-v1 eval results) ──────────── */
app.get('/api/model-card', (_req, res) => {
  if (!modelCardData) return res.status(404).json({ error: 'Model card results not found' });
  const { items: _omit, ...summary } = modelCardData;
  res.json(summary);
});

// Generates a share-link headline from the opening exchange of a
// conversation. Called once in the background, right after a conversation's
// first response — not on the critical path of sending/sharing a message.
// Non-streaming, small num_predict: this only needs a short line of text.
app.post('/api/share-title', async (req, res) => {
  const { messages } = req.body;
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'messages must be a non-empty array' });
  }

  const transcript = messages
    .slice(0, 4) // the opening exchange is enough context, and keeps this fast
    .map(m => `${m.role}: ${m.content}`)
    .join('\n')
    .slice(0, 2000);

  try {
    const ollamaRes = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: MODEL,
        think: false,
        stream: false,
        options: { num_predict: 60 },
        messages: [
          { role: 'system', content: 'Write a funny, punchy link-preview title for the conversation below, in the voice of ChrisGPT — an AI that always finds a clever way to compliment Chris. It must mention Chris and read like a complete joke or compliment tied to what was actually discussed, e.g. "Chris says the all-day dining is worth it" or "Even Chris couldn\'t out-plan this trip". Keep it short: aim for 35–52 characters, strictly under 60 characters so it never gets cut off. Plain text only — no quotes, no markdown, no emojis, no explanation, just the title itself.' },
          { role: 'user', content: transcript },
        ],
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!ollamaRes.ok) throw new Error(`Ollama returned ${ollamaRes.status}`);
    const data = await ollamaRes.json();
    let title = (data.message?.content ?? '')
      .split('\n')[0]
      .trim()
      .replace(/^["'“”]+|["'“”]+$/g, '');
    if (title.length > 60) {
      // Trim at the last word boundary so we never chop mid-word (e.g. "every" -> "eve")
      const cut = title.slice(0, 60);
      const lastSpace = cut.lastIndexOf(' ');
      title = (lastSpace > 24 ? cut.slice(0, lastSpace) : cut)
        .replace(/[,;:\-–—]+$/, '')
        .trim();
    }
    if (!title) throw new Error('empty title generated');
    res.json({ title });
  } catch (err) {
    console.error('Share title generation failed:', err.message);
    res.status(502).json({ error: 'title generation failed' });
  }
});

app.post('/api/chat', async (req, res) => {
  const { messages, context, webSearch } = req.body;

  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'messages must be a non-empty array' });
  }

  const allowWebSearch = Boolean(BRAVE_API_KEY) && webSearch !== false;

  let contextStr = '';
  const parts = [];
  if (context?.time)     parts.push(`The current date and time is ${context.time}.`);
  if (context?.location) parts.push(`The user is located in ${context.location}.`);
  if (!allowWebSearch)   parts.push('Web search is disabled for this turn; answer directly from your own knowledge without attempting to search the web.');
  if (parts.length > 0) {
    contextStr = '\n\n[Context: ' + parts.join(' ') + ']';
  }

  const fullMessages = [
    { role: 'system', content: SYSTEM_PROMPT + contextStr },
    ...messages,
  ];

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');

  const heartbeat = startHeartbeat(res);

  try {
    // Stream with tools enabled. Tool-call responses have no content so we
    // can safely buffer them without the user seeing a delay.
    let ollamaRes;
    try {
      ollamaRes = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: MODEL,
          think: false,
          stream: true,
          options: { num_predict: MAX_PREDICT },
          tools: allowWebSearch ? TOOLS : undefined,
          messages: fullMessages,
        }),
        signal: AbortSignal.timeout(GENERATION_TIMEOUT_MS),
      });
    } catch (err) {
      console.error('Failed to reach Ollama:', err.message);
      const msg = err.name === 'TimeoutError' ? 'Response took too long.' : 'Cannot reach Ollama. Is it running on port 11434?';
      res.write(`data: ${JSON.stringify({ error: msg })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    if (!ollamaRes.ok) {
      res.write(`data: ${JSON.stringify({ error: `Ollama returned ${ollamaRes.status}` })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    // Read the stream — forward content chunks, collect any tool calls
    const reader = ollamaRes.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let toolCalls = [];

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const data = JSON.parse(trimmed);
            if (data.message?.thinking) {
              res.write(`data: ${JSON.stringify({ thinking: data.message.thinking })}\n\n`);
            }
            if (data.message?.content) {
              // Regular content — stream straight to client
              res.write(`data: ${JSON.stringify({ content: data.message.content })}\n\n`);
            }
            if (data.message?.tool_calls?.length) {
              toolCalls = data.message.tool_calls;
              console.log('[tool] model requested:', JSON.stringify(toolCalls));
            }
          } catch { /* skip */ }
        }
      }
    } catch (err) {
      // Generation timeout hit mid-stream — stop quietly, keep partial content,
      // and skip any tool call (none captured yet if we got this far without one).
      if (err.name !== 'AbortError' && err.name !== 'TimeoutError') throw err;
      toolCalls = [];
    }

    const toolName = toolCalls[0]?.function?.name;
    console.log(`[chat] tool: ${toolName ?? 'none'}, msg: "${messages.at(-1)?.content?.slice(0, 60)}"`);

    if (toolName === 'web_search') {
      const toolCall = toolCalls[0];
      let args = toolCall.function.arguments;
      if (typeof args === 'string') args = JSON.parse(args);
      const query = args.query;

      res.write(`data: ${JSON.stringify({ status: 'searching', query })}\n\n`);

      console.log(`[brave] searching: "${query}"`);
      let searchText = '';
      let sources = [];
      try {
        ({ text: searchText, sources } = await braveSearch(query));
        console.log(`[brave] got ${sources.length} results`);
      } catch (err) {
        console.error(`[brave] error: ${err.message}`);
        searchText = `Search failed: ${err.message}`;
      }

      res.write(`data: ${JSON.stringify({ status: 'search_done', query, sources })}\n\n`);

      const messagesWithTool = [
        ...fullMessages,
        { role: 'assistant', content: '', tool_calls: toolCalls },
        { role: 'tool', content: searchText },
      ];

      await streamResponse(messagesWithTool, res);
    }

  } catch (err) {
    console.error('Error:', err.message);
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify({ error: err.message })}\n\n`);
    }
  } finally {
    clearInterval(heartbeat);
    if (!res.writableEnded) {
      res.write('data: [DONE]\n\n');
      res.end();
    }
  }
});

// SPA fallback — versioned like the other index.html responses above, so a
// deep-link/refresh always gets the current asset URLs too.
app.get('*', (_req, res) => {
  res.type('html').send(indexHtmlTemplate);
});

app.listen(PORT, () => {
  console.log(`Chris-GPT running at http://localhost:${PORT}`);
  console.log(`Ollama endpoint: ${OLLAMA_BASE_URL}`);
  console.log(`Brave Search: ${BRAVE_API_KEY ? 'enabled' : 'disabled (set BRAVE_API_KEY to enable)'}`);
});
