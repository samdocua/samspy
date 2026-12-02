// SamSpy — POST /api/telegram/send {token, label} -> { ok, messages }
// Sends a share of «С компа на iPhone» (already uploaded and cleaned of metadata) to the Telegram
// chat bound to the label: albums of photos / videos, the cover, the caption (lib/telegram.ts).
// Behind the password.
//
// Version history:
//   v0.1.0 (2026-12-02) — initial.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { getShare } from '@/lib/shares';
import { cleanLabel, sendShare } from '@/lib/telegram';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function POST(req: Request) {
  try {
    const { token, label } = (await req.json().catch(() => ({}))) as { token?: string; label?: string };
    const sb = createServiceClient();
    const share = await getShare(sb, token ?? '');
    if (!share) return NextResponse.json({ error: 'Отправка не найдена или удалена.' }, { status: 404 });
    const r = await sendShare(sb, cleanLabel(label ?? ''), share);
    return NextResponse.json({ ok: true, ...r });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
