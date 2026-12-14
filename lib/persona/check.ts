// SamSpy — «Персонаж»: AI check of generated character frames against the front reference
// (server only). Used by POST /api/persona/check.
//
//   checkPersona(input)  one call to one provider: Image 1 = master front, then up to 4 frames
//                        with their ids and expected angles → per-frame status + issues (Russian)
//                        + summary + tokens + cost_usd.
//
// Providers, called directly with SamSpy's own keys (no fal / OpenRouter):
//   claude  ANTHROPIC_API_KEY, model PERSONA_CHECK_MODEL (default claude-sonnet-5-5); `model` in the
//           request overrides it (e.g. claude-haiku-5-5), likewise for gemini / openai
//   gemini  GEMINI_API_KEY (paid tier: Google does not train on it), model GEMINI_CHECK_MODEL
//           (default gemini-3.8-flash), images as inline_data, responseMimeType JSON, thinking left on
//   openai  OPENAI_API_KEY, model OPENAI_CHECK_MODEL (default gpt-5.4-mini); no key → skipped
//
// Privacy: images live only in memory for the request — never stored, never logged.
// Cost: list prices per 1M tokens below; thinking / reasoning is billed as output. Gemini 3.8 Flash
// is counted at its standard price ($1.5 / $7.5) — until 31 Dec 2026 Google bills half of it.
//
// Version history:
//   v0.1.0 (2026-12-14) — initial.
//   v0.2.0 (2026-12-14) — cheaper: optional `model` per request (e.g. claude-haiku-5-5,
//                         gemini-3.5-flash-lite) to compare cheap models; up to 8 frames per request;
//                         Claude: instructions + reference first, marked for prompt caching (repeated
//                         in every request of a run → billed at 10 %); cache tokens in the cost.
//                         Prompt: glare / haze that hides the eyes is «fail», not «warn».

export type Provider = 'claude' | 'gemini' | 'openai';
export type Status = 'ok' | 'warn' | 'fail';
export const ISSUE_TYPES = ['identity', 'angle', 'consistency', 'accessory', 'artifact', 'other'] as const;

export interface Issue {
  type: (typeof ISSUE_TYPES)[number];
  severity: 'warn' | 'fail';
  message: string;
}
export interface FrameResult {
  id: string;
  status: Status | 'error';
  issues: Issue[];
}
export interface FrameIn {
  id: string;
  image: string; // data URL
  expected: string;
}
export interface CheckInput {
  provider: Provider;
  model?: string; // override of MODELS[provider], same provider only
  reference: string; // data URL
  variant: string;
  accessory?: string;
  images: FrameIn[];
}
export interface CheckOutput {
  provider: Provider;
  model: string;
  results: FrameResult[];
  summary: string;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number | null;
}

export const MODELS: Record<Provider, string> = {
  claude: process.env.PERSONA_CHECK_MODEL || 'claude-sonnet-5-5',
  gemini: process.env.GEMINI_CHECK_MODEL || 'gemini-3.8-flash',
  openai: process.env.OPENAI_CHECK_MODEL || 'gpt-5.4-mini',
};

export const KEYS: Record<Provider, string | undefined> = {
  claude: process.env.ANTHROPIC_API_KEY,
  gemini: process.env.GEMINI_API_KEY,
  openai: process.env.OPENAI_API_KEY,
};

export const MAX_FRAMES = 8;

/** a model name the caller may pick for this provider */
export const MODEL_RE: Record<Provider, RegExp> = {
  claude: /^claude-[a-z0-9.-]{3,40}$/,
  gemini: /^gemini-[a-z0-9.-]{3,40}$/,
  openai: /^(gpt|o\d)[a-z0-9.-]{1,40}$/,
};
const DATA_URL_RE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;

// USD per 1M tokens: [input, output]; Claude cache: write ×1.25, read ×0.1 of input
const PRICES: [RegExp, number, number][] = [
  [/haiku-5/, 0.1, 0.5],
  [/sonnet-5/, 2, 10],
  [/opus-5/, 4, 20],
  [/gemini-3\.[1-8]-flash-lite/, 0.3, 1.5],
  [/gemini-3\.[5-8]-flash/, 1.5, 7.5],
  [/gpt-6\.2-astra/, 8, 40],
  [/gpt-6\.[12]-sol/, 2, 10],
];
function costOf(model: string, r: Raw): number | null {
  const p = PRICES.find(([re]) => re.test(model.toLowerCase()));
  if (!p) return null;
  const usd = r.inp * p[1] + r.cacheWrite * p[1] * 1.25 + r.cacheRead * p[1] * 0.1 + r.out * p[2];
  return Math.round((usd / 1e6) * 1e6) / 1e6;
}

