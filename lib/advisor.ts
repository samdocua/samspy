// SamSpy — «Совет моделей» (prompt advisor): ask Claude / Gemini / GPT a question with images and get
// a text (or JSON) answer back. Server only; used by POST /api/advisor.
//
//   askAdvisor(input)  one provider → { provider, model, answer, cost_usd, usage }
//
// Models (strong by default, not mini / flash; the request's `model` or env overrides):
//   claude  ANTHROPIC_API_KEY, ADVISOR_CLAUDE_MODEL (default claude-opus-5-5), thinking on (adaptive,
//           else a fixed budget, else none — whichever the model accepts)
//   gemini  GEMINI_API_KEY (paid tier only), ADVISOR_GEMINI_MODEL (default gemini-4-carbon), thinking on
//   openai  OPENAI_API_KEY, ADVISOR_OPENAI_MODEL (default gpt-6.2-astra), reasoning on
// `max_tokens` (≤ 4000) caps the answer itself; thinking / reasoning gets its own room on top
// (Claude: budget 8000; Gemini / GPT: +12000 to the output limit), billed as output.
// Images: up to 6 data URLs, each introduced by its label so the model can refer to it.
// `json: true` → Gemini responseMimeType JSON, OpenAI response_format json_object, Claude asked for
// JSON only and the JSON part cut out of the answer.
// Privacy: images, questions, context and answers are never stored or logged — only the fact of the
// call, provider, model, tokens and cost (table advisor_calls, migration 036).
//
// Version history:
//   v0.1.0 (2026-12-16) — initial.
//   v0.1.1 (2026-12-16) — Gemini default gemini-4-carbon (gemini-4-argon: HTTP 404, closed to new
//                         users); Claude thinking tried as «adaptive» first, then a fixed budget, then
//                         off — so a model that rejects one form still thinks with the other.

export type AdvisorProvider = 'claude' | 'gemini' | 'openai';
export const ADVISOR_PROVIDERS: AdvisorProvider[] = ['claude', 'gemini', 'openai'];

export const ADVISOR_MODELS: Record<AdvisorProvider, string> = {
  claude: process.env.ADVISOR_CLAUDE_MODEL || 'claude-opus-5-5',
  gemini: process.env.ADVISOR_GEMINI_MODEL || 'gemini-4-carbon',
  openai: process.env.ADVISOR_OPENAI_MODEL || 'gpt-6.2-astra',
};

export const ADVISOR_KEYS: Record<AdvisorProvider, string | undefined> = {
  claude: process.env.ANTHROPIC_API_KEY,
  gemini: process.env.GEMINI_API_KEY,
  openai: process.env.OPENAI_API_KEY,
};

export const MAX_IMAGES = 6;
export const MAX_ANSWER_TOKENS = 4000;
const CLAUDE_THINKING = 8000;
const EXTRA_REASONING = 12000;
const TIMEOUT_MS = 280_000;

const MODEL_RE: Record<AdvisorProvider, RegExp> = {
  claude: /^claude-[a-z0-9.-]{3,40}$/,
  gemini: /^gemini-[a-z0-9.-]{3,40}$/,
  openai: /^(gpt|o\d)[a-z0-9.-]{1,40}$/,
};
const DATA_URL_RE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;

export interface AdvisorImage {
  label: string;
  image: string; // data URL
}
export interface AdvisorInput {
  provider: AdvisorProvider;
  model?: string;
  system?: string;
  question: string;
  context?: string;
  images?: AdvisorImage[];
  max_tokens?: number;
  json?: boolean;
}
export interface AdvisorUsage {
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number; // thinking / reasoning included
  reasoning_tokens?: number;
}
export interface AdvisorOutput {
  provider: AdvisorProvider;
  model: string;
  answer: string;
  cost_usd: number | null;
  usage: AdvisorUsage;
  truncated?: boolean;
  price_note?: string;
}

export class AdvisorError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

