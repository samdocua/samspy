// SamSpy — «Файлообмен» → «С iPhone на комп» (server only)
//
//   getInboxToken()   the key of the phone page /i/<token>; created on first use
//   rotateInbox()     «Сменить QR»: a new key, the old link stops working
//   checkInboxToken() is this the current key (phone page / its API)
//   receivePost()     an Instagram link from the phone → ScrapeCreators (1 credit) → every file of
//                     the post (video / photo / carousel) downloaded from Instagram's CDN into the
//                     bucket 'shares' under inbox/<id>/, caption and author kept
//   listInbox()       recent received posts with public file URLs (expired ones are removed)
//   deleteInboxPost() removes the files and the row
//   startGallery() / finishGallery()  «Из галереи»: the phone asks for signed upload links, uploads
//                     its files straight into the bucket (past Vercel's 4.5 MB body limit), then
//                     reports done; files are kept as they are (no metadata cleaning)
//   addInboxLink() / listInboxLinks() / deleteInboxLink()  «Просто ссылка»: any link or text from the
//                     phone, kept as is (nothing downloaded, no credits)
//
// Version history:
//   v0.1.0 (2026-11-29) — initial.
//   v0.1.1 (2026-11-29) — new Instagram share links instagram.com/share/<id> (what «Копировать
//                         ссылку» gives now) are resolved by their redirect to /reel|p/<code>.
//   v0.2.0 (2026-11-30) — «Просто ссылка» (table inbox_links).
//   v0.3.0 (2026-12-10) — «Из галереи» (inbox_posts.source = 'gallery', migration 034): up to 20
//                         files, 50 MB each (Supabase Free limit), named gallery_<date>_01.<ext>;
//                         .mov / .mp4 / .m4v / .webm count as video.

import { randomBytes } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { scPost } from '@/lib/scrape/sc';

const BUCKET = 'shares';
const IG_URL = /^https?:\/\/(?:www\.|m\.)?instagram\.com\/(?:[\w.]+\/)?(?:p|reel|reels|tv)\/([\w-]{5,})/i;
const IG_SHARE = /^https?:\/\/(?:www\.|m\.)?instagram\.com\/share\/(?:(?:p|reel|reels|tv)\/)?[\w-]{5,}/i;
const UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

/** instagram.com/share/<id> → the post link it redirects to (null if it does not). */
async function resolveShare(raw: string): Promise<string | null> {
  let url = raw.trim();
  for (let hop = 0; hop < 5; hop++) {
    const res = await fetch(url, { redirect: 'manual', headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10_000) }).catch(() => null);
    const loc = res?.headers.get('location');
    if (!loc) break;
    url = new URL(loc, url).toString();
    if (IG_URL.test(url)) return url;
  }
  // some answers come as a page with the canonical link instead of a redirect
  const res = await fetch(raw.trim(), { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (res && IG_URL.test(res.url)) return res.url;
  const html = res ? await res.text().catch(() => '') : '';
  const m = html.match(/instagram\.com\/(?:[\w.]+\/)?(?:p|reel|reels|tv)\/[\w-]{5,}/i);
  return m ? `https://www.${m[0]}` : null;
}

export interface InboxRow {
  id: string;
  source: 'instagram' | 'gallery';
  url: string;
  status: 'pending' | 'done' | 'error';
  error: string | null;
  owner: string | null;
  shortcode: string | null;
  caption: string | null;
  files: string[];
  created_at: string;
  expires_at: string;
}

export interface InboxFile {
  name: string; // owner_code_01.mp4
  url: string;
  kind: 'image' | 'video';
}

export interface InboxPost extends Omit<InboxRow, 'files'> {
  files: InboxFile[];
}

// --- the phone page key ------------------------------------------------------------------------

export async function getInboxToken(sb: SupabaseClient): Promise<string> {
  const { data } = await sb
    .from('phone_inboxes')
    .select('token')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle<{ token: string }>();
  if (data?.token) return data.token;
  return rotateInbox(sb);
}

export async function rotateInbox(sb: SupabaseClient): Promise<string> {
  const token = randomBytes(18).toString('base64url');
  const { error } = await sb.from('phone_inboxes').insert({ token });
  if (error) throw new Error(error.message);
  await sb.from('phone_inboxes').delete().neq('token', token);
  return token;
}

export async function checkInboxToken(sb: SupabaseClient, token: string): Promise<boolean> {
  if (!/^[\w-]{16,64}$/.test(token)) return false;
  const { data } = await sb.from('phone_inboxes').select('id').eq('token', token).maybeSingle();
  return !!data;
}

// --- receiving a post ------------------------------------------------------------------------

export function parseIgUrl(raw: string): { url: string; code: string } | null {
  const m = raw.trim().match(IG_URL);
  if (!m) return null;
  return { url: `https://www.instagram.com/p/${m[1]}/`, code: m[1] };
}

const safe = (s: string) => s.replace(/[^\w.-]+/g, '_').slice(0, 40);

async function download(url: string): Promise<{ buf: ArrayBuffer; type: string }> {
  let last = '';
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(90_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return { buf: await res.arrayBuffer(), type: res.headers.get('content-type') ?? '' };
    } catch (e) {
      last = (e as Error).message;
      await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
    }
  }
  throw new Error(`не скачалось с Instagram: ${last}`);
}

