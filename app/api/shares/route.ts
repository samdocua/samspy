// SamSpy — shares to the phone
//   POST /api/shares {title, caption?, overlay?, account?, kind?, exts?|count, cover?}
//        -> { token, uploads: [{path, url, type}], cover: {path, url, type} | null, expires_at }
//        the browser PUTs each file to its signed URL
//   GET  /api/shares?kind=files -> { shares: ShareListItem[] } recent, not expired
// Behind the password (only the phone page /s/<token> is public).
//
// Version history:
//   v0.1.0 (2026-11-26) — initial.
//   v0.2.0 (2026-11-27) — caption of the post.
//   v0.3.0 (2026-11-29) — «Файлообмен»: kind, exts (photos + videos), cover; GET list.
//   v0.4.0 (2026-12-03) — overlay («Текст на видео / фото»).
//   v0.5.0 (2026-12-03) — account: a random place of its city goes with the sending.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { createShare, listShares, type ShareKind } from '@/lib/shares';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      title?: string;
      count?: number;
      caption?: string;
      overlay?: string;
      account?: string;
      kind?: ShareKind;
      exts?: string[];
      cover?: string | null;
    };
    if (!body.exts?.length && (!body.count || body.count < 1)) return NextResponse.json({ error: 'Нет файлов.' }, { status: 400 });
    return NextResponse.json(
      await createShare(createServiceClient(), {
        title: body.title ?? null,
        caption: body.caption ?? null,
        overlay: body.overlay ?? null,
        account: body.account ?? null,
        kind: body.kind,
        exts: body.exts,
        count: body.count,
        cover: body.cover ?? null,
      })
    );
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

export async function GET(req: Request) {
  try {
    const kind = new URL(req.url).searchParams.get('kind') === 'slides' ? 'slides' : 'files';
    return NextResponse.json({ shares: await listShares(createServiceClient(), kind) });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
