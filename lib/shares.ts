// SamSpy — files shared by a link to the phone (server only)
//   «На телефон» in «Слайды» (kind 'slides') and the «Файлообмен» tab (kind 'files')
//
//   createShare()  new token + signed upload URLs (the browser uploads the files straight to the
//                  public bucket 'shares' — no 4.5 MB Vercel body limit); expired shares are
//                  cleaned up on the way
//   getShare()     the share of a token with public file URLs (null if missing / expired)
//   listShares()   recent shares of a kind (the list in «Файлообмен»)
//   deleteShare()  removes the files and the row
//
// The page /s/<token> needs no password — the long random token is the key.
//
// Version history:
//   v0.1.0 (2026-11-26) — initial.
//   v0.2.0 (2026-11-27) — caption of the post (copied on the phone page).
//   v0.3.0 (2026-11-29) — «Файлообмен»: any mix of photos (jpg / png) and videos (mp4 / mov),
//                         a separate cover image, kind 'slides' | 'files', listShares().
//   v0.4.0 (2026-12-03) — overlay: «Текст на видео / фото», apart from the caption.
//   v0.5.0 (2026-12-03) — account → a random famous place of its city (location) for «Add location».
//   v0.6.0 (2026-12-17) — getShare falls back to a post of «План» (lib/posts.ts): same phone page.

import { randomBytes } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getPostShare } from '@/lib/posts';
import { pickPlace, type PickedPlace } from '@/lib/locations';

const BUCKET = 'shares';
export const SHARE_DAYS = 7;
const MAX_FILES = 20;

export type ShareKind = 'slides' | 'files';
export type ShareExt = 'jpg' | 'png' | 'mp4' | 'mov';
const EXTS: ShareExt[] = ['jpg', 'png', 'mp4', 'mov'];

export const extType = (ext: string) =>
  ext === 'png' ? 'image/png' : ext === 'mp4' ? 'video/mp4' : ext === 'mov' ? 'video/quicktime' : 'image/jpeg';
const extKind = (ext: string): 'image' | 'video' => (ext === 'mp4' || ext === 'mov' ? 'video' : 'image');

export interface ShareRow {
  id: string;
  token: string;
  title: string | null;
  caption: string | null;
  overlay: string | null;
  location: PickedPlace | null;
  files: string[];
  cover: string | null;
  kind: ShareKind;
  created_at: string;
  expires_at: string;
}

export interface ShareItem {
  name: string;
  url: string;
  type: string; // MIME
  kind: 'image' | 'video';
}

export interface SharePublic {
  token: string;
  kind: ShareKind;
  title: string | null;
  caption: string | null;
  overlay: string | null;
  location: PickedPlace | null;
  items: ShareItem[];
  cover: ShareItem | null;
  expires_at: string;
  /** a post of «План» (lib/posts.ts): no expiry, no «Удалить» on the phone */
  plan?: { account: string };
  /** «Рекомендованная музыка» of a «План» post */
  music?: string[];
}