export class CheckError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

const PROMPT = (accessory: string | undefined) => `Image 1 is the MASTER reference of an AI character (front view). The next images are other angles of the SAME character; each has an id and an expected angle (directions are relative to the IMAGE, not to the person).
For EACH image check:
1. identity — same person as Image 1 (face shape, eyes, brows, nose, lips, age). Not plastic/waxy skin.
2. angle — matches the expected angle, including left/right direction; profile ≈90°, three-quarter ≈45°; low-angle shots really show the underside of the chin.
3. consistency — same hair (color, length, part), same clothing and jewelry as Image 1; nothing added or missing.
4. accessory — ${accessory ? `the accessory «${accessory}» must be identical to Image 1: shape, thickness, color, details; correct perspective; temples over the ears; lenses clear, no milky glare hiding the eyes.` : '(no accessory in this variant — skip; but report glasses or other accessories that appear although Image 1 has none).'}
5. artifact — extra/deformed hands or fingers, doubled hair strands, text, watermarks, stains on the plain light grey background, halos after upscaling.
Severity: "fail" if an ordinary viewer would notice it or it breaks the reference (wrong direction, other person, eyes hidden); small things visible only zoomed in are "warn". Glare, milky haze or reflections on the lenses that hide part of an eye or change its look (iris color, pupil) are always "fail". Do not invent problems. Also report a sleepy / half-closed or unfocused look as "warn" (identity) when Image 1 has open, alert eyes.
Write every message in Russian, at most 20 words, saying where exactly in the image.
Answer with ONLY this JSON, one entry per checked image (not for Image 1), in the same order:
{"results":[{"id":"<id>","status":"ok|warn|fail","issues":[{"type":"identity|angle|consistency|accessory|artifact|other","severity":"warn|fail","message":"..."}]}],"summary":"1–2 sentences in Russian about the whole set"}`;

type Part = ({ kind: 'text'; text: string } | { kind: 'image'; mime: string; data: string; url: string }) & { cache?: boolean };

function img(url: string, what: string): Part {
  const m = DATA_URL_RE.exec(url);
  if (!m) throw new CheckError(`${what}: нужна картинка data:image/jpeg|png|webp;base64,…`, 400);
  return { kind: 'image', mime: m[1], data: m[2], url };
}

// Instructions and the reference come first and stay the same in every request of a run, so Claude
// can serve them from its prompt cache; the frames follow.
function buildParts(input: CheckInput): Part[] {
  const parts: Part[] = [
    { kind: 'text', text: PROMPT(input.accessory?.trim() || undefined) },
    { kind: 'text', text: `Image 1 — MASTER reference, front view. Variant: ${input.variant || 'default'}${input.accessory ? `; accessory: ${input.accessory}` : ''}.` },
    { ...img(input.reference, 'reference'), cache: true },
  ];
  input.images.forEach((f, i) => {
    parts.push({ kind: 'text', text: `Image ${i + 2} — id "${f.id}", expected angle: ${f.expected || 'not specified'}.` });
    parts.push(img(f.image, `кадр ${f.id}`));
  });
  parts.push({ kind: 'text', text: `Now check images 2–${input.images.length + 1} and answer with the JSON only.` });
  return parts;
}

interface Raw {
  text: string;
  inp: number; // uncached input
  cacheWrite: number;
  cacheRead: number;
  out: number;
}

async function askClaude(parts: Part[], model: string, key: string): Promise<Raw> {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      max_tokens: 4000,
      messages: [
        {
          role: 'user',
          content: parts.map((p) => ({
            ...(p.kind === 'text' ? { type: 'text', text: p.text } : { type: 'image', source: { type: 'base64', media_type: p.mime, data: p.data } }),
            ...(p.cache ? { cache_control: { type: 'ephemeral' } } : {}),
          })),
        },
      ],
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(240_000),
  });
  if (!res.ok) throw new CheckError(`Claude HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`, res.status === 429 ? 429 : 502);
  const j = (await res.json()) as {
    content?: { type: string; text?: string }[];
    usage?: { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number };
  };
  return {
    text: (j.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n'),
    inp: j.usage?.input_tokens ?? 0,
    cacheWrite: j.usage?.cache_creation_input_tokens ?? 0,
    cacheRead: j.usage?.cache_read_input_tokens ?? 0,
    out: j.usage?.output_tokens ?? 0,
  };
}

