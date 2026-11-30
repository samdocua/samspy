// SamSpy — DELETE /api/inbox/links/:id -> { ok } a link from «Просто ссылка» goes.
//
// Version history:
//   v0.1.0 (2026-11-30) — initial.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { deleteInboxLink } from '@/lib/inbox';

export const dynamic = 'force-dynamic';

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  try {
    await deleteInboxLink(createServiceClient(), params.id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
