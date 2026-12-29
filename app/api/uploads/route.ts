// SamSpy — /api/uploads: a link to upload one file straight into SamSpy's storage (lib/uploads.ts)
//
//   POST { filename, content_type, size? }
//     content_type: video/mp4 | video/quicktime | image/jpeg | image/png | image/webp | image/heic
//     size: bytes (≤ 50 MB)
//   -> { id, upload_url, method: "PUT", headers: { "Content-Type": … }, file_url, expires_in: 7200,
//        file_expires_at, max_bytes }
//   Then: curl -X PUT --data-binary @reel.mp4 -H "Content-Type: video/mp4" "<upload_url>"
//   and pass file_url to POST /api/posts (media[].url, cover.url) or POST /api/video/analyze.
//
// Access: the app password (cookie) or «Authorization: Bearer <SAMSPY_API_TOKEN>» (middleware.ts).
//
// Version history:
//   v0.1.0 (2026-12-29) — initial.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { UploadError, createUpload } from '@/lib/uploads';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Некорректный JSON' }, { status: 400 });
  }
  try {
    return NextResponse.json(await createUpload(createServiceClient(), body ?? {}));
  } catch (e) {
    const status = e instanceof UploadError ? e.status : 500;
    return NextResponse.json({ error: (e as Error).message }, { status });
  }
}