export interface ShareListItem {
  token: string;
  title: string | null;
  caption: string | null;
  overlay: string | null;
  photos: number;
  videos: number;
  cover: boolean;
  created_at: string;
  expires_at: string;
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const pathsOf = (r: Pick<ShareRow, 'files' | 'cover'>) => [...r.files, ...(r.cover ? [r.cover] : [])];

async function removeFiles(sb: SupabaseClient, rows: Pick<ShareRow, 'files' | 'cover'>[]) {
  const paths = rows.flatMap(pathsOf);
  for (let i = 0; i < paths.length; i += 100) await sb.storage.from(BUCKET).remove(paths.slice(i, i + 100));
}

/** Deletes expired shares with their files. */
export async function cleanupShares(sb: SupabaseClient) {
  const { data } = await sb
    .from('slide_shares')
    .select('id,files,cover')
    .lt('expires_at', new Date().toISOString())
    .limit(200)
    .returns<Pick<ShareRow, 'id' | 'files' | 'cover'>[]>();
  if (!data?.length) return;
  await removeFiles(sb, data);
  await sb.from('slide_shares').delete().in('id', data.map((r) => r.id));
}

export interface CreateShareInput {
  title: string | null;
  caption?: string | null;
  overlay?: string | null;
  /** the account it is for (i0001 …): a place of its city goes with it */
  account?: string | null;
  kind?: ShareKind;
  /** extension of every file, in order (slides: count JPEGs instead) */
  exts?: string[];
  count?: number;
  /** a separate cover image: 'jpg' | 'png' */
  cover?: string | null;
}

export async function createShare(
  sb: SupabaseClient,
  input: CreateShareInput
): Promise<{ token: string; uploads: { path: string; url: string; type: string }[]; cover: { path: string; url: string; type: string } | null; expires_at: string }> {
  const exts: ShareExt[] = (input.exts?.length ? input.exts : Array.from({ length: Math.round(input.count ?? 0) }, () => 'jpg')).map((e) =>
    EXTS.includes(e as ShareExt) ? (e as ShareExt) : 'jpg'
  );
  if (!exts.length) throw new Error('Нет файлов.');
  if (exts.length > MAX_FILES) throw new Error(`Не больше ${MAX_FILES} файлов за раз.`);
  await cleanupShares(sb).catch(() => {});
  const token = randomBytes(18).toString('base64url');
  const kind: ShareKind = input.kind === 'files' ? 'files' : 'slides';
  const files = exts.map((e, i) => (kind === 'slides' ? `${token}/slide-${pad2(i + 1)}.${e}` : `${token}/${pad2(i + 1)}.${e}`));
  const sign = async (path: string) => {
    const { data, error } = await sb.storage.from(BUCKET).createSignedUploadUrl(path);
    if (error || !data) throw new Error(`Хранилище: ${error?.message ?? 'нет ссылки для загрузки'}`);
    return { path, url: data.signedUrl, type: extType(path.split('.').pop() ?? 'jpg') };
  };
  const uploads = await Promise.all(files.map(sign));
  const coverExt = input.cover === 'png' ? 'png' : input.cover ? 'jpg' : null;
  const coverPath = coverExt ? `${token}/cover.${coverExt}` : null;
  const cover = coverPath ? await sign(coverPath) : null;
  const expires_at = new Date(Date.now() + SHARE_DAYS * 86_400_000).toISOString();
  const { error } = await sb.from('slide_shares').insert({
    token,
    kind,
    title: input.title?.slice(0, 120) || null,
    caption: input.caption?.trim().slice(0, 2200) || null, // Instagram's caption limit
    overlay: input.overlay?.trim().slice(0, 2200) || null,
    location: pickPlace(input.account),
    files,
    cover: coverPath,
    expires_at,
  });
  if (error) throw new Error(error.message);
  return { token, uploads, cover, expires_at };
}

function item(sb: SupabaseClient, path: string): ShareItem {
  const ext = path.split('.').pop() ?? 'jpg';
  return {
    name: path.split('/').pop() ?? path,
    url: sb.storage.from(BUCKET).getPublicUrl(path).data.publicUrl,
    type: extType(ext),
    kind: extKind(ext),
  };
}

export async function getShare(sb: SupabaseClient, token: string): Promise<SharePublic | null> {
  if (!/^[\w-]{16,64}$/.test(token)) return null;
  const { data } = await sb.from('slide_shares').select('*').eq('token', token).maybeSingle<ShareRow>();
  if (!data) return getPostShare(sb, token); // a post of «План»
  if (new Date(data.expires_at).getTime() < Date.now()) {
    await removeFiles(sb, [data]);
    await sb.from('slide_shares').delete().eq('id', data.id);
    return null;
  }
  return {
    token: data.token,
    kind: data.kind === 'files' ? 'files' : 'slides',
    title: data.title,
    caption: data.caption ?? null,
    overlay: data.overlay ?? null,
    location: data.location ?? null,
    expires_at: data.expires_at,
    items: data.files.map((p) => item(sb, p)),
    cover: data.cover ? item(sb, data.cover) : null,
  };
}

export async function listShares(sb: SupabaseClient, kind: ShareKind, limit = 30): Promise<ShareListItem[]> {
  const { data, error } = await sb
    .from('slide_shares')
    .select('token,title,caption,overlay,files,cover,created_at,expires_at')
    .eq('kind', kind)
    .gt('expires_at', new Date().toISOString())
    .order('created_at', { ascending: false })
    .limit(limit)
    .returns<Pick<ShareRow, 'token' | 'title' | 'caption' | 'overlay' | 'files' | 'cover' | 'created_at' | 'expires_at'>[]>();
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => {
    const videos = r.files.filter((f) => extKind(f.split('.').pop() ?? '') === 'video').length;
    return {
      token: r.token,
      title: r.title,
      caption: r.caption,
      overlay: r.overlay,
      photos: r.files.length - videos,
      videos,
      cover: !!r.cover,
      created_at: r.created_at,
      expires_at: r.expires_at,
    };
  });
}

export async function deleteShare(sb: SupabaseClient, token: string): Promise<boolean> {
  if (!/^[\w-]{16,64}$/.test(token)) return false;
  const { data } = await sb
    .from('slide_shares')
    .select('id,files,cover')
    .eq('token', token)
    .maybeSingle<Pick<ShareRow, 'id' | 'files' | 'cover'>>();
  if (!data) return false;
  await removeFiles(sb, [data]);
  await sb.from('slide_shares').delete().eq('id', data.id);
  return true;
}
