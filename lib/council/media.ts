// SamSpy — «Совет по сценам»: files (server only)
//
//   loadMedia()   a link or a data URL → bytes. Links: https, host in COUNCIL_ALLOWED_HOSTS (checked
//                 again at every redirect), ≤ 50 MB.
//   normImage()   any picture → JPEG, long side ≤ 1568 px
//   prepClip()    a video (or its part) → small MP4 for Gemini + evenly spaced JPEG frames
//   cropBoxes()   enlarged pieces (hands, faces) of the pictures: models miscount fingers on a wide shot
//
// Version history:
//   v0.1.0 (2026-12-25) — initial.

import { execFile } from 'child_process';
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';
import ffmpegPath from 'ffmpeg-static';
import sharp from 'sharp';
import { sniffVideo } from '@/lib/video';

const run = promisify(execFile);
const MAX_BYTES = 50 * 1024 * 1024;
export const MAX_SECONDS = 15;

export class CouncilError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const ownHost = () => {
  try {
    return new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').hostname;
  } catch {
    return '';
  }
};
export const allowedHosts = () =>
  [...(process.env.COUNCIL_ALLOWED_HOSTS || 'media.vidlab.ai,fal.media,oaiusercontent.com').split(','), ownHost()]
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);

function checkUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new CouncilError('неверная ссылка на файл');
  }
  if (u.protocol !== 'https:') throw new CouncilError('ссылка на файл: только https');
  const host = u.hostname.toLowerCase();
  const hosts = allowedHosts();
  if (!hosts.some((h) => host === h || host.endsWith('.' + h))) {
    throw new CouncilError(`домен ${host} не разрешён (можно: ${hosts.join(', ')}). Загрузи файл через council_upload.`, 403);
  }
  return u;
}

export async function loadMedia(src: string): Promise<Buffer> {
  const d = /^data:(?:image|video)\/[\w.+-]+;base64,([A-Za-z0-9+/=\s]+)$/.exec(src);
  if (d) return Buffer.from(d[1], 'base64');
  let u = checkUrl(src);
  for (let hop = 0; hop < 5; hop++) {
    const res = await fetch(u, { redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(60_000) }).catch((e) => {
      throw new CouncilError(`файл не скачался: ${(e as Error).message}`, 502);
    });
    if (res.status >= 300 && res.status < 400) {
      u = checkUrl(new URL(res.headers.get('location') ?? '', u).toString());
      continue;
    }
    if (!res.ok || !res.body) throw new CouncilError(`файл не скачался (HTTP ${res.status})`, 502);
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_BYTES) {
        await reader.cancel().catch(() => {});
        throw new CouncilError('файл больше 50 МБ', 413);
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  }
  throw new CouncilError('слишком много редиректов', 502);
}

