// SamSpy — «План»: posts ready for the accounts AI0101 … AI0301 (POST_ACCOUNTS, server only)
//
// Claude (from a chat, Bearer SAMSPY_API_TOKEN) or the app adds a post: photos / videos (by URL or
// as data URLs), an optional cover, the text on the photo / video, the caption, a title for
// oneself. The server downloads the media, removes metadata (same cleaner as «Файлообмен»; HEIC /
// WebP / rotated photos are re-encoded with sharp, which keeps no metadata), stores the files in
// the bucket 'shares' under posts/<id>/01.jpg, 02.mp4 … (+ cover.jpg) and gives the post a token:
// /s/<token> is the phone page the QR in the plan opens — no expiry while the post is in the plan.
// «✓ Опубликовано» deletes the post with its files; the link stops working.
//
//   createPost(sb, input) / listPosts(sb, account?) / updatePost(sb, id, patch) / deletePost(sb, id)
//   getPostShare(sb, token)  the post in the phone page's format (SharePublic)
//
// Version history:
//   v0.1.0 (2026-12-17) — initial.
//   v0.2.0 (2026-12-29) — accounts AI0103, AI0203, AI0301; «Рекомендованная музыка»: music = one or
//                         more tracks («Artist — Title»), sent by the model with the post.
//   v0.3.0 (2026-12-29) — media / cover by file_url of /api/uploads (lib/uploads.ts): read straight
//                         from the storage, the raw upload deleted once the post has its cleaned copy;
//                         replace: true — a post with the same title (any account) is replaced.

import { randomBytes } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import sharp from 'sharp';
import { cleanMedia } from '@/lib/media/clean';
import type { ShareItem, SharePublic } from '@/lib/shares';
import { downloadUpload, removeUploads, uploadIdFromUrl } from '@/lib/uploads';

const BUCKET = 'shares';
export const POST_ACCOUNTS = ['ai0101', 'ai0102', 'ai0103', 'ai0201', 'ai0202', 'ai0203', 'ai0301'] as const;
export const ACCOUNTS_HINT = `account: ${POST_ACCOUNTS.join(' | ')}`;
export const MAX_TRACKS = 10;
export type PostAccount = (typeof POST_ACCOUNTS)[number];
export const MAX_MEDIA = 20;
const MAX_BYTES = 50 * 1024 * 1024; // Supabase Free: 50 MB per file
const FETCH_TIMEOUT_MS = 120_000;

