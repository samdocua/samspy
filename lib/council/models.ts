// SamSpy — «Совет по сценам»: calls to Gemini and Claude that answer with JSON (server only)
//
// Models (env overrides):
//   COUNCIL_FRAME_MODEL   Gemini, start frames and finding hands / faces  (gemini-3.5-flash-lite)
//   COUNCIL_VIDEO_MODEL   Gemini, watches the clips                       (gemini-3.8-flash)
//   COUNCIL_FINAL_MODEL   Claude, second opinion after Gemini's yes       (claude-sonnet-5-5)
// Every call reports its cost through `spend`, also when its answer turns out unusable.
//
// Version history:
//   v0.1.0 (2026-12-25) — initial.

import { CouncilError } from './media';

export const FRAME_MODEL = process.env.COUNCIL_FRAME_MODEL || 'gemini-3.5-flash-lite';
export const VIDEO_MODEL = process.env.COUNCIL_VIDEO_MODEL || 'gemini-3.8-flash';
export const FINAL_MODEL = process.env.COUNCIL_FINAL_MODEL || 'claude-sonnet-5-5';
const VIDEO_FPS = 12;

export type Part = { text: string } | { jpg: Buffer } | { mp4: Buffer };
export type Spend = (usd: number) => void;

// USD per 1M tokens [input, output], thinking is billed as output
const PRICES: [RegExp, number, number][] = [
  [/gemini-3\.[1-8]-flash-lite/, 0.3, 1.5],
  [/gemini-3\.[5-8]-flash/, 1.5, 7.5],
  [/gemini-4-(argon|carbon)/, 4, 20],
  [/haiku-5/, 0.1, 0.5],
  [/sonnet-5/, 2, 10],
  [/opus-5/, 4, 20],
];
function costOf(model: string, inp: number, out: number): number {
  // unknown model → counted at the highest price, so the limit still works
  const p = PRICES.find(([re]) => re.test(model)) ?? [/x/, 8, 40];
  return ((inp * (p[1] as number) + out * (p[2] as number)) / 1e6);
}

function parse<T>(text: string, who: string): T {
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  try {
    return JSON.parse(text.slice(a, b + 1)) as T;
  } catch {
    throw new CouncilError(`${who}: ответ не разобрался, повтори проверку`, 502);
  }
}

export async function askGemini<T>(model: string, system: string, parts: Part[], spend: Spend): Promise<T> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new CouncilError('GEMINI_API_KEY не задан', 500);
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [
        {
          role: 'user',
          parts: parts.map((p) =>
            'text' in p
              ? { text: p.text }
              : 'jpg' in p
                ? { inline_data: { mime_type: 'image/jpeg', data: p.jpg.toString('base64') } }
                : { inline_data: { mime_type: 'video/mp4', data: p.mp4.toString('base64') }, video_metadata: { fps: VIDEO_FPS } }
          ),
        },
      ],
      generationConfig: { maxOutputTokens: 12000, responseMimeType: 'application/json' },
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(120_000),
  });
  const j = await res.json().catch(() => null);
  if (!res.ok || !j) throw new CouncilError(`Gemini HTTP ${res.status}: ${String(j?.error?.message ?? '').slice(0, 200)}`, res.status === 429 ? 429 : 502);
  const u = j.usageMetadata ?? {};
  spend(costOf(model, u.promptTokenCount ?? 0, (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0)));
  const text = ((j.candidates?.[0]?.content?.parts ?? []) as { text?: string; thought?: boolean }[]).filter((p) => !p.thought).map((p) => p.text ?? '').join('');
  if (!text) throw new CouncilError(`Gemini не ответил: ${j.promptFeedback?.blockReason ?? j.candidates?.[0]?.finishReason ?? 'пусто'}`, 502);
  return parse<T>(text, 'Gemini');
}

export async function askClaude<T>(model: string, system: string, parts: Part[], spend: Spend): Promise<T> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new CouncilError('ANTHROPIC_API_KEY не задан', 500);
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      max_tokens: 6000,
      system,
      messages: [
        {
          role: 'user',
          content: parts.flatMap((p): object[] =>
            'text' in p
              ? [{ type: 'text', text: p.text }]
              : 'jpg' in p
                ? [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: p.jpg.toString('base64') } }]
                : []
          ),
        },
      ],
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(120_000),
  });
  const j = await res.json().catch(() => null);
  if (!res.ok || !j) throw new CouncilError(`Claude HTTP ${res.status}: ${String(j?.error?.message ?? '').slice(0, 200)}`, res.status === 429 ? 429 : 502);
  spend(costOf(model, j.usage?.input_tokens ?? 0, j.usage?.output_tokens ?? 0));
  const text = ((j.content ?? []) as { type: string; text?: string }[]).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n');
  return parse<T>(text, 'Claude');
}
