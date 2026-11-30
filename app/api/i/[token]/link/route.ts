// SamSpy — POST /api/i/:token/link {text} -> { ok } phone page «Просто ссылка»: any link or text
// lands on the computer as is. Public (no password): the token from the QR is the key.
//
// Version history:
//   v0.1.0 (2026-11-30) — initial.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { addInboxLink, checkInboxToken } from '@/lib/inbox';

export const dynamic = 'force-dynamic';

export async function POST(req: Request, { params }: { params: { token: string } }) {
  try {
    const sb = createServiceClient();
    if (!(await checkInboxToken(sb, params.token))) {
      return NextResponse.json({ error: 'Ссылка устарела — отсканируй QR на компе заново.' }, { status: 403 });
    }
    const { text } = (await req.json().catch(() => ({}))) as { text?: string };
    await addInboxLink(sb, text ?? '');
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