/** Inserts the row, downloads the post, returns the finished row (status done | error). */
export async function receivePost(sb: SupabaseClient, rawUrl: string): Promise<InboxRow> {
  let link = rawUrl.replace(/\s+/g, '');
  let parsed = parseIgUrl(link);
  if (!parsed && IG_SHARE.test(link)) {
    const real = await resolveShare(link);
    if (real) parsed = parseIgUrl(real);
    // Instagram did not redirect (e.g. sent the server to the login page) — ScrapeCreators gets
    // the share link itself; the real code comes back with the post
    else parsed = { url: link.split('?')[0], code: link.split('?')[0].split('/').filter(Boolean).pop() ?? 'share' };
  }
  if (!parsed) throw new Error('Это не ссылка на пост или Reels в Instagram.');
  await cleanupInbox(sb).catch(() => {});
  const { data: row, error } = await sb
    .from('inbox_posts')
    .insert({ url: parsed.url, shortcode: parsed.code })
    .select('*')
    .single<InboxRow>();
  if (error || !row) throw new Error(error?.message ?? 'не удалось сохранить ссылку');

  try {
    const post = await scPost(parsed.url);
    const media: { url: string; video: boolean }[] =
      post.type === 'Sidecar' && post.childPosts?.length
        ? post.childPosts
            .map((c) => ({ url: (c.type === 'Video' ? c.videoUrl : c.displayUrl) ?? '', video: c.type === 'Video' && !!c.videoUrl }))
            .filter((m) => m.url)
        : post.type === 'Video' && post.videoUrl
          ? [{ url: post.videoUrl, video: true }]
          : post.displayUrl
            ? [{ url: post.displayUrl, video: false }]
            : [];
    if (!media.length) throw new Error('в посте не нашлось файлов (приватный аккаунт или удалён?)');

    const files: string[] = [];
    for (let i = 0; i < media.length; i++) {
      const { buf, type } = await download(media[i].url);
      const video = media[i].video || type.startsWith('video/');
      const ext = video ? 'mp4' : type.includes('png') ? 'png' : 'jpg';
      const path = `inbox/${row.id}/${String(i + 1).padStart(2, '0')}.${ext}`;
      const up = await sb.storage.from(BUCKET).upload(path, buf, {
        contentType: video ? 'video/mp4' : ext === 'png' ? 'image/png' : 'image/jpeg',
        upsert: true,
      });
      if (up.error) throw new Error(`хранилище: ${up.error.message}`);
      files.push(path);
    }
    const done = {
      status: 'done' as const,
      owner: post.ownerUsername ?? null,
      shortcode: post.shortCode ?? parsed.code,
      caption: post.caption || null,
      files,
    };
    await sb.from('inbox_posts').update(done).eq('id', row.id);
    return { ...row, ...done };
  } catch (e) {
    const msg = (e as Error).message.replace(/^ScrapeCreators [^:]+: /, '').slice(0, 300);
    await sb.from('inbox_posts').update({ status: 'error', error: msg }).eq('id', row.id);
    return { ...row, status: 'error', error: msg };
  }
}

