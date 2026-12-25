// SamSpy — /api/council/scenes/:id: GET the scene and its last checks, DELETE = «забудьте сцену»
//
// Version history:
//   v0.1.0 (2026-12-25) — initial.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { CouncilError, forgetScene, sceneStatus } from '@/lib/council';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const oops = (e: unknown) => NextResponse.json({ error: (e as Error).message }, { status: e instanceof CouncilError ? e.status : 500 });

export async function GET(_: Request, { params }: { params: { id: string } }) {
  try {
    return NextResponse.json(await sceneStatus(createServiceClient(), params.id));
  } catch (e) {
    return oops(e);
  }
}
export async function DELETE(_: Request, { params }: { params: { id: string } }) {
  try {
    return NextResponse.json(await forgetScene(createServiceClient(), params.id));
  } catch (e) {
    return oops(e);
  }
}
