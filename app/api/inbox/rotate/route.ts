// SamSpy — POST /api/inbox/rotate -> { token } «Сменить QR»: new key, the old phone link stops working.
//
// Version history:
//   v0.1.0 (2026-11-29) — initial.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { rotateInbox } from '@/lib/inbox';

export const dynamic = 'force-dynamic';

export async function POST() {
  try {
    return NextResponse.json({ token: await rotateInbox(createServiceClient()) });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
