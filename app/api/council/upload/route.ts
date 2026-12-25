// SamSpy — POST /api/council/upload { ext } -> { upload_url, source }: a link to PUT a local file to
//
// Version history:
//   v0.1.0 (2026-12-25) — initial.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { CouncilError, uploadLink } from '@/lib/council';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  const b = await req.json().catch(() => null);
  try {
    return NextResponse.json(await uploadLink(createServiceClient(), String(b?.ext ?? '')));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: e instanceof CouncilError ? e.status : 500 });
  }
}
