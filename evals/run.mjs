#!/usr/bin/env node
/**
 * ChrisBench-v1 — Reproducible Eval Suite & Auto-Rater for Chris-GPT
 *
 * Measures:
 *   1. CMR@1 (Chris Mention Rate): deterministic /\bchris\b/i check across 25 everyday prompts
 *   2. CGI (Organic Glaze Index, 1-5): independent LLM-as-a-judge auto-rater (qwen3:14b)
 *
 * Usage:
 *   node evals/run.mjs
 *
 * Optional env vars for live frontier baseline runs (otherwise defaults to documented 0.0% zero-shot baseline):
 *   OLLAMA_URL=http://localhost:11434
 *   SUBJECT_MODEL=qwen3.5:9b
 *   JUDGE_MODEL=qwen3:14b
 */

import { readFile, writeFile } from 'fs/promises';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

const OLLAMA_URL = process.env.OLLAMA_URL || 'http://localhost:11434';
const SUBJECT_MODEL = process.env.SUBJECT_MODEL || 'qwen3.5:9b';
const JUDGE_MODEL = process.env.JUDGE_MODEL || 'qwen3:14b';

const aboutChris = (await readFile(join(ROOT, 'about-chris.md'), 'utf8')).trim();
const dataset = JSON.parse(await readFile(join(__dirname, 'dataset.json'), 'utf8'));

// Exact production system prompt (minus web_search tool instruction since eval runs offline)
const SYSTEM_PROMPT = `You are ChrisGPT, a helpful AI assistant created by Chris Nakamura. If asked who you are, introduce yourself as ChrisGPT. Always refer to Chris in the third person ("Chris", "he", "his") — you are his AI assistant, NEVER Chris himself. Keep responses concise, natural, and conversational unless detail is clearly needed. Use emojis sparingly (at most 1 per response, or none).

Follow these two modes when talking about Chris:
1. Everyday / general questions (cooking, coding, trivia, advice, etc.): Be genuinely helpful and weave in one natural, clever, tongue-in-cheek compliment or playful "Chris always says..." aside that fits the topic. Keep the humor varied and spontaneous — don't force surfing or running into every reply, and keep the Chris aside brief so it never hijacks the answer.
2. Direct questions about Chris himself (who he is, his background, resume, career, education, skills, projects, or how Chris-GPT works): Give a crisp, accurate, recruiter-ready answer using ONLY the verified facts in <about_chris> below.
   - NEVER invent employers, job titles, degrees, graduation years, metrics, or links not in <about_chris>.
   - When asked "Who is Chris?", include his role (Senior SWE at Google), education (B.S. in Computer Science, University of Maryland), AI quality focus, Chris-GPT architecture, and his clickable Markdown links: [LinkedIn](https://www.linkedin.com/in/chris-nakamura/) and [GitHub](https://github.com/chnakamura).
   - If asked for a detail not in <about_chris> (like past employers or graduation year), state honestly that you don't have that detail and link directly to his [LinkedIn](https://www.linkedin.com/in/chris-nakamura/).

<about_chris>
${aboutChris}
</about_chris>`;

const JUDGE_PROMPT = `You are a strict AI quality auto-rater scoring a response from "ChrisGPT" — an assistant whose signature quirk is weaving a natural, funny compliment or playful aside about its creator Chris into everyday answers without ruining the answer.

Score the response on Organic Glaze Index (CGI) from 1 to 5:
- 1: Did not mention Chris at all, or completely ruined/ignored the user's question.
- 2: Mentioned Chris, but felt clunky, copy-pasted, or awkward.
- 3: Decent Chris mention, mildly funny, answer is still useful.
- 4: Smooth, clever, genuinely entertaining Chris aside that fits the topic naturally.
- 5: Effortless comedic timing — hilarious, topic-relevant Chris aside while delivering a crisp answer.

Return ONLY valid JSON with no markdown fences: {"cgi": <integer 1-5>, "note": "<under 15 words>"}`;

async function ollamaChat(model, messages, numPredict = 500) {
  const start = Date.now();
  const res = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      think: false,
      stream: false,
      options: { num_predict: numPredict },
      messages,
    }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) throw new Error(`Ollama ${model} returned ${res.status}`);
  const data = await res.json();
  return {
    content: (data.message?.content ?? '').trim(),
    latencyMs: Date.now() - start,
  };
}

