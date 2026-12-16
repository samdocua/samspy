// SamSpy — POST /api/advisor: «совет моделей» — ask Claude / Gemini / GPT a question with images
//
//   body: { provider: 'claude'|'gemini'|'openai'|'all', model?, system?, question, context?,
//           images?: [{ label, image: dataURL }] (≤ 6), max_tokens? (≤ 4000, default 2000), json? }
//   one provider -> { provider, model, answer, cost_usd, usage, truncated?, price_note? }
//                   (no key -> { skipped: true, provider, reason })
//   'all'        -> { answers: [ one of the above or { provider, error } ], cost_usd_total }
//   GET          -> providers with a key and their default models
//
// Access: the app password (cookie) or «Authorization: Bearer <SAMSPY_API_TOKEN>» (middleware.ts).
// Nothing of the request or the answer is stored or logged — only the fact of the call, provider,
// model, tokens and cost (table advisor_calls, migration 036). Bodies are limited by Vercel (~4.5 MB):
// send images downscaled (long side ≤ 1568 px, JPEG q85).
//
// Version history:
//   v0.1.0 (2026-12-16) — initial.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import {
  ADVISOR_KEYS,
  ADVISOR_MODELS,
  ADVISOR_PROVIDERS,
  AdvisorError,
  askAdvisor,
  type AdvisorInput,
  type AdvisorOutput,
  type AdvisorProvider,
} from '@/lib/advisor';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET() {
  return NextResponse.json({
    providers: ADVISOR_PROVIDERS.map((p) => ({ provider: p, enabled: !!ADVISOR_KEYS[p], model: ADVISOR_MODELS[p] })),
    limits: { images: 6, max_tokens: 4000 },
  });
}

type One = AdvisorOutput | { skipped: true; provider: AdvisorProvider; reason: string } | { provider: AdvisorProvider; error: string; status: number };

async function runOne(input: AdvisorInput, via: string): Promise<One> {
  if (!ADVISOR_KEYS[input.provider]) return { skipped: true, provider: input.provider, reason: `ключ для ${input.provider} не задан` };
  const started = Date.now();
  const sb = createServiceClient();
  try {
    const out = await askAdvisor(input);
    await sb
      .from('advisor_calls')
      .insert({
        provider: out.provider,
        model: out.model,
        images: input.images?.length ?? 0,
        input_tokens: out.usage.input_tokens,
        output_tokens: out.usage.output_tokens,
        cost_usd: out.cost_usd,
        ms: Date.now() - started,
        ok: true,
        via,
      })
      .then(
        () => null,
        () => null
      );
    return out;
  } catch (e) {
    const err = e as AdvisorError;
    await sb
      .from('advisor_calls')
      .insert({
        provider: input.provider,
        model: input.model || ADVISOR_MODELS[input.provider],
        images: input.images?.length ?? 0,
        ms: Date.now() - started,
        ok: false,
        error: String(err.message).slice(0, 200),
        via,
      })
      .then(
        () => null,
        () => null
      );
    return { provider: input.provider, error: err.message, status: err.status ?? 502 };
  }
}

export async function POST(req: Request) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Некорректный JSON (или тело больше 4,5 МБ).' }, { status: 400 });
  }
  const provider = String(body?.provider ?? '');
  if (provider !== 'all' && !ADVISOR_PROVIDERS.includes(provider as AdvisorProvider)) {
    return NextResponse.json({ error: 'provider: claude | gemini | openai | all' }, { status: 400 });
  }
  if (typeof body?.question !== 'string' || !body.question.trim()) return NextResponse.json({ error: 'нужен question' }, { status: 400 });
  const images = Array.isArray(body?.images) ? body.images : [];
  if (images.length > 6) return NextResponse.json({ error: 'до 6 картинок за запрос' }, { status: 400 });
  const max = Number(body?.max_tokens);
  if (body?.max_tokens != null && (!Number.isFinite(max) || max > 4000)) return NextResponse.json({ error: 'max_tokens — не больше 4000' }, { status: 400 });

  const base: Omit<AdvisorInput, 'provider'> = {
    model: typeof body?.model === 'string' && body.model.trim() ? body.model.trim() : undefined,
    system: typeof body?.system === 'string' ? body.system : undefined,
    question: body.question,
    context: typeof body?.context === 'string' ? body.context : undefined,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    images: images.map((im: any) => ({ label: String(im?.label ?? ''), image: String(im?.image ?? '') })),
    max_tokens: body?.max_tokens != null ? max : undefined,
    json: body?.json === true,
  };
  const via = req.headers.get('authorization') ? 'api' : 'ui';

  if (provider === 'all') {
    // `model` names one provider's model — with 'all' every provider uses its default
    const answers = await Promise.all(ADVISOR_PROVIDERS.map((p) => runOne({ ...base, model: undefined, provider: p }, via)));
    const total = answers.reduce((s, a) => s + ('cost_usd' in a && typeof a.cost_usd === 'number' ? a.cost_usd : 0), 0);
    return NextResponse.json({ answers, cost_usd_total: Math.round(total * 1e6) / 1e6 });
  }

  const one = await runOne({ ...base, provider: provider as AdvisorProvider }, via);
  if ('error' in one) return NextResponse.json({ provider: one.provider, error: one.error }, { status: one.status });
  return NextResponse.json(one);
}
