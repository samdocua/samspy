// SamSpy — /api/posts: «План» — posts ready for the accounts AI0101, AI0102, AI0103, AI0201, AI0202,
//   AI0203, AI0301
//
//   GET  ?account=ai0101  -> { posts: [{ id, account, token, phone_url, title, caption, overlay,
//                                       music, items: [{ name, url, type, kind }], cover, created_at }] }
//                            (no account: all of them, oldest first)
//   POST { account, media: [{ url } | { data: dataURL }], cover?: { url } | { data },
//          title?, caption?, overlay?, music? }
//        music — «Рекомендованная музыка»: one or more tracks, ["Artist — Title", …] or
//        [{ artist, title, note? }] or a string with one track per line (≤ 10)
//        media[].url / cover.url — any public https link, or file_url of POST /api/uploads (big files)
//        replace: true — the other posts with the same title (any account) are deleted once this one
//        is saved (a reworked «reel_84»); their ids come back in post.replaced
//        -> { post: { … as above } }   media in post order; a carousel = several media
//
// Access: the app password (cookie) or «Authorization: Bearer <SAMSPY_API_TOKEN>» (middleware.ts).
// Media by link are downloaded by the server (≤ 50 MB each, up to 20), metadata removed (lib/posts.ts).
// Request bodies are limited by Vercel (~4.5 MB): big files (videos) go by link, not as data URLs.
//
// Version history:
//   v0.1.0 (2026-12-17) — initial.
//   v0.2.0 (2026-12-29) — accounts AI0103, AI0203, AI0301; music.
//   v0.3.0 (2026-12-29) — file_url of /api/uploads in media / cover; replace.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { ACCOUNTS_HINT, MAX_MEDIA, createPost, listPosts, normAccount, normMusic, type MediaIn } from '@/lib/posts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const withUrl = (origin: string) => (p: { phone_path: string }) => ({ ...p, phone_url: origin + p.phone_path });

export async function GET(req: Request) {
  const url = new URL(req.url);
  const raw = url.searchParams.get('account');
  const account = raw ? normAccount(raw) : null;
  if (raw && !account) return NextResponse.json({ error: ACCOUNTS_HINT }, { status: 400 });
  try {
    const posts = await listPosts(createServiceClient(), account);
    return NextResponse.json({ posts: posts.map(withUrl(url.origin)) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

export async function POST(req: Request) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Некорректный JSON (или тело больше 4,5 МБ — большие файлы шли ссылкой).' }, { status: 400 });
  }
  const account = normAccount(body?.account);
  if (!account) return NextResponse.json({ error: ACCOUNTS_HINT }, { status: 400 });
  const media: MediaIn[] = Array.isArray(body?.media) ? body.media : [];
  if (!media.length) return NextResponse.json({ error: 'media: хотя бы один файл ({ url } или { data })' }, { status: 400 });
  if (media.length > MAX_MEDIA) return NextResponse.json({ error: `media: не больше ${MAX_MEDIA}` }, { status: 400 });
  const str = (v: unknown) => (typeof v === 'string' ? v : null);
  try {
    const post = await createPost(createServiceClient(), {
      account,
      media,
      cover: body?.cover && typeof body.cover === 'object' ? body.cover : null,
      title: str(body?.title),
      caption: str(body?.caption),
      overlay: str(body?.overlay),
      music: normMusic(body?.music),
      replace: body?.replace === true,
      via: req.headers.get('authorization') ? 'api' : 'ui',
    });
    return NextResponse.json({ post: withUrl(new URL(req.url).origin)(post) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
