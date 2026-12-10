// SamSpy — POST /api/i/:token/gallery {files:[{name,type,size}]} -> { id, uploads:[{path,signedUrl}] }
// Phone page «Из галереи»: a pending post with one signed upload link per file. The phone then
// PUTs each file straight to Supabase Storage (Vercel would refuse bodies over 4.5 MB) and calls
// /gallery/:id when done. Public (no password): the token from the QR is the key.
//
// Version history:
//   v0.1.0 (2026-12-10) — initial.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { checkInboxToken, startGallery, type GalleryFileIn } from '@/lib/inbox';

export const dynamic = 'force-dynamic';

export async function POST(req: Request, { params }: { params: { token: string } }) {
  try {
    const sb = createServiceClient();
    if (!(await checkInboxToken(sb, params.token))) {
      return NextResponse.json({ error: 'Ссылка устарела — отсканируй QR на компе заново.' }, { status: 403 });
    }
    const { files } = (await req.json().catch(() => ({}))) as { files?: GalleryFileIn[] };
    return NextResponse.json(await startGallery(sb, files ?? []));
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
