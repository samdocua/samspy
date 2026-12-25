// SamSpy — POST /api/council/scenes/:id/check { stage: 'frame'|'video', source, force? }
//   -> { accepted, must_fix, minor, similarity, attempt, attempts_left, spent_usd, next }
//
// Version history:
//   v0.1.0 (2026-12-25) — initial.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { CouncilError, checkScene, resolveSource } from '@/lib/council';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const b = await req.json().catch(() => null);
  if (b?.stage !== 'frame' && b?.stage !== 'video') return NextResponse.json({ error: 'stage: frame | video' }, { status: 400 });
  try {
    const sb = createServiceClient();
    return NextResponse.json(await checkScene(sb, params.id, { stage: b.stage, source: await resolveSource(sb, b.source), force: b.force === true }));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: e instanceof CouncilError ? e.status : 500 });
  }
}