// USD per 1M tokens: [input, cached input, output]
const PRICES: [RegExp, number, number, number][] = [
  [/haiku-5/, 0.1, 0.01, 0.5],
  [/sonnet-5/, 2, 0.2, 10],
  [/opus-5/, 4, 0.4, 20],
  [/gemini-3\.[1-8]-flash-lite/, 0.3, 0.03, 1.5],
  [/gemini-3\.[5-8]-flash/, 1.5, 0.15, 7.5],
  [/gemini-3\.1-pro/, 2, 0.2, 12],
  [/gemini-4-(argon|carbon)/, 4, 0.2, 20], // standard price since 1 Dec 2026 (intro was $2 / $10)
  [/gpt-5\.4-nano/, 0.2, 0.02, 1.25],
  [/gpt-5\.4-mini/, 0.75, 0.075, 4.5],
  [/gpt-5\.4(-\d{4}-\d{2}-\d{2})?$/, 2.5, 0.25, 15],
  [/gpt-5\.5(-\d{4}-\d{2}-\d{2})?$/, 5, 0.5, 30],
  [/gpt-6\.2-astra/, 8, 0.8, 40],
  [/gpt-6\.[12]-sol/, 2, 0.2, 10],
];
function costOf(model: string, u: AdvisorUsage): number | null {
  const p = PRICES.find(([re]) => re.test(model.toLowerCase()));
  if (!p) return null;
  const fresh = Math.max(0, u.input_tokens - u.cached_input_tokens);
  return Math.round(((fresh * p[1] + u.cached_input_tokens * p[2] + u.output_tokens * p[3]) / 1e6) * 1e6) / 1e6;
}

type Part = { kind: 'text'; text: string } | { kind: 'image'; mime: string; data: string; url: string };

function buildParts(input: AdvisorInput): Part[] {
  const parts: Part[] = [{ kind: 'text', text: `QUESTION / TASK:\n${input.question.trim()}` }];
  if (input.context?.trim()) parts.push({ kind: 'text', text: `CONTEXT:\n${input.context.trim()}` });
  (input.images ?? []).forEach((im, i) => {
    const m = DATA_URL_RE.exec(im.image ?? '');
    if (!m) throw new AdvisorError(`картинка ${i + 1}: нужна data:image/jpeg|png|webp;base64,…`, 400);
    const label = (im.label ?? '').trim() || `image_${i + 1}`;
    parts.push({ kind: 'text', text: `Image ${i + 1} — label "${label}":` });
    parts.push({ kind: 'image', mime: m[1], data: m[2], url: im.image });
  });
  if (input.json) parts.push({ kind: 'text', text: 'Answer with ONLY valid JSON — no prose, no code fences.' });
  return parts;
}

function jsonPart(text: string): string {
  const t = text.replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
  const a = t.search(/[[{]/);
  const b = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']'));
  return a >= 0 && b > a ? t.slice(a, b + 1) : t;
}

interface Raw {
  text: string;
  usage: AdvisorUsage;
  truncated: boolean;
}

async function askClaude(input: AdvisorInput, parts: Part[], model: string, key: string, maxTokens: number): Promise<Raw> {
  type Thinking = 'adaptive' | 'budget' | 'off';
  const thinkingParam = (t: Thinking) =>
    t === 'adaptive' ? { thinking: { type: 'adaptive' } } : t === 'budget' ? { thinking: { type: 'enabled', budget_tokens: CLAUDE_THINKING } } : {};
  const send = async (thinking: Thinking) =>
    fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens + (thinking === 'off' ? 0 : CLAUDE_THINKING),
        ...thinkingParam(thinking),
        ...(input.system?.trim() ? { system: input.system.trim() } : {}),
        messages: [
          {
            role: 'user',
            content: parts.map((p) =>
              p.kind === 'text' ? { type: 'text', text: p.text } : { type: 'image', source: { type: 'base64', media_type: p.mime, data: p.data } }
            ),
          },
        ],
      }),
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  let res: Response | null = null;
  for (const t of ['adaptive', 'budget', 'off'] as Thinking[]) {
    res = await send(t);
    if (res.status !== 400) break;
    const body = await res.text();
    // the model refuses this form of thinking → try the next one
    if (!/thinking|budget|adaptive/i.test(body) || t === 'off') throw new AdvisorError(`Claude HTTP 400: ${body.slice(0, 200)}`, 400);
  }
  res = res!;
  if (!res.ok) throw new AdvisorError(`Claude HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`, res.status === 429 ? 429 : 502);
  const j = (await res.json()) as {
    content?: { type: string; text?: string }[];
    stop_reason?: string;
    usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
  };
  const u = j.usage ?? {};
  return {
    text: (j.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n').trim(),
    usage: {
      input_tokens: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
      cached_input_tokens: u.cache_read_input_tokens ?? 0,
      output_tokens: u.output_tokens ?? 0,
    },
    truncated: j.stop_reason === 'max_tokens',
  };
}