export async function normImage(bytes: Buffer): Promise<Buffer> {
  try {
    return await sharp(bytes).rotate().resize(1568, 1568, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#fff' }).jpeg({ quality: 88 }).toBuffer();
  } catch {
    throw new CouncilError('это не картинка (нужен JPEG, PNG или WebP)');
  }
}

export interface Clip {
  mp4: Buffer;
  duration: number;
  frames: { t: number; jpg: Buffer }[];
}

export async function prepClip(bytes: Buffer, opts: { start?: number; end?: number; frames: number }): Promise<Clip> {
  if (!sniffVideo(bytes)) throw new CouncilError('это не видео MP4 / MOV / WebM');
  if (!ffmpegPath) throw new CouncilError('ffmpeg не найден на сервере', 500);
  const bin = ffmpegPath;
  const start = Number(opts.start ?? 0);
  const end = opts.end == null ? null : Number(opts.end);
  if (!Number.isFinite(start) || start < 0) throw new CouncilError('start — секунды ≥ 0');
  if (end != null && (!Number.isFinite(end) || end <= start)) throw new CouncilError('end должен быть больше start');
  if (end != null && end - start > MAX_SECONDS) throw new CouncilError(`сцена длиннее ${MAX_SECONDS} c — раздели её`);
  const dir = await mkdtemp(join(tmpdir(), 'council-'));
  const ff = async (args: string[], what: string) => {
    try {
      return await run(bin, ['-hide_banner', '-nostdin', '-y', ...args], { timeout: 90_000, maxBuffer: 8 * 1024 * 1024 });
    } catch (e) {
      const err = String((e as { stderr?: string }).stderr ?? (e as Error).message).trim().split('\n').pop();
      throw new CouncilError(`видео не прочиталось (${what}): ${err?.slice(0, 200)}`);
    }
  };
  try {
    const src = join(dir, 'in');
    const out = join(dir, 'out.mp4');
    await writeFile(src, bytes);
    // one second more than allowed, so a longer clip is noticed instead of being cut silently
    const len = end != null ? end - start : MAX_SECONDS + 1;
    await ff(
      ['-ss', String(start), '-i', src, '-t', String(len), '-map', '0:v:0', '-map', '0:a:0?', '-vf', "scale='if(gt(iw,ih),min(1280,iw),-2)':'if(gt(iw,ih),-2,min(1280,ih))',pad=ceil(iw/2)*2:ceil(ih/2)*2,format=yuv420p",
       '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-maxrate', '3M', '-bufsize', '6M', '-c:a', 'aac', '-b:a', '96k', '-map_metadata', '-1', '-movflags', '+faststart', out],
      'обрезка'
    );
    const { stderr } = await ff(['-i', out, '-map', '0:v:0', '-f', 'null', '-'], 'длина');
    const times = [...stderr.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)].pop();
    const duration = times ? +times[1] * 3600 + +times[2] * 60 + +times[3] : 0;
    if (duration <= 0) throw new CouncilError('в этом отрезке нет видео — проверь start / end');
    if (duration > MAX_SECONDS + 0.2) throw new CouncilError(`сцена длиннее ${MAX_SECONDS} c — задай start / end или раздели её`);
    const frames: Clip['frames'] = [];
    for (let i = 0; i < opts.frames; i++) {
      const t = opts.frames === 1 ? 0 : (Math.max(0, duration - 0.15) * i) / (opts.frames - 1);
      const f = join(dir, `f${i}.jpg`);
      await ff(['-ss', t.toFixed(3), '-i', out, '-frames:v', '1', '-q:v', '2', f], 'кадры');
      const jpg = await readFile(f).catch(() => null);
      if (jpg) frames.push({ t: Math.round(t * 100) / 100, jpg });
    }
    if (!frames.length) throw new CouncilError('из видео не достались кадры');
    return { mp4: await readFile(out), duration, frames };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export interface Box {
  image: number; // 1-based
  kind: string;
  box: [number, number, number, number]; // ymin, xmin, ymax, xmax, 0–1000
}

/** Enlarged pieces with a margin around; broken boxes are skipped. */
export async function cropBoxes(images: Buffer[], boxes: Box[], max: number): Promise<{ label: string; jpg: Buffer }[]> {
  const out: { label: string; jpg: Buffer }[] = [];
  // hands first, they break most often
  const sorted = [...boxes].sort((a, b) => Number(b.kind === 'hand') - Number(a.kind === 'hand'));
  for (const b of sorted) {
    if (out.length >= max) break;
    const img = images[b.image - 1];
    if (!img || !Array.isArray(b.box) || b.box.length !== 4 || !b.box.every((n) => Number.isFinite(n))) continue;
    const { width = 0, height = 0 } = await sharp(img).metadata();
    const [y0, x0, y1, x1] = b.box.map((n) => Math.max(0, Math.min(1000, n)) / 1000);
    if (y1 <= y0 || x1 <= x0) continue;
    const mx = (x1 - x0) * 0.3;
    const my = (y1 - y0) * 0.3;
    const left = Math.floor(Math.max(0, x0 - mx) * width);
    const top = Math.floor(Math.max(0, y0 - my) * height);
    const w = Math.min(width - left, Math.ceil((x1 - x0 + 2 * mx) * width));
    const h = Math.min(height - top, Math.ceil((y1 - y0 + 2 * my) * height));
    if (w < 12 || h < 12) continue;
    const jpg = await sharp(img).extract({ left, top, width: w, height: h }).resize(640, 640, { fit: 'inside', kernel: 'lanczos3' }).jpeg({ quality: 90 }).toBuffer();
    out.push({ label: `${b.kind} from NEW image ${b.image}`, jpg });
  }
  return out;
}