// --- list / delete ---------------------------------------------------------------------------

async function removeRows(sb: SupabaseClient, rows: Pick<InboxRow, 'id' | 'files'>[]) {
  const paths = rows.flatMap((r) => r.files);
  for (let i = 0; i < paths.length; i += 100) await sb.storage.from(BUCKET).remove(paths.slice(i, i + 100));
  if (rows.length) await sb.from('inbox_posts').delete().in('id', rows.map((r) => r.id));
}

export async function cleanupInbox(sb: SupabaseClient) {
  const { data } = await sb
    .from('inbox_posts')
    .select('id,files')
    .lt('expires_at', new Date().toISOString())
    .limit(200)
    .returns<Pick<InboxRow, 'id' | 'files'>[]>();
  if (data?.length) await removeRows(sb, data);
}

const VIDEO_EXT = /^(mp4|mov|m4v|webm|3gp)$/i;

export function toPublic(sb: SupabaseClient, r: InboxRow): InboxPost {
  const base =
    r.source === 'gallery'
      ? `gallery_${r.created_at.slice(0, 16).replace(/[-:]/g, '').replace('T', '_')}`
      : safe([r.owner, r.shortcode].filter(Boolean).join('_') || 'instagram');
  return {
    ...r,
    files: r.files.map((path, i) => {
      const ext = path.split('.').pop() ?? 'jpg';
      return {
        name: r.files.length > 1 ? `${base}_${String(i + 1).padStart(2, '0')}.${ext}` : `${base}.${ext}`,
        url: sb.storage.from(BUCKET).getPublicUrl(path).data.publicUrl,
        kind: VIDEO_EXT.test(ext) ? 'video' : 'image',
      };
    }),
  };
}

export async function listInbox(sb: SupabaseClient, limit = 40): Promise<InboxPost[]> {
  await cleanupInbox(sb).catch(() => {});
  const { data, error } = await sb
    .from('inbox_posts')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit)
    .returns<InboxRow[]>();
  if (error) throw new Error(error.message);
  // a download never takes that long — the function died; an upload from the phone gets longer
  const stale = (r: InboxRow) => Date.now() - (r.source === 'gallery' ? 30 : 6) * 60_000;
  return (data ?? []).map((r) =>
    toPublic(
      sb,
      r.status === 'pending' && new Date(r.created_at).getTime() < stale(r)
        ? { ...r, status: 'error', error: r.source === 'gallery' ? 'не догрузилось с телефона, отправь ещё раз' : 'не докачалось, отправь ссылку ещё раз' }
        : r
    )
  );
}

export async function deleteInboxPost(sb: SupabaseClient, id: string): Promise<void> {
  const { data } = await sb.from('inbox_posts').select('id,files').eq('id', id).maybeSingle<Pick<InboxRow, 'id' | 'files'>>();
  if (data) await removeRows(sb, [data]);
}

// --- «Из галереи» -----------------------------------------------------------------------------

export const GALLERY_MAX_FILES = 20;
export const GALLERY_MAX_BYTES = 50 * 1024 * 1024;

export interface GalleryFileIn {
  name: string;
  type: string;
  size: number;
}

export interface GalleryUpload {
  path: string;
  signedUrl: string;
}

function extOf(f: GalleryFileIn): string {
  const fromName = f.name.split('.').pop()?.toLowerCase() ?? '';
  if (/^[a-z0-9]{2,5}$/.test(fromName) && fromName !== f.name.toLowerCase()) return fromName === 'jpeg' ? 'jpg' : fromName;
  const t = f.type.toLowerCase();
  if (t.includes('quicktime')) return 'mov';
  if (t.startsWith('video/')) return t.split('/')[1].replace(/[^a-z0-9]/g, '') || 'mp4';
  if (t.includes('png')) return 'png';
  if (t.includes('heic')) return 'heic';
  if (t.includes('webp')) return 'webp';
  return 'jpg';
}

