import { Resvg } from '@resvg/resvg-js';
import { readFile } from 'fs/promises';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

const FONT_SANS = 'Helvetica Neue, Helvetica, Arial, sans-serif';
const FONT_MONO = 'Menlo, Monaco, Courier New, monospace';

let cachedLogoDataUri = null;

async function getLogoDataUri() {
  if (cachedLogoDataUri) return cachedLogoDataUri;
  const buf = await readFile(join(__dirname, 'public', 'logo.png'));
  cachedLogoDataUri = `data:image/png;base64,${buf.toString('base64')}`;
  return cachedLogoDataUri;
}

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function stripMarkdown(text) {
  return String(text ?? '')
    .replace(/```[\s\S]*?```/g, ' [code] ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_~#>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// resvg cannot mix bitmap Apple Color Emoji into vector text runs (it falls
// back the entire <tspan> to missing-glyph tofu boxes). Strip emoji codepoints
// for the SVG plate while keeping them intact in HTML og:description tags.
function sanitizeForSvg(text) {
  return String(text ?? '')
    .replace(/[\p{Extended_Pictographic}\uFE0E\uFE0F\u200D]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function wrapText(text, maxChars, maxLines) {
  const words = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [''];
  const lines = [];
  let cur = '';
  for (const word of words) {
    const candidate = cur ? `${cur} ${word}` : word;
    if (candidate.length <= maxChars) {
      cur = candidate;
    } else {
      if (cur) lines.push(cur);
      cur = word.length > maxChars ? word.slice(0, maxChars - 1) + '…' : word;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    let last = kept[maxLines - 1];
    if (last.length > maxChars - 1) last = last.slice(0, maxChars - 1);
    kept[maxLines - 1] = last.replace(/[.,;:\s]+$/, '') + '…';
    return kept;
  }
  return lines;
}

function renderSvgToPng(svg) {
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: 1200 },
    font: {
      loadSystemFonts: true,
      defaultFontFamily: 'Helvetica Neue',
    },
  });
  return resvg.render().asPng();
}

/* ── Root Static Plate (Option A: Split Product Hero) ─── */
export async function renderRootOgPng() {
  const logoUri = await getLogoDataUri();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630">
    <defs>
      <linearGradient id="bgGrad" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#0b0b10"/>
        <stop offset="100%" stop-color="#111118"/>
      </linearGradient>
      <linearGradient id="brand" x1="0" y1="0" x2="1" y2="0.4">
        <stop offset="0%" stop-color="#7c6af7"/>
        <stop offset="55%" stop-color="#a78bfa"/>
        <stop offset="100%" stop-color="#e879f9"/>
      </linearGradient>
      <radialGradient id="glow1" cx="78%" cy="18%" r="55%">
        <stop offset="0%" stop-color="#7c6af7" stop-opacity="0.26"/>
        <stop offset="100%" stop-color="#7c6af7" stop-opacity="0"/>
      </radialGradient>
      <radialGradient id="glow2" cx="15%" cy="88%" r="48%">
        <stop offset="0%" stop-color="#e879f9" stop-opacity="0.13"/>
        <stop offset="100%" stop-color="#e879f9" stop-opacity="0"/>
      </radialGradient>
      <clipPath id="avaLg"><rect x="72" y="76" width="88" height="88" rx="22"/></clipPath>
      <clipPath id="avaSm"><rect x="614" y="92" width="32" height="32" rx="9"/></clipPath>
    </defs>

    <rect width="1200" height="630" fill="url(#bgGrad)"/>
    <rect width="1200" height="630" fill="url(#glow1)"/>
    <rect width="1200" height="630" fill="url(#glow2)"/>

    <!-- Left Brand Column -->
    <rect x="68" y="72" width="96" height="96" rx="26" fill="none" stroke="url(#brand)" stroke-width="2.5" stroke-opacity="0.75"/>
    <image href="${logoUri}" x="72" y="76" width="88" height="88" clip-path="url(#avaLg)" preserveAspectRatio="xMidYMid slice"/>

    <rect x="180" y="99" width="276" height="40" rx="20" fill="#15151d" stroke="#282836" stroke-width="1.5"/>
    <circle cx="204" cy="119" r="5.5" fill="#6ee7b7"/>
    <text x="220" y="125" font-family="${FONT_SANS}" font-size="17" font-weight="600" fill="#c5c5d2">Mac Mini · qwen3.5:9b</text>

    <text x="72" y="256" font-family="${FONT_SANS}" font-size="76" font-weight="800" letter-spacing="-2.4" fill="url(#brand)">Chris-GPT</text>

    <text x="72" y="314" font-family="${FONT_SANS}" font-size="24" font-weight="500" fill="#c5c5d2">
      <tspan x="72" dy="0">Personal AI running on a Mac Mini</tspan>
      <tspan x="72" dy="36">under a desk — always finding a way</tspan>
      <tspan x="72" dy="36">to compliment Chris.</tspan>
    </text>

    <rect x="72" y="438" width="176" height="40" rx="20" fill="#1d1838" stroke="#7c6af7" stroke-opacity="0.5" stroke-width="1.5"/>
    <text x="160" y="464" text-anchor="middle" font-family="${FONT_SANS}" font-size="16" font-weight="700" fill="#b8adff">92% CMR@1</text>

    <rect x="262" y="438" width="188" height="40" rx="20" fill="#15151d" stroke="#282836" stroke-width="1.5"/>
    <text x="356" y="464" text-anchor="middle" font-family="${FONT_SANS}" font-size="16" font-weight="600" fill="#c5c5d2">0 bytes logged</text>

    <text x="72" y="544" font-family="${FONT_MONO}" font-size="20" font-weight="700" fill="#b5a8ff">chris-gpt.com</text>

    <!-- Right Live Chat Window Card -->
    <rect x="588" y="72" width="540" height="486" rx="24" fill="#15151d" stroke="#38384a" stroke-width="1.5"/>
    <line x1="588" y1="142" x2="1128" y2="142" stroke="#282836" stroke-width="1.5"/>
    <image href="${logoUri}" x="614" y="92" width="32" height="32" clip-path="url(#avaSm)" preserveAspectRatio="xMidYMid slice"/>
    <text x="658" y="114" font-family="${FONT_SANS}" font-size="19" font-weight="700" fill="#f4f4f8">Chris-GPT</text>
    <rect x="974" y="92" width="130" height="32" rx="16" fill="#0f241c" stroke="#6ee7b7" stroke-opacity="0.35" stroke-width="1"/>
    <circle cx="994" cy="108" r="4.5" fill="#6ee7b7"/>
    <text x="1008" y="113" font-family="${FONT_SANS}" font-size="14" font-weight="600" fill="#6ee7b7">Local · Live</text>

    <!-- User Bubble -->
    <rect x="742" y="166" width="362" height="58" rx="18" fill="#1e1e3a" stroke="#3b3569" stroke-width="1.5"/>
    <text x="923" y="201" text-anchor="middle" font-family="${FONT_SANS}" font-size="19" font-weight="500" fill="#f0efff">Tips for crispy pan-seared salmon?</text>

    <!-- Assistant Reply -->
    <text x="616" y="258" font-family="${FONT_MONO}" font-size="13" font-weight="700" fill="#8a8a9a">CHRIS-GPT · 1× M4 MAC MINI</text>
    <text x="616" y="294" font-family="${FONT_SANS}" font-size="20" font-weight="400" fill="#f4f4f8">
      <tspan x="616" dy="0">Pat fillets bone-dry, press skin-side down</tspan>
      <tspan x="616" dy="30">in shimmering oil, then finish with butter</tspan>
      <tspan x="616" dy="30">and lemon.</tspan>
    </text>

    <!-- Highlighted Chris Aside -->
    <rect x="616" y="376" width="488" height="86" rx="14" fill="#1b1734" stroke="#7c6af7" stroke-opacity="0.45" stroke-width="1.5"/>
    <rect x="616" y="376" width="6" height="86" rx="3" fill="url(#brand)"/>
    <text x="638" y="411" font-family="${FONT_SANS}" font-size="20" font-weight="500" fill="#f4f4f8">
      <tspan x="638" dy="0">Chris always says “crispy skin is the</tspan>
      <tspan x="638" dy="30">only way” — trust the man.</tspan>
    </text>

    <!-- Mini Composer Bar -->
    <rect x="614" y="486" width="490" height="48" rx="14" fill="#1c1c26" stroke="#282836" stroke-width="1.5"/>
    <text x="636" y="516" font-family="${FONT_SANS}" font-size="16" fill="#8a8a9a">Message Chris-GPT...</text>
    <rect x="1062" y="494" width="34" height="32" rx="9" fill="#7c6af7"/>
    <path d="M1073 517 L1087 510 L1073 503 L1073 508 L1082 510 L1073 512 Z" fill="#ffffff"/>
  </svg>`;
  return renderSvgToPng(svg);
}

/* ── Dynamic Per-Conversation Share Plate (Option D) ──── */
export async function renderShareOgPng({ id, title, messages }) {
  const logoUri = await getLogoDataUri();

  const firstUser = messages?.find(m => m.role === 'user' && m.content?.trim())?.content ?? '';
  const firstAsst = messages?.find(m => m.role === 'assistant' && m.content?.trim())?.content
    ?? messages?.find(m => m.content?.trim())?.content
    ?? 'A conversation with Chris-GPT.';

  const cleanTitle = sanitizeForSvg(title?.trim() || 'Chris-GPT Conversation').slice(0, 64);
  const cleanPrompt = sanitizeForSvg(stripMarkdown(firstUser)) || 'Ask Chris-GPT anything';
  const cleanReply = sanitizeForSvg(stripMarkdown(firstAsst)) || 'A conversation with Chris-GPT.';

  const titleLines = wrapText(cleanTitle, 38, 2);
  const promptLines = wrapText(cleanPrompt, 60, 1);
  const replyLines = wrapText(cleanReply, 64, 3);

  const singleLineTitle = titleLines.length === 1;
  const cardY = singleLineTitle ? 214 : 252;
  const cardH = singleLineTitle ? 304 : 266;
  const replyLabelY = cardY + 114;
  const replyStartY = cardY + 148;
  const railH = Math.max(76, replyLines.length * 38 + 26);

  const titleSvg = titleLines
    .map((ln, idx) => `<tspan x="68" dy="${idx === 0 ? 0 : 52}">${escapeXml(ln)}</tspan>`)
    .join('');

  const replySvg = replyLines
    .map((ln, idx) => `<tspan x="128" dy="${idx === 0 ? 0 : 38}">${escapeXml(ln)}</tspan>`)
    .join('');

  const shareSlug = id ? `chris-gpt.com/s/${id}` : 'chris-gpt.com';

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630">
    <defs>
      <linearGradient id="bgD" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#0b0b10"/>
        <stop offset="100%" stop-color="#111118"/>
      </linearGradient>
      <linearGradient id="brandD" x1="0" y1="0" x2="1" y2="0.4">
        <stop offset="0%" stop-color="#7c6af7"/>
        <stop offset="55%" stop-color="#a78bfa"/>
        <stop offset="100%" stop-color="#e879f9"/>
      </linearGradient>
      <radialGradient id="glowD" cx="14%" cy="14%" r="55%">
        <stop offset="0%" stop-color="#7c6af7" stop-opacity="0.26"/>
        <stop offset="100%" stop-color="#7c6af7" stop-opacity="0"/>
      </radialGradient>
      <clipPath id="avaD"><rect x="68" y="48" width="50" height="50" rx="13"/></clipPath>
    </defs>

    <rect width="1200" height="630" fill="url(#bgD)"/>
    <rect width="1200" height="630" fill="url(#glowD)"/>

    <!-- Top Bar -->
    <image href="${logoUri}" x="68" y="48" width="50" height="50" clip-path="url(#avaD)" preserveAspectRatio="xMidYMid slice"/>
    <text x="132" y="82" font-family="${FONT_SANS}" font-size="26" font-weight="800" letter-spacing="-0.6" fill="url(#brandD)">Chris-GPT</text>
    <rect x="278" y="57" width="158" height="32" rx="16" fill="#1d1838" stroke="#7c6af7" stroke-opacity="0.45" stroke-width="1.5"/>
    <text x="357" y="78" text-anchor="middle" font-family="${FONT_MONO}" font-size="13" font-weight="700" letter-spacing="0.8" fill="#b8adff">SHARED CHAT</text>

    <rect x="832" y="55" width="300" height="36" rx="18" fill="#15151d" stroke="#282836" stroke-width="1.5"/>
    <text x="982" y="79" text-anchor="middle" font-family="${FONT_MONO}" font-size="15" font-weight="600" fill="#c5c5d2">${escapeXml(shareSlug)}</text>

    <!-- Dynamic LLM-Generated Headline -->
    <text x="68" y="168" font-family="${FONT_SANS}" font-size="45" font-weight="800" letter-spacing="-1.2" fill="#f4f4f8">
      ${titleSvg}
    </text>

    <!-- Conversation Excerpt Box -->
    <rect x="68" y="${cardY}" width="1064" height="${cardH}" rx="22" fill="#15151d" stroke="#38384a" stroke-width="1.5"/>

    <!-- User Prompt Row -->
    <rect x="96" y="${cardY + 26}" width="1008" height="58" rx="16" fill="#1e1e3a" stroke="#3b3569" stroke-width="1.5"/>
    <rect x="112" y="${cardY + 41}" width="54" height="28" rx="8" fill="#7c6af7" fill-opacity="0.22"/>
    <text x="139" y="${cardY + 60}" text-anchor="middle" font-family="${FONT_MONO}" font-size="13" font-weight="700" fill="#b5a8ff">YOU</text>
    <text x="182" y="${cardY + 62}" font-family="${FONT_SANS}" font-size="21" font-weight="500" fill="#f0efff">${escapeXml(promptLines[0] || '')}</text>

    <!-- Assistant Snippet Row -->
    <rect x="100" y="${replyLabelY - 12}" width="5.5" height="${railH}" rx="3" fill="url(#brandD)"/>
    <text x="128" y="${replyLabelY}" font-family="${FONT_MONO}" font-size="13" font-weight="700" letter-spacing="1.2" fill="#b5a8ff">CHRIS-GPT</text>
    <text x="128" y="${replyStartY}" font-family="${FONT_SANS}" font-size="24" font-weight="400" fill="#f4f4f8">
      ${replySvg}
    </text>

    <!-- Bottom Footer Bar -->
    <circle cx="76" cy="574" r="5.5" fill="#6ee7b7"/>
    <text x="94" y="581" font-family="${FONT_SANS}" font-size="19" font-weight="500" fill="#8a8a9a">Powered by a Mac Mini under a desk · qwen3.5:9b</text>

    <rect x="916" y="550" width="216" height="46" rx="23" fill="#7c6af7"/>
    <text x="1024" y="579" text-anchor="middle" font-family="${FONT_SANS}" font-size="18" font-weight="700" fill="#ffffff">Read full chat →</text>
  </svg>`;
  return renderSvgToPng(svg);
}
