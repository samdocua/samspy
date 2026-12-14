// SamSpy — POST /api/persona/check: AI check of AI-character frames (persona QA)
//
//   body: { mode?: 'persona', provider: 'claude'|'gemini'|'openai', model?: string (e.g.
//           claude-haiku-5-5, gemini-3.5-flash-lite; default per provider), reference: dataURL (front),
//           variant, accessory?, images: [{ id, image: dataURL, expected }] (up to 8) }
//   -> { model, provider, results: [{ id, status, issues: [{type, severity, message}] }], summary,
//        input_tokens, output_tokens, cost_usd }
//   A provider without a key → { skipped: true, provider, reason }.
//
//   GET -> which keys are set and which models are used.
//
// Access: the app password (cookie), or «Authorization: Bearer <SAMSPY_API_TOKEN>» (middleware.ts)
// so Claude from another chat can run checks. Images are never stored or logged: only the fact of
// the check and its result go to table persona_checks (migration 035).
// Vercel takes request bodies up to ~4.5 MB: send images downscaled (long side ≤ 1024 px, JPEG q85),
// reference + up to 8 frames per request.
//
// Version history:
//   v0.1.0 (2026-12-14) — initial.
//   v0.2.0 (2026-12-14) — optional `model`; up to 8 frames per request.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { CheckError, KEYS, MODELS, checkPersona, type CheckInput, type Provider } from '@/lib/persona/check';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const PROVIDERS: Provider[] = ['claude', 'gemini', 'openai'];

export async function GET() {
  return NextResponse.json({
    keys: { claude: !!KEYS.claude, gemini: !!KEYS.gemini, openai: !!KEYS.openai },
    models: MODELS,
    apiToken: !!process.env.SAMSPY_API_TOKEN,
  });
}

export async function POST(req: Request) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Некорректный JSON (или тело больше 4,5 МБ).' }, { status: 400 });
  }
  if (body?.mode && body.mode !== 'persona') return NextResponse.json({ error: 'mode должен быть persona' }, { status: 400 });
  const provider = body?.provider as Provider;
  if (!PROVIDERS.includes(provider)) return NextResponse.json({ error: 'provider: claude | gemini | openai' }, { status: 400 });
  if (!KEYS[provider]) return NextResponse.json({ skipped: true, provider, reason: `ключ для ${provider} не задан` });

  const input: CheckInput = {
    provider,
    model: typeof body?.model === 'string' && body.model.trim() ? body.model.trim() : undefined,
    reference: String(body?.reference ?? ''),
    variant: String(body?.variant ?? ''),
    accessory: typeof body?.accessory === 'string' ? body.accessory : undefined,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    images: Array.isArray(body?.images) ? body.images.map((f: any) => ({ id: String(f?.id ?? ''), image: String(f?.image ?? ''), expected: String(f?.expected ?? '') })) : [],
  };

  try {
    const out = await checkPersona(input);
    // only the result, never the images
    await createServiceClient()
      .from('persona_checks')
      .insert({
        provider: out.provider,
        model: out.model,
        variant: input.variant || null,
        accessory: input.accessory || null,
        frames: input.images.map((f) => f.id),
        results: out.results,
        summary: out.summary || null,
        input_tokens: out.input_tokens,
        output_tokens: out.output_tokens,
        cost_usd: out.cost_usd,
        via: req.headers.get('authorization') ? 'api' : 'ui',
      })
      .then(
        () => null,
        () => null
      );
    return NextResponse.json(out);
  } catch (e) {
    const err = e as CheckError;
    return NextResponse.json({ error: err.message, provider }, { status: err.status ?? 502 });
  }
}