export function normAccount(a: unknown): PostAccount | null {
  const s = String(a ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return (POST_ACCOUNTS as readonly string[]).includes(s) ? (s as PostAccount) : null;
}

/**
 * Recommended tracks: a string (one per line), or a list of strings / { artist, title, note? }.
 * → up to MAX_TRACKS lines «Artist — Title (note)», ≤ 200 characters each.
 */
export function normMusic(v: unknown): string[] {
  const raw: unknown[] = Array.isArray(v) ? v : typeof v === 'string' ? v.split('\n') : [];
  const out: string[] = [];
  for (const x of raw) {
    let t = '';
    if (typeof x === 'string') t = x;
    else if (x && typeof x === 'object') {
      const o = x as Record<string, unknown>;
      const artist = typeof o.artist === 'string' ? o.artist.trim() : '';
      const title = typeof o.title === 'string' ? o.title.trim() : typeof o.track === 'string' ? o.track.trim() : '';
      const note = typeof o.note === 'string' ? o.note.trim() : '';
      t = [artist, title].filter(Boolean).join(' — ') + (note ? ` (${note})` : '');
    }
    t = t.replace(/\s+/g, ' ').trim().slice(0, 200);
    if (t && !out.includes(t)) out.push(t);
    if (out.length >= MAX_TRACKS) break;
  }
  return out;
}

export interface MediaIn {
  url?: string; // https link (fal, VidLab, …)
  data?: string; // data:image/…;base64,… or data:video/…;base64,…
}

export interface CreatePostInput {
  account: PostAccount;
  media: MediaIn[];
  cover?: MediaIn | null;
  title?: string | null;
  caption?: string | null;
  overlay?: string | null;
  music?: string[];
  /** delete the other posts with the same title (after this one is saved) */
  replace?: boolean;
  via?: 'api' | 'ui';
}

interface PostRow {
  id: string;
  created_at: string;
  account: PostAccount;
  token: string;
  title: string | null;
  caption: string | null;
  overlay: string | null;
  music: string[] | null;
  files: string[];
  cover: string | null;
}

export interface PostPublic {
  id: string;
  account: PostAccount;
  token: string;
  phone_path: string; // /s/<token>
  title: string | null;
  caption: string | null;
  overlay: string | null;
  music: string[];
  items: ShareItem[];
  cover: ShareItem | null;
  created_at: string;
  /** ids of the posts with the same title deleted by replace: true */
  replaced?: string[];
}

const TYPES: Record<string, { type: string; kind: 'image' | 'video' }> = {
  jpg: { type: 'image/jpeg', kind: 'image' },
  png: { type: 'image/png', kind: 'image' },
  mp4: { type: 'video/mp4', kind: 'video' },
  mov: { type: 'video/quicktime', kind: 'video' },
};

function item(sb: SupabaseClient, path: string): ShareItem {
  const ext = path.split('.').pop() ?? 'jpg';
  const t = TYPES[ext] ?? TYPES.jpg;
  return { name: path.split('/').pop() ?? path, url: sb.storage.from(BUCKET).getPublicUrl(path).data.publicUrl, type: t.type, kind: t.kind };
}

function toPublic(sb: SupabaseClient, r: PostRow): PostPublic {
  return {
    id: r.id,
    account: r.account,
    token: r.token,
    phone_path: `/s/${r.token}`,
    title: r.title,
    caption: r.caption,
    overlay: r.overlay,
    music: r.music ?? [],
    items: r.files.map((p) => item(sb, p)),
    cover: r.cover ? item(sb, r.cover) : null,
    created_at: r.created_at,
  };
}

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|\[?::1\]?$|\[?f[cd][0-9a-f]{2}:)/i;

/** The media as bytes: a data URL, or an https link (no private hosts, ≤ 50 MB). */
async function load(sb: SupabaseClient, m: MediaIn, what: string): Promise<{ bytes: Uint8Array; type: string; name: string }> {
  if (m?.url && uploadIdFromUrl(m.url)) return downloadUpload(sb, m.url, what);
  if (m?.data) {
    const d = /^data:((?:image|video)\/[\w.+-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(m.data);
    if (!d) throw new Error(`${what}: data должен быть data:image/… или data:video/…;base64,…`);
    const bytes = new Uint8Array(Buffer.from(d[2], 'base64'));
    if (bytes.length > MAX_BYTES) throw new Error(`${what}: больше 50 МБ`);
    return { bytes, type: d[1], name: what };
  }
  if (!m?.url) throw new Error(`${what}: нужен url или data`);
  let u: URL;
  try {
    u = new URL(m.url);
  } catch {
    throw new Error(`${what}: неверная ссылка`);
  }
  if (u.protocol !== 'https:' || PRIVATE_HOST.test(u.hostname)) throw new Error(`${what}: нужна публичная https-ссылка`);
  const res = await fetch(u, { redirect: 'follow', cache: 'no-store', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok || !res.body) throw new Error(`${what}: не скачалось (HTTP ${res.status})`);
  const len = Number(res.headers.get('content-length') ?? 0);
  if (len > MAX_BYTES) throw new Error(`${what}: больше 50 МБ`);
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error(`${what}: больше 50 МБ`);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) (bytes.set(c, o), (o += c.length));
  const type = (res.headers.get('content-type') ?? '').split(';')[0].trim();
  return { bytes, type, name: decodeURIComponent(u.pathname.split('/').pop() || what) };
}

function sniff(b: Uint8Array, type: string, name: string): 'image' | 'video' | null {
  if (b[0] === 0xff && b[1] === 0xd8) return 'image';
  if (b[0] === 0x89 && b[1] === 0x50) return 'image';
  if (b.length > 12 && String.fromCharCode(...b.slice(4, 8)) === 'ftyp') {
    const brand = String.fromCharCode(...b.slice(8, 12));
    return /^(heic|heix|mif1|msf1|avif)/.test(brand) ? 'image' : 'video';
  }
  if (b.length > 12 && String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP') return 'image';
  if (type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif|avif|gif)$/i.test(name)) return 'image';
  if (type.startsWith('video/') || /\.(mp4|m4v|mov)$/i.test(name)) return 'video';
  return null;
}

/** Without metadata: JPEG / PNG / MP4 / MOV cut losslessly; other photos re-encoded to JPEG q95. */
async function clean(src: { bytes: Uint8Array; type: string; name: string }, what: string): Promise<{ bytes: Uint8Array; ext: string; kind: 'image' | 'video' }> {
  const kind = sniff(src.bytes, src.type, src.name);
  if (!kind) throw new Error(`${what}: это не фото и не видео`);
  const fname = kind === 'video' ? (/\.mov$/i.test(src.name) ? 'file.mov' : 'file.mp4') : 'file.jpg';
  const ftype = kind === 'video' ? (fname.endsWith('.mov') ? 'video/quicktime' : 'video/mp4') : src.type || 'image/jpeg';
  try {
    const r = await cleanMedia(new File([src.bytes as BlobPart], fname, { type: ftype }));
    return { bytes: new Uint8Array(await r.blob.arrayBuffer()), ext: r.ext, kind: r.kind };
  } catch (e) {
    if (kind === 'image') {
      // HEIC / WebP / AVIF / a photo turned by EXIF: upright JPEG, sharp writes no metadata
      const out = await sharp(Buffer.from(src.bytes)).rotate().jpeg({ quality: 95 }).toBuffer();
      return { bytes: new Uint8Array(out), ext: 'jpg', kind: 'image' };
    }
    throw new Error(`${what}: видео не удалось очистить (${(e as Error).message}) — нужен MP4 или MOV`);
  }
}

const pad2 = (n: number) => String(n).padStart(2, '0');

async function put(sb: SupabaseClient, path: string, bytes: Uint8Array, ext: string) {
  const { error } = await sb.storage.from(BUCKET).upload(path, bytes, { contentType: (TYPES[ext] ?? TYPES.jpg).type, upsert: true });
  if (error) throw new Error(`хранилище: ${error.message}`);
}

async function removeFiles(sb: SupabaseClient, paths: string[]) {
  for (let i = 0; i < paths.length; i += 100) await sb.storage.from(BUCKET).remove(paths.slice(i, i + 100));
}

export async function createPost(sb: SupabaseClient, input: CreatePostInput): Promise<PostPublic> {
  if (!input.media?.length) throw new Error('media: нужен хотя бы один файл');
  if (input.media.length > MAX_MEDIA) throw new Error(`media: не больше ${MAX_MEDIA} файлов`);
  // download and clean everything first: nothing is stored if one file fails
  const files = [];
  for (let i = 0; i < input.media.length; i++) files.push(await clean(await load(sb, input.media[i], `media[${i}]`), `media[${i}]`));
  let cover: Awaited<ReturnType<typeof clean>> | null = null;
  if (input.cover && (input.cover.url || input.cover.data)) {
    cover = await clean(await load(sb, input.cover, 'cover'), 'cover');
    if (cover.kind !== 'image') throw new Error('cover: нужна картинка');
  }

  const token = randomBytes(18).toString('base64url');
  const { data: row, error } = await sb
    .from('account_posts')
    .insert({
      account: input.account,
      token,
      title: input.title?.trim() || null,
      caption: input.caption?.trim() || null,
      overlay: input.overlay?.trim() || null,
      music: input.music ?? [],
      via: input.via ?? 'api',
    })
    .select('*')
    .single<PostRow>();
  if (error || !row) throw new Error(error?.message ?? 'не удалось создать пост');

  const paths: string[] = [];
  try {
    for (let i = 0; i < files.length; i++) {
      const p = `posts/${row.id}/${pad2(i + 1)}.${files[i].ext}`;
      await put(sb, p, files[i].bytes, files[i].ext);
      paths.push(p);
    }
    let coverPath: string | null = null;
    if (cover) {
      coverPath = `posts/${row.id}/cover.${cover.ext}`;
      await put(sb, coverPath, cover.bytes, cover.ext);
      paths.push(coverPath);
    }
    const { data: done, error: e2 } = await sb
      .from('account_posts')
      .update({ files: paths.filter((p) => p !== coverPath), cover: coverPath })
      .eq('id', row.id)
      .select('*')
      .single<PostRow>();
    if (e2 || !done) throw new Error(e2?.message ?? 'не удалось сохранить файлы поста');
    // the raw uploads are not needed any more: the post has its own copies without metadata
    const used = [...input.media, ...(input.cover ? [input.cover] : [])]
      .map((m) => (m?.url ? uploadIdFromUrl(m.url) : null))
      .filter((x): x is string => !!x);
    await removeUploads(sb, used).catch(() => {});
    if (input.replace && done.title) {
      const { data: same } = await sb
        .from('account_posts')
        .select('id,title')
        .neq('id', done.id)
        .ilike('title', done.title.replace(/[\\%_]/g, (c) => '\\' + c))
        .returns<{ id: string; title: string | null }[]>();
      for (const old of same ?? []) await deletePost(sb, old.id).catch(() => {});
      return { ...toPublic(sb, done), replaced: (same ?? []).map((x) => x.id) };
    }
    return toPublic(sb, done);
  } catch (e) {
    await removeFiles(sb, paths).catch(() => {});
    await sb.from('account_posts').delete().eq('id', row.id);
    throw e;
  }
}

export async function listPosts(sb: SupabaseClient, account?: PostAccount | null): Promise<PostPublic[]> {
  let q = sb.from('account_posts').select('*').order('created_at', { ascending: true }).limit(200);
  if (account) q = q.eq('account', account);
  const { data, error } = await q.returns<PostRow[]>();
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => toPublic(sb, r));
}

export async function updatePost(
  sb: SupabaseClient,
  id: string,
  patch: { title?: string | null; caption?: string | null; overlay?: string | null; music?: string[]; account?: PostAccount }
): Promise<PostPublic | null> {
  const upd: Record<string, string | string[] | null> = {};
  for (const k of ['title', 'caption', 'overlay'] as const) if (k in patch) upd[k] = patch[k]?.trim() || null;
  if (patch.music) upd.music = patch.music;
  if (patch.account) upd.account = patch.account;
  if (!Object.keys(upd).length) throw new Error('нечего менять: title, caption, overlay, music, account');
  const { data, error } = await sb.from('account_posts').update(upd).eq('id', id).select('*').maybeSingle<PostRow>();
  if (error) throw new Error(error.message);
  return data ? toPublic(sb, data) : null;
}

export async function deletePost(sb: SupabaseClient, id: string): Promise<boolean> {
  const { data } = await sb.from('account_posts').select('id,files,cover').eq('id', id).maybeSingle<Pick<PostRow, 'id' | 'files' | 'cover'>>();
  if (!data) return false;
  await removeFiles(sb, [...data.files, ...(data.cover ? [data.cover] : [])]);
  await sb.from('account_posts').delete().eq('id', id);
  return true;
}

/** The post for the phone page /s/<token> (null: not a post or already published). */
export async function getPostShare(sb: SupabaseClient, token: string): Promise<SharePublic | null> {
  const { data } = await sb.from('account_posts').select('*').eq('token', token).maybeSingle<PostRow>();
  if (!data) return null;
  const p = toPublic(sb, data);
  return {
    token: p.token,
    kind: 'files',
    title: p.title || `Пост · ${p.account.toUpperCase()}`,
    caption: p.caption,
    overlay: p.overlay,
    music: p.music,
    location: null,
    items: p.items,
    cover: p.cover,
    expires_at: new Date(Date.now() + 365 * 86_400_000).toISOString(),
    plan: { account: p.account },
  };
}
