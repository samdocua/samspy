// SamSpy — DELETE /api/inbox/:id -> { ok } a received post and its files go.
//
// Version history:
//   v0.1.0 (2026-11-29) — initial.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { deleteInboxPost } from '@/lib/inbox';

export const dynamic = 'force-dynamic';

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  try {
    await deleteInboxPost(createServiceClient(), params.id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
