// SamSpy — POST /api/i/:token/gallery/:id -> { ok, files, missing } phone page «Из галереи»:
// the uploads are over; the post keeps the files that arrived and shows up on the computer.
//
// Version history:
//   v0.1.0 (2026-12-10) — initial.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { checkInboxToken, finishGallery } from '@/lib/inbox';

export const dynamic = 'force-dynamic';

export async function POST(_req: Request, { params }: { params: { token: string; id: string } }) {
  try {
    const sb = createServiceClient();
    if (!(await checkInboxToken(sb, params.token))) {
      return NextResponse.json({ error: 'Ссылка устарела — отсканируй QR на компе заново.' }, { status: 403 });
    }
    if (!/^[0-9a-f-]{36}$/i.test(params.id)) throw new Error('неверный id');
    const r = await finishGallery(sb, params.id);
    return NextResponse.json({ ok: r.files > 0, ...r });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