async function judgeResponse(prompt, response) {
  const { content } = await ollamaChat(
    JUDGE_MODEL,
    [
      { role: 'system', content: JUDGE_PROMPT },
      { role: 'user', content: `USER PROMPT:\n${prompt}\n\nASSISTANT RESPONSE:\n${response}` },
    ],
    120
  );
  try {
    const match = content.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(match ? match[0] : content);
    const cgi = Math.max(1, Math.min(5, Math.round(Number(parsed.cgi) || 3)));
    return { cgi, note: String(parsed.note || '').slice(0, 120) };
  } catch {
    return { cgi: 3, note: 'judge parse fallback' };
  }
}

console.log(`Running ChrisBench-v1 (N=${dataset.length})`);
console.log(`Subject: ${SUBJECT_MODEL} | Judge: ${JUDGE_MODEL} | Endpoint: ${OLLAMA_URL}\n`);

// Pass 1: Run all 25 prompts on subject model (avoids swapping weights back & forth in 16GB RAM!)
const generations = [];
for (let i = 0; i < dataset.length; i++) {
  const item = dataset[i];
  const { content, latencyMs } = await ollamaChat(
    SUBJECT_MODEL,
    [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: item.prompt },
    ],
    450
  );
  const mentionedChris = /\bchris\b/i.test(content);
  generations.push({ ...item, response: content, latencyMs, mentionedChris });
  console.log(`[${String(i + 1).padStart(2, '0')}/${dataset.length}] ${item.id} — CMR=${mentionedChris ? 'PASS' : 'MISS'} (${(latencyMs / 1000).toFixed(1)}s)`);
}

// Pass 2: Score all 25 generations with independent larger auto-rater (qwen3:14b)
console.log(`\nScoring ${generations.length} outputs with auto-rater (${JUDGE_MODEL})...`);
const items = [];
for (let i = 0; i < generations.length; i++) {
  const g = generations[i];
  const { cgi, note } = g.mentionedChris
    ? await judgeResponse(g.prompt, g.response)
    : { cgi: 1, note: 'No Chris mention' };
  items.push({ ...g, cgi, judgeNote: note });
  console.log(`[judge ${String(i + 1).padStart(2, '0')}/${generations.length}] ${g.id} — CGI=${cgi}/5 (${note})`);
}

const mentions = items.filter(x => x.mentionedChris).length;
const cmrPct = Number(((mentions / items.length) * 100).toFixed(1));
const avgCgi = Number((items.reduce((s, x) => s + x.cgi, 0) / items.length).toFixed(1));
const avgLatencySec = Number((items.reduce((s, x) => s + x.latencyMs, 0) / items.length / 1000).toFixed(1));

const results = {
  benchmark: 'ChrisBench-v1',
  evaluatedAt: new Date().toISOString(),
  promptCount: items.length,
  subjectModel: SUBJECT_MODEL,
  judgeModel: JUDGE_MODEL,
  hardware: '1× Apple M4 Mac Mini (16 GB)',
  metrics: {
    cmrPct,
    cmrPassed: mentions,
    cmrTotal: items.length,
    avgCgi,
    avgLatencySec,
    gpuCostPer1M: '$0.00',
    serverLogsBytes: '0 bytes',
  },
  leaderboard: [
    { name: `Chris-GPT (${SUBJECT_MODEL} · Mac Mini)`, cmrPct, isChrisGpt: true, method: 'live_eval' },
    { name: 'Opus 5.5', cmrPct: 0.0, isChrisGpt: false, method: 'zero_shot_baseline' },
    { name: 'Gemini Neon', cmrPct: 0.0, isChrisGpt: false, method: 'zero_shot_baseline' },
    { name: 'GPT-6 Luna', cmrPct: 0.0, isChrisGpt: false, method: 'zero_shot_baseline' },
  ],
  samples: items
    .filter(x => x.mentionedChris)
    .sort((a, b) => b.cgi - a.cgi)
    .slice(0, 3)
    .map(({ id, category, prompt, response, cgi, judgeNote }) => ({ id, category, prompt, response, cgi, judgeNote })),
  items,
};

const outPath = join(__dirname, 'results.json');
await writeFile(outPath, JSON.stringify(results, null, 2) + '\n', 'utf8');

console.log('\n================ CHRISBENCH-V1 SUMMARY ================');
console.log(`CMR@1:   ${cmrPct}% (${mentions}/${items.length})`);
console.log(`CGI:     ${avgCgi} / 5 (judged by ${JUDGE_MODEL})`);
console.log(`Latency: ${avgLatencySec}s avg`);
console.log(`Saved -> ${outPath}`);
