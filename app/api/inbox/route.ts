// SamSpy — «С iPhone на комп» on the computer (behind the password)
//   GET  /api/inbox        -> { token, posts }   key of the phone page + received posts
//   POST /api/inbox {url}  -> { post }           the same as sending from the phone (link pasted here)
//
// Version history:
//   v0.1.0 (2026-11-29) — initial.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { getInboxToken, listInbox, receivePost, toPublic } from '@/lib/inbox';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET() {
  try {
    const sb = createServiceClient();
    const [token, posts] = await Promise.all([getInboxToken(sb), listInbox(sb)]);
    return NextResponse.json({ token, posts });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const { url } = (await req.json().catch(() => ({}))) as { url?: string };
    const sb = createServiceClient();
    const row = await receivePost(sb, url ?? '');
    return NextResponse.json({ post: toPublic(sb, row) });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
