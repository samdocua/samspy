// SamSpy — own file intake for the API (server only): direct uploads into SamSpy's storage
//
// Vercel limits a request body to ~4.5 MB, so big files (videos, covers) do not go through the API.
// POST /api/uploads gives a signed upload link of Supabase Storage (bucket 'shares', path
// uploads/<id>/<name>): the client PUTs the file there directly, then passes file_url to
// POST /api/posts (media[].url, cover.url) or POST /api/video/analyze. No third-party services.
//
//   createUpload(sb, { filename, content_type, size }) → { id, upload_url, headers, file_url, … }
//   getUpload(sb, id)            → { uploaded, size, … } (the object in the storage, if it is there)
//   uploadIdFromUrl(url)         → the id when the link is one of ours (uploads/<id>/…), else null
//   downloadUpload(sb, url)      → the file bytes straight from the storage (no public fetch)
//   removeUploads(sb, ids)       → deletes the files (after the post took its own cleaned copy)
//   cleanupUploads(sb)           → deletes uploads older than UPLOAD_DAYS (30) that no post used
//
// The signed link lives 2 hours (fixed by Supabase). The file under file_url lives until a post
// takes it (the post keeps its own copy without metadata, deleted with the post) or 30 days.
//
// Version history:
//   v0.1.0 (2026-12-29) — initial.

import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';

const BUCKET = 'shares';
export const UPLOAD_MAX_BYTES = 50 * 1024 * 1024; // Supabase Free: 50 MB per file
export const UPLOAD_LINK_SECONDS = 2 * 60 * 60; // Supabase signed upload links: 2 h
export const UPLOAD_DAYS = 30;
export const UPLOAD_TYPES: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
};

export interface UploadIn {
  filename?: unknown;
  content_type?: unknown;
  size?: unknown;
}

export interface UploadOut {
  id: string;
  upload_url: string;
  method: 'PUT';
  headers: Record<string, string>;
  file_url: string;
  expires_in: number;
  file_expires_at: string;
  max_bytes: number;
}

export class UploadError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

function safeName(name: string, ext: string): string {
  const base = name
    .replace(/\.[A-Za-z0-9]{1,5}$/, '')
    .normalize('NFKD')
    .replace(/[^\w.-]+/g, '_')
    .replace(/^[_.-]+|[_.-]+$/g, '')
    .slice(0, 80);
  return `${base || 'file'}.${ext}`;
}

export async function createUpload(sb: SupabaseClient, input: UploadIn): Promise<UploadOut> {
  const type = String(input.content_type ?? '').toLowerCase().trim();
  const ext = UPLOAD_TYPES[type];
  if (!ext) throw new UploadError(`content_type: ${Object.keys(UPLOAD_TYPES).join(' | ')}`);
  const size = Number(input.size);
  if (input.size != null && (!Number.isFinite(size) || size <= 0)) throw new UploadError('size: размер файла в байтах');
  if (Number.isFinite(size) && size > UPLOAD_MAX_BYTES) throw new UploadError('Файл больше 50 МБ', 413);
  await cleanupUploads(sb).catch(() => {});

  const id = randomUUID();
  const name = safeName(String(input.filename ?? 'file'), ext);
  const path = `uploads/${id}/${name}`;
  const { data, error } = await sb.storage.from(BUCKET).createSignedUploadUrl(path);
  if (error || !data) throw new UploadError(`Хранилище: ${error?.message ?? 'нет ссылки для загрузки'}`, 502);
  const now = Date.now();
  const { error: e2 } = await sb.from('api_uploads').insert({
    id,
    path,
    filename: String(input.filename ?? '').slice(0, 200) || null,
    content_type: type,
    size: Number.isFinite(size) ? Math.round(size) : null,
  });
  if (e2) throw new UploadError(e2.message, 500);
  return {
    id,
    upload_url: data.signedUrl,
    method: 'PUT',
    headers: { 'Content-Type': type },
    file_url: sb.storage.from(BUCKET).getPublicUrl(path).data.publicUrl,
    expires_in: UPLOAD_LINK_SECONDS,
    file_expires_at: new Date(now + UPLOAD_DAYS * 86_400_000).toISOString(),
    max_bytes: UPLOAD_MAX_BYTES,
  };
}