async function askGemini(input: AdvisorInput, parts: Part[], model: string, key: string, maxTokens: number): Promise<Raw> {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      ...(input.system?.trim() ? { systemInstruction: { parts: [{ text: input.system.trim() }] } } : {}),
      contents: [
        {
          role: 'user',
          parts: parts.map((p) => (p.kind === 'text' ? { text: p.text } : { inline_data: { mime_type: p.mime, data: p.data } })),
        },
      ],
      generationConfig: {
        maxOutputTokens: maxTokens + EXTRA_REASONING,
        ...(input.json ? { responseMimeType: 'application/json' } : {}),
      },
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const txt = await res.text();
  if (!res.ok) throw new AdvisorError(`Gemini HTTP ${res.status}: ${txt.slice(0, 200)}`, res.status === 429 ? 429 : res.status === 404 ? 400 : 502);
  const j = JSON.parse(txt) as {
    candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[];
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; cachedContentTokenCount?: number };
  };
  const u = j.usageMetadata ?? {};
  return {
    text: (j.candidates?.[0]?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join('').trim(),
    usage: {
      input_tokens: u.promptTokenCount ?? 0,
      cached_input_tokens: u.cachedContentTokenCount ?? 0,
      output_tokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
      reasoning_tokens: u.thoughtsTokenCount ?? 0,
    },
    truncated: j.candidates?.[0]?.finishReason === 'MAX_TOKENS',
  };
}

async function askOpenAI(input: AdvisorInput, parts: Part[], model: string, key: string, maxTokens: number): Promise<Raw> {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      max_completion_tokens: maxTokens + EXTRA_REASONING,
      ...(input.json ? { response_format: { type: 'json_object' } } : {}),
      messages: [
        ...(input.system?.trim() ? [{ role: 'system', content: input.system.trim() }] : []),
        {
          role: 'user',
          content: parts.map((p) => (p.kind === 'text' ? { type: 'text', text: p.text } : { type: 'image_url', image_url: { url: p.url, detail: 'high' } })),
        },
      ],
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const j: any = await res.json().catch(() => null);
  if (!res.ok) {
    throw new AdvisorError(`OpenAI HTTP ${res.status}: ${String(j?.error?.message ?? res.statusText).slice(0, 200)}`, res.status === 429 ? 429 : res.status === 404 ? 400 : 502);
  }
  return {
    text: String(j?.choices?.[0]?.message?.content ?? '').trim(),
    usage: {
      input_tokens: j?.usage?.prompt_tokens ?? 0,
      cached_input_tokens: j?.usage?.prompt_tokens_details?.cached_tokens ?? 0,
      output_tokens: j?.usage?.completion_tokens ?? 0,
      reasoning_tokens: j?.usage?.completion_tokens_details?.reasoning_tokens ?? 0,
    },
    truncated: j?.choices?.[0]?.finish_reason === 'length',
  };
}

export async function askAdvisor(input: AdvisorInput): Promise<AdvisorOutput> {
  const key = ADVISOR_KEYS[input.provider];
  if (!key) throw new AdvisorError(`ключ для ${input.provider} не задан`, 400);
  if (!input.question?.trim()) throw new AdvisorError('нужен question', 400);
  if ((input.images?.length ?? 0) > MAX_IMAGES) throw new AdvisorError(`до ${MAX_IMAGES} картинок за запрос`, 400);
  const want = input.model?.trim();
  if (want && !MODEL_RE[input.provider].test(want)) throw new AdvisorError(`модель «${want}» не подходит к ${input.provider}`, 400);
  const model = want || ADVISOR_MODELS[input.provider];
  const maxTokens = Math.max(200, Math.min(MAX_ANSWER_TOKENS, Math.round(Number(input.max_tokens) || 2000)));
  const parts = buildParts(input);
  const ask = input.provider === 'claude' ? askClaude : input.provider === 'gemini' ? askGemini : askOpenAI;
  const raw = await ask(input, parts, model, key, maxTokens);
  if (!raw.text) throw new AdvisorError(`пустой ответ модели (${model})${raw.truncated ? ' — кончились токены' : ''}`);
  const cost = costOf(model, raw.usage);
  return {
    provider: input.provider,
    model,
    answer: input.json ? jsonPart(raw.text) : raw.text,
    cost_usd: cost,
    usage: raw.usage,
    ...(raw.truncated ? { truncated: true } : {}),
    ...(cost === null ? { price_note: `нет цены для ${model} в коде — стоимость не посчитана` } : {}),
  };
}