async function askGemini(parts: Part[], model: string, key: string): Promise<Raw> {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: parts.map((p) => (p.kind === 'text' ? { text: p.text } : { inline_data: { mime_type: p.mime, data: p.data } })),
        },
      ],
      generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 16000 },
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(240_000),
  });
  const txt = await res.text();
  if (!res.ok) throw new CheckError(`Gemini HTTP ${res.status}: ${txt.slice(0, 200)}`, res.status === 429 ? 429 : 502);
  const j = JSON.parse(txt) as {
    candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[];
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  };
  const u = j.usageMetadata ?? {};
  return {
    text: (j.candidates?.[0]?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join(''),
    inp: u.promptTokenCount ?? 0,
    cacheWrite: 0,
    cacheRead: 0,
    out: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
  };
}

async function askOpenAI(parts: Part[], model: string, key: string): Promise<Raw> {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      max_completion_tokens: 8000,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'user',
          content: parts.map((p) => (p.kind === 'text' ? { type: 'text', text: p.text } : { type: 'image_url', image_url: { url: p.url, detail: 'high' } })),
        },
      ],
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(240_000),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const j: any = await res.json().catch(() => null);
  if (!res.ok) throw new CheckError(`OpenAI HTTP ${res.status}: ${String(j?.error?.message ?? res.statusText).slice(0, 200)}`, res.status === 429 ? 429 : 502);
  return {
    text: String(j?.choices?.[0]?.message?.content ?? ''),
    inp: j?.usage?.prompt_tokens ?? 0,
    cacheWrite: 0,
    cacheRead: 0,
    out: j?.usage?.completion_tokens ?? 0,
  };
}

function cleanIssues(list: unknown): Issue[] {
  if (!Array.isArray(list)) return [];
  return list
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .filter((i: any) => i && typeof i.message === 'string' && i.message.trim())
    .slice(0, 8)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .map((i: any) => ({
      type: (ISSUE_TYPES as readonly string[]).includes(String(i.type)) ? i.type : 'other',
      severity: i.severity === 'fail' ? 'fail' : 'warn',
      message: String(i.message).trim(),
    }));
}

/** The model's JSON → one result per sent frame (missing ones: status 'error'). */
function parse(raw: string, ids: string[]): { results: FrameResult[]; summary: string } | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let j: any;
  try {
    j = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  const list: unknown[] = Array.isArray(j?.results) ? j.results : [];
  const results = ids.map((id, i): FrameResult => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r: any = list.find((x: any) => String(x?.id) === id) ?? (list.length === ids.length ? list[i] : null);
    if (!r) return { id, status: 'error', issues: [{ type: 'other', severity: 'warn', message: 'модель не дала ответа по этому кадру' }] };
    const issues = cleanIssues(r.issues);
    const status: Status = issues.some((x) => x.severity === 'fail') ? 'fail' : issues.length ? 'warn' : 'ok';
    return { id, status, issues };
  });
  return { results, summary: typeof j?.summary === 'string' ? j.summary.trim() : '' };
}

export async function checkPersona(input: CheckInput): Promise<CheckOutput> {
  const key = KEYS[input.provider];
  const want = input.model?.trim().toLowerCase();
  if (want && !MODEL_RE[input.provider].test(want)) throw new CheckError(`модель «${input.model}» не подходит к ${input.provider}`, 400);
  const model = want || MODELS[input.provider];
  if (!key) throw new CheckError(`ключ для ${input.provider} не задан`, 400);
  if (!input.images?.length) throw new CheckError('нет кадров', 400);
  if (input.images.length > MAX_FRAMES) throw new CheckError(`за один запрос — до ${MAX_FRAMES} кадров`, 400);
  const parts = buildParts(input);
  const ask = input.provider === 'claude' ? askClaude : input.provider === 'gemini' ? askGemini : askOpenAI;
  const raw = await ask(parts, model, key);
  const parsed = parse(raw.text, input.images.map((f) => f.id));
  if (!parsed) throw new CheckError(`не удалось разобрать ответ (${model}): ${raw.text.slice(0, 120) || 'пустой ответ'}`);
  return {
    provider: input.provider,
    model,
    ...parsed,
    input_tokens: raw.inp + raw.cacheWrite + raw.cacheRead,
    output_tokens: raw.out,
    cost_usd: costOf(model, raw),
  };
}