/** A pending gallery post with one signed upload link per file. */
export async function startGallery(sb: SupabaseClient, files: GalleryFileIn[]): Promise<{ id: string; uploads: GalleryUpload[] }> {
  if (!Array.isArray(files) || !files.length) throw new Error('Не выбрано ни одного файла.');
  if (files.length > GALLERY_MAX_FILES) throw new Error(`За раз — до ${GALLERY_MAX_FILES} файлов.`);
  const big = files.filter((f) => !(f.size > 0) || f.size > GALLERY_MAX_BYTES);
  if (big.length) throw new Error(`Больше 50 МБ: ${big.map((f) => f.name).join(', ')}`);
  await cleanupInbox(sb).catch(() => {});
  const { data: row, error } = await sb
    .from('inbox_posts')
    .insert({ url: 'gallery', source: 'gallery', shortcode: null })
    .select('id')
    .single<{ id: string }>();
  if (error || !row) throw new Error(error?.message ?? 'не удалось начать загрузку');
  const uploads: GalleryUpload[] = [];
  for (let i = 0; i < files.length; i++) {
    const path = `inbox/${row.id}/${String(i + 1).padStart(2, '0')}.${extOf(files[i])}`;
    const { data, error: e } = await sb.storage.from(BUCKET).createSignedUploadUrl(path, { upsert: true });
    if (e || !data) {
      await sb.from('inbox_posts').delete().eq('id', row.id);
      throw new Error(`хранилище: ${e?.message ?? 'нет ссылки'}`);
    }
    uploads.push({ path, signedUrl: data.signedUrl });
  }
  await sb.from('inbox_posts').update({ files: uploads.map((u) => u.path) }).eq('id', row.id);
  return { id: row.id, uploads };
}

/** The phone finished: keep the files that actually arrived; none → error. */
export async function finishGallery(sb: SupabaseClient, id: string): Promise<{ files: number; missing: number }> {
  const { data: row } = await sb
    .from('inbox_posts')
    .select('id,files,source,status')
    .eq('id', id)
    .maybeSingle<Pick<InboxRow, 'id' | 'files' | 'source' | 'status'>>();
  if (!row || row.source !== 'gallery') throw new Error('загрузка не найдена');
  const { data: listed } = await sb.storage.from(BUCKET).list(`inbox/${id}`, { limit: 100 });
  const have = new Set((listed ?? []).map((o) => `inbox/${id}/${o.name}`));
  const files = row.files.filter((p) => have.has(p));
  const missing = row.files.length - files.length;
  if (!files.length) {
    await sb.from('inbox_posts').update({ status: 'error', error: 'файлы не загрузились', files: [] }).eq('id', id);
  } else {
    await sb
      .from('inbox_posts')
      .update({ status: 'done', files, error: missing ? `не загрузилось файлов: ${missing}` : null })
      .eq('id', id);
  }
  return { files: files.length, missing };
}

// --- «Просто ссылка» -------------------------------------------------------------------------

export interface InboxLink {
  id: string;
  text: string;
  created_at: string;
}

export async function addInboxLink(sb: SupabaseClient, raw: string): Promise<InboxLink> {
  const text = raw.trim().slice(0, 2000);
  if (!text) throw new Error('Пусто — вставь ссылку или текст.');
  const { data, error } = await sb.from('inbox_links').insert({ text }).select('id,text,created_at').single<InboxLink>();
  if (error || !data) throw new Error(error?.message ?? 'не удалось сохранить');
  return data;
}

export async function listInboxLinks(sb: SupabaseClient, limit = 30): Promise<InboxLink[]> {
  await sb.from('inbox_links').delete().lt('expires_at', new Date().toISOString());
  const { data, error } = await sb
    .from('inbox_links')
    .select('id,text,created_at')
    .order('created_at', { ascending: false })
    .limit(limit)
    .returns<InboxLink[]>();
  if (error) throw new Error(error.message);
  return data ?? [];
}

export async function deleteInboxLink(sb: SupabaseClient, id: string): Promise<void> {
  await sb.from('inbox_links').delete().eq('id', id);
}
