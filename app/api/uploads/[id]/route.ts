// SamSpy — /api/uploads/:id: did the file arrive, and its size (lib/uploads.ts)
//
//   GET -> { id, uploaded, size, content_type, expected_size, file_url, created_at, file_expires_at, used }
//          uploaded: false — the PUT has not happened (or failed); used: a post already took the file
//
// Access: the app password (cookie) or Bearer SAMSPY_API_TOKEN (middleware.ts).
//
// Version history:
//   v0.1.0 (2026-12-29) — initial.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { getUpload } from '@/lib/uploads';

export const dynamic = 'force-dynamic';

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  if (!/^[0-9a-f-]{36}$/i.test(params.id)) return NextResponse.json({ error: 'неверный id' }, { status: 400 });
  const u = await getUpload(createServiceClient(), params.id.toLowerCase());
  if (!u) return NextResponse.json({ error: 'нет такой загрузки' }, { status: 404 });
  return NextResponse.json(u);
}
