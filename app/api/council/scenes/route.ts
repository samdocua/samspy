// SamSpy — /api/council/scenes: «Совет по сценам»
//
//   GET    ?project=            -> { scenes }
//   POST   { source, start?, end?, project?, title?, differences? }  -> { scene_id, breakdown, … }
//   DELETE ?project=            -> { forgotten }
//
// Access: the app password (cookie) or «Authorization: Bearer <SAMSPY_API_TOKEN>» (middleware.ts).
//
// Version history:
//   v0.1.0 (2026-12-25) — initial.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { CouncilError, forgetProject, listScenes, resolveSource, startScene } from '@/lib/council';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const oops = (e: unknown) => NextResponse.json({ error: (e as Error).message }, { status: e instanceof CouncilError ? e.status : 500 });

export async function GET(req: Request) {
  try {
    return NextResponse.json({ scenes: await listScenes(createServiceClient(), new URL(req.url).searchParams.get('project')) });
  } catch (e) {
    return oops(e);
  }
}
export async function POST(req: Request) {
  const b = await req.json().catch(() => null);
  if (!b) return NextResponse.json({ error: 'Некорректный JSON (или тело больше 4,5 МБ).' }, { status: 400 });
  try {
    const sb = createServiceClient();
    return NextResponse.json(await startScene(sb, { ...b, source: await resolveSource(sb, b.source) }));
  } catch (e) {
    return oops(e);
  }
}
export async function DELETE(req: Request) {
  const project = new URL(req.url).searchParams.get('project');
  if (!project) return NextResponse.json({ error: 'нужен project' }, { status: 400 });
  try {
    return NextResponse.json(await forgetProject(createServiceClient(), project));
  } catch (e) {
    return oops(e);
  }
}
