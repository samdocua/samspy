// SamSpy — POST /api/i/:token {url} -> { ok, status, error?, files } phone page «С iPhone на комп».
// Public (no password): the token from the QR on the computer is the key.
// The server downloads the whole Instagram post right here (a few seconds — up to a minute for a
// long video), so the phone sees whether it worked.
//
// Version history:
//   v0.1.0 (2026-11-29) — initial.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { checkInboxToken, receivePost } from '@/lib/inbox';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function POST(req: Request, { params }: { params: { token: string } }) {
  try {
    const sb = createServiceClient();
    if (!(await checkInboxToken(sb, params.token))) {
      return NextResponse.json({ error: 'Ссылка устарела — отсканируй QR на компе заново.' }, { status: 403 });
    }
    const { url } = (await req.json().catch(() => ({}))) as { url?: string };
    const row = await receivePost(sb, url ?? '');
    return NextResponse.json({ ok: row.status === 'done', status: row.status, error: row.error, files: row.files.length, owner: row.owner });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
