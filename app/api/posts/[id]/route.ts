// SamSpy — /api/posts/:id: one post of «План»
//
//   PATCH  { title?, caption?, overlay?, music?, account? }  -> { post }   (fix the texts / music or move the post)
//   DELETE                                           -> { ok }     «✓ Опубликовано»: the post and its
//                                                                  files are deleted, the QR link stops
// Access: the app password (cookie) or Bearer SAMSPY_API_TOKEN (middleware.ts).
//
// Version history:
//   v0.1.0 (2026-12-17) — initial.
//   v0.2.0 (2026-12-29) — music; accounts from POST_ACCOUNTS.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { ACCOUNTS_HINT, deletePost, normAccount, normMusic, updatePost } from '@/lib/posts';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f-]{36}$/i;

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  if (!UUID.test(params.id)) return NextResponse.json({ error: 'неверный id' }, { status: 400 });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const body: any = await req.json().catch(() => ({}));
  const patch: Parameters<typeof updatePost>[2] = {};
  for (const k of ['title', 'caption', 'overlay'] as const) if (k in (body ?? {})) patch[k] = typeof body[k] === 'string' ? body[k] : null;
  if (body && 'music' in body) patch.music = normMusic(body.music);
  if (body?.account != null) {
    const a = normAccount(body.account);
    if (!a) return NextResponse.json({ error: ACCOUNTS_HINT }, { status: 400 });
    patch.account = a;
  }
  try {
    const post = await updatePost(createServiceClient(), params.id, patch);
    if (!post) return NextResponse.json({ error: 'пост не найден' }, { status: 404 });
    return NextResponse.json({ post: { ...post, phone_url: new URL(req.url).origin + post.phone_path } });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  if (!UUID.test(params.id)) return NextResponse.json({ error: 'неверный id' }, { status: 400 });
  const ok = await deletePost(createServiceClient(), params.id);
  return ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'пост не найден' }, { status: 404 });
}
