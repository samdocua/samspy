// SamSpy — POST /api/persona/check: AI check of AI-character frames (persona QA)
//
//   body: { mode?: 'persona' | 'body' | 'cover', provider: 'claude'|'gemini'|'openai', reference: dataURL (front),
//           variant, accessory?, images: [{ id, image: dataURL, expected }] (up to 4) }
//   -> { model, provider, results: [{ id, status, issues: [{type, severity, message}] }], summary,
//        input_tokens, output_tokens, cost_usd }
//   A provider without a key → { skipped: true, provider, reason }.
//
//   GET -> which keys are set and which models are used.
//
// Access: the app password (cookie), or «Authorization: Bearer <SAMSPY_API_TOKEN>» (middleware.ts)
// so Claude from another chat can run checks. Images are never stored or logged: only the fact of
// the check and its result go to table persona_checks (migration 035).
// Vercel takes request bodies up to ~4.5 MB: send images downscaled (long side ≤ 1568 px, JPEG q85),
// reference + up to 4 frames per request.
//
// Version history:
//   v0.1.0 (2026-12-14) — initial.
//   v0.2.0 (2026-12-14) — mode «body»: figure frames (chin to feet) against the outfit reference;
//                         no head rule. Mode saved with the variant as «body:<variant>».
//   v0.3.0 (2026-12-31) — mode «cover»: covers, no rule about the eyes; saved as «cover:<variant>».

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { CheckError, KEYS, MODELS, checkPersona, type CheckInput, type Mode, type Provider } from '@/lib/persona/check';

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
  if (body?.mode && body.mode !== 'persona' && body.mode !== 'body' && body.mode !== 'cover') {
    return NextResponse.json({ error: 'mode: persona | body | cover' }, { status: 400 });
  }
  const mode: Mode = body?.mode === 'body' ? 'body' : body?.mode === 'cover' ? 'cover' : 'persona';
  const provider = body?.provider as Provider;
  if (!PROVIDERS.includes(provider)) return NextResponse.json({ error: 'provider: claude | gemini | openai' }, { status: 400 });
  if (!KEYS[provider]) return NextResponse.json({ skipped: true, provider, reason: `ключ для ${provider} не задан` });

  const input: CheckInput = {
    mode,
    provider,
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
        variant: mode === 'persona' ? input.variant || null : `${mode}:${input.variant || ''}`,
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