interface UploadRow {
  id: string;
  path: string;
  filename: string | null;
  content_type: string;
  size: number | null;
  created_at: string;
  used_at: string | null;
}

export async function getUpload(sb: SupabaseClient, id: string) {
  const { data: row } = await sb.from('api_uploads').select('*').eq('id', id).maybeSingle<UploadRow>();
  if (!row) return null;
  const dir = row.path.split('/').slice(0, -1).join('/');
  const file = row.path.split('/').pop() ?? '';
  const { data: list } = await sb.storage.from(BUCKET).list(dir, { limit: 10 });
  const obj = (list ?? []).find((o) => o.name === file);
  const meta = (obj?.metadata ?? {}) as { size?: number; mimetype?: string };
  return {
    id: row.id,
    uploaded: !!obj,
    size: obj ? (meta.size ?? null) : null,
    content_type: obj ? (meta.mimetype ?? row.content_type) : row.content_type,
    expected_size: row.size,
    file_url: sb.storage.from(BUCKET).getPublicUrl(row.path).data.publicUrl,
    created_at: row.created_at,
    file_expires_at: new Date(Date.parse(row.created_at) + UPLOAD_DAYS * 86_400_000).toISOString(),
    used: !!row.used_at,
  };
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const OURS = new RegExp(`/storage/v1/object/public/${BUCKET}/uploads/(${UUID})/[^/?#]+$`, 'i');

/** The upload id when `url` is a file_url of ours, else null. */
export function uploadIdFromUrl(url: string): string | null {
  try {
    const u = new URL(url);
    const own = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://invalid.local');
    if (u.host !== own.host) return null;
    return OURS.exec(u.pathname)?.[1]?.toLowerCase() ?? null;
  } catch {
    return null;
  }
}

/** The bytes of one of our uploads, straight from the storage. */
export async function downloadUpload(sb: SupabaseClient, url: string, what: string): Promise<{ bytes: Uint8Array; type: string; name: string }> {
  const id = uploadIdFromUrl(url);
  if (!id) throw new Error(`${what}: не наша ссылка`);
  const path = decodeURIComponent(new URL(url).pathname.split(`/public/${BUCKET}/`)[1] ?? '');
  const { data, error } = await sb.storage.from(BUCKET).download(path);
  if (error || !data) throw new Error(`${what}: файл не найден в хранилище — он загружен (PUT на upload_url)?`);
  if (data.size > UPLOAD_MAX_BYTES) throw new Error(`${what}: больше 50 МБ`);
  return { bytes: new Uint8Array(await data.arrayBuffer()), type: data.type || '', name: path.split('/').pop() || what };
}

/** Deletes the files of these uploads (the post keeps its own cleaned copy). */
export async function removeUploads(sb: SupabaseClient, ids: string[]) {
  if (!ids.length) return;
  const { data } = await sb.from('api_uploads').select('id,path').in('id', ids).returns<Pick<UploadRow, 'id' | 'path'>[]>();
  const paths = (data ?? []).map((r) => r.path);
  if (paths.length) await sb.storage.from(BUCKET).remove(paths);
  await sb.from('api_uploads').update({ used_at: new Date().toISOString(), deleted_at: new Date().toISOString() }).in('id', ids);
}

/** Uploads older than UPLOAD_DAYS: files deleted (a few at a time, called on every new upload). */
export async function cleanupUploads(sb: SupabaseClient) {
  const { data } = await sb
    .from('api_uploads')
    .select('id,path')
    .is('deleted_at', null)
    .lt('created_at', new Date(Date.now() - UPLOAD_DAYS * 86_400_000).toISOString())
    .limit(50)
    .returns<Pick<UploadRow, 'id' | 'path'>[]>();
  if (!data?.length) return;
  await sb.storage.from(BUCKET).remove(data.map((r) => r.path));
  await sb.from('api_uploads').update({ deleted_at: new Date().toISOString() }).in('id', data.map((r) => r.id));
}
