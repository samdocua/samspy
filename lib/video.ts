// SamSpy — «Разбор видео»: Gemini watches 1–2 videos whole (frames at a chosen fps + sound) and
// answers a question — a second-by-second breakdown of a reference reel, or a comparison of the
// reference with our AI take. Server only; used by POST /api/video/analyze.
//
//   analyzeVideo(input)  -> { model, answer, truncated, videos: [{ label, duration, fps, bytes, … }],
//                             usage, cost_usd }
//
// Videos come only by link (Vercel takes request bodies up to ~4.5 MB):
//   - https only, host in VIDEO_ALLOWED_HOSTS (default media.vidlab.ai + this project's Supabase);
//     redirects are followed by hand, the host is checked again at every hop;
//   - ≤ 50 MB each; the content must be MP4 / MOV / WebM (checked by its bytes, not the name);
//   - the duration is read from the file (MP4/MOV mvhd, WebM Segment Info) for the limits:
//     ≤ 60 s analysed per video, ≤ 1000 frames per request in total (seconds × fps).
// Gemini (generateContent, the paid GEMINI_API_KEY; model VIDEO_GEMINI_MODEL, default
// gemini-3.8-flash): each video part carries video_metadata { fps, start_offset, end_offset }
// («static» processing, never «agentic»); its label goes right before it. Videos under ~18 MB in
// total go inline, bigger ones through the Files API (upload → wait for ACTIVE → answer → the file
// is deleted in `finally`, also on errors). Sound stays on. Thinking is left on: `max_tokens`
// (≤ 8000) caps the answer, thinking gets +12000 on top. A refusal or error of Gemini comes back
// as its own text; fps is never lowered silently.
// Privacy: videos, questions and answers are never stored or logged — only the call itself (model,
// seconds, frames, tokens, cost, time) goes to table video_calls (migration 038).
//
// Version history:
//   v0.1.0 (2026-12-23) — initial.

export const VIDEO_MODEL = process.env.VIDEO_GEMINI_MODEL || 'gemini-3.8-flash';
export const ALLOWED_HOSTS = (process.env.VIDEO_ALLOWED_HOSTS || 'media.vidlab.ai,dzslkzeztpowmpghtyww.supabase.co')
  .split(',')
  .map((h) => h.trim().toLowerCase())
  .filter(Boolean);
export const LIMITS = {
  videos: 2,
  bytes_per_video: 50 * 1024 * 1024,
  seconds_per_video: 60,
  frames_per_request: 1000,
  fps: { min: 1, max: 24, default: 12 },
  max_tokens: 8000,
};
const INLINE_MAX = 18 * 1024 * 1024; // total request ≤ 20 MB → base64 grows ×4/3
const THINKING_EXTRA = 12000;
const API = 'https://generativelanguage.googleapis.com';

export class VideoError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export interface VideoIn {
  label: string;
  url: string;
  start?: number;
  end?: number;
}
export interface AnalyzeInput {
  videos: VideoIn[];
  fps?: number;
  question: string;
  system?: string;
  context?: string;
  model?: string;
  max_tokens?: number;
  json?: boolean;
}
export interface VideoInfo {
  label: string;
  duration: number | null; // of the whole file, s
  start: number;
  end: number;
  fps: number;
  frames: number;
  bytes: number;
  mime: string;
}
export interface AnalyzeOutput {
  model: string;
  answer: string;
  truncated: boolean;
  videos: VideoInfo[];
  usage: {
    input_tokens: number;
    output_tokens: number; // thinking included
    thinking_tokens: number;
    input_by_modality?: { modality: string; tokens: number }[];
  };
  transport: 'inline' | 'files_api';
  cost_usd: number | null;
}

// USD per 1M tokens [input, output] (thinking is billed as output). Gemini 3.8 Flash at its
// standard price — until 31 Dec 2026 Google bills half of it.
const PRICES: [RegExp, number, number][] = [
  [/gemini-3\.[1-8]-flash-lite/, 0.3, 1.5],
  [/gemini-3\.[5-8]-flash/, 1.5, 7.5],
  [/gemini-4-(argon|carbon)/, 4, 20],
];
function costOf(model: string, inp: number, out: number): number | null {
  const p = PRICES.find(([re]) => re.test(model));
  return p ? Math.round(((inp * p[1] + out * p[2]) / 1e6) * 1e6) / 1e6 : null;
}

// ---------------------------------------------------------------------------------------------
// download

function checkUrl(raw: string, what: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new VideoError(`${what}: неверная ссылка`);
  }
  if (u.protocol !== 'https:') throw new VideoError(`${what}: только https`);
  const host = u.hostname.toLowerCase();
  if (!ALLOWED_HOSTS.some((h) => host === h || host.endsWith('.' + h))) {
    throw new VideoError(`${what}: домен ${host} не разрешён (можно: ${ALLOWED_HOSTS.join(', ')})`, 403);
  }
  return u;
}

async function download(raw: string, what: string): Promise<Uint8Array> {
  let u = checkUrl(raw, what);
  for (let hop = 0; hop < 6; hop++) {
    let res: Response;
    try {
      res = await fetch(u, { redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(90_000) });
    } catch (e) {
      throw new VideoError(`${what}: ссылка не открылась (${(e as Error).message})`, 502);
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) throw new VideoError(`${what}: редирект без адреса`, 502);
      u = checkUrl(new URL(loc, u).toString(), `${what} (после редиректа)`);
      continue;
    }
    if (!res.ok || !res.body) throw new VideoError(`${what}: ссылка не открылась (HTTP ${res.status})`, 502);
    const len = Number(res.headers.get('content-length') ?? 0);
    if (len > LIMITS.bytes_per_video) throw new VideoError(`${what}: файл больше 50 МБ`, 413);
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > LIMITS.bytes_per_video) {
        await reader.cancel().catch(() => {});
        throw new VideoError(`${what}: файл больше 50 МБ`, 413);
      }
      chunks.push(value);
    }
    const out = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) (out.set(c, o), (o += c.length));
    return out;
  }
  throw new VideoError(`${what}: слишком много редиректов`, 502);
}

// ---------------------------------------------------------------------------------------------
// format and duration

const ascii = (b: Uint8Array, o: number, n: number) => String.fromCharCode(...b.subarray(o, o + n));
const u32 = (b: Uint8Array, o: number) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];

export function sniffVideo(b: Uint8Array): 'video/mp4' | 'video/quicktime' | 'video/webm' | null {
  if (b.length > 12 && ascii(b, 4, 4) === 'ftyp') return ascii(b, 8, 4) === 'qt  ' ? 'video/quicktime' : 'video/mp4';
  if (b.length > 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'video/webm';
  // a QuickTime file without ftyp starts with moov / mdat / wide / free
  if (b.length > 8 && ['moov', 'mdat', 'wide', 'free'].includes(ascii(b, 4, 4))) return 'video/quicktime';
  return null;
}

/** MP4 / MOV: duration from moov/mvhd (seconds), null if not found. */
function mp4Duration(b: Uint8Array): number | null {
  const find = (from: number, to: number, type: string): [number, number] | null => {
    let o = from;
    while (o + 8 <= to) {
      let size = u32(b, o);
      const t = ascii(b, o + 4, 4);
      let head = 8;
      if (size === 1) {
        size = u32(b, o + 8) * 2 ** 32 + u32(b, o + 12);
        head = 16;
      } else if (size === 0) size = to - o;
      if (size < head) return null;
      if (t === type) return [o + head, o + size];
      o += size;
    }
    return null;
  };
  const moov = find(0, b.length, 'moov');
  if (!moov) return null;
  const mvhd = find(moov[0], moov[1], 'mvhd');
  if (!mvhd) return null;
  const p = mvhd[0];
  const v = b[p];
  const scale = v === 1 ? u32(b, p + 20) : u32(b, p + 12);
  const dur = v === 1 ? u32(b, p + 24) * 2 ** 32 + u32(b, p + 28) : u32(b, p + 16);
  return scale ? dur / scale : null;
}

/** WebM: Segment Info Duration × TimecodeScale (ns) → seconds; null if not found. */
function webmDuration(b: Uint8Array): number | null {
  const n = Math.min(b.length, 2 * 1024 * 1024);
  let scale = 1_000_000;
  for (let i = 0; i + 3 < n; i++) {
    if (b[i] === 0x2a && b[i + 1] === 0xd7 && b[i + 2] === 0xb1) {
      const len = b[i + 3] & 0x7f; // 1-byte vint size
      if (len > 0 && len <= 8) {
        let v = 0;
        for (let k = 0; k < len; k++) v = v * 256 + b[i + 4 + k];
        if (v > 0) scale = v;
      }
    }
    if (b[i] === 0x44 && b[i + 1] === 0x89) {
      const len = b[i + 2] & 0x7f;
      const dv = new DataView(b.buffer, b.byteOffset + i + 3, Math.min(8, n - i - 3));
      const f = len === 8 ? dv.getFloat64(0) : len === 4 ? dv.getFloat32(0) : NaN;
      if (Number.isFinite(f) && f > 0) return (f * scale) / 1e9;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Gemini

async function gjson(res: Response, what: string) {
  const txt = await res.text();
  if (!res.ok) {
    let msg = txt.slice(0, 400);
    try {
      msg = JSON.parse(txt)?.error?.message ?? msg;
    } catch {
      /* not JSON */
    }
    throw new VideoError(`Gemini (${what}) HTTP ${res.status}: ${msg}`, res.status === 429 ? 429 : res.status >= 500 ? 502 : 400);
  }
  return JSON.parse(txt);
}

async function uploadFile(key: string, bytes: Uint8Array, mime: string, label: string): Promise<{ name: string; uri: string }> {
  const start = await fetch(`${API}/upload/v1beta/files`, {
    method: 'POST',
    headers: {
      'x-goog-api-key': key,
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(bytes.length),
      'X-Goog-Upload-Header-Content-Type': mime,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ file: { display_name: label.slice(0, 40) || 'video' } }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!start.ok) await gjson(start, 'Files API');
  const upUrl = start.headers.get('x-goog-upload-url');
  if (!upUrl) throw new VideoError('Gemini Files API: нет адреса загрузки', 502);
  const up = await fetch(upUrl, {
    method: 'POST',
    headers: { 'Content-Length': String(bytes.length), 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize' },
    body: bytes as BodyInit,
    signal: AbortSignal.timeout(120_000),
  });
  const j = await gjson(up, 'Files API upload');
  let file = j.file as { name: string; uri: string; state?: string; error?: { message?: string } };
  const until = Date.now() + 120_000;
  while (file.state !== 'ACTIVE') {
    if (file.state === 'FAILED') throw new VideoError(`Gemini не смог обработать видео «${label}»: ${file.error?.message ?? 'FAILED'}`, 502);
    if (Date.now() > until) throw new VideoError(`Gemini слишком долго обрабатывает видео «${label}»`, 504);
    await new Promise((r) => setTimeout(r, 3000));
    file = await gjson(await fetch(`${API}/v1beta/${file.name}`, { headers: { 'x-goog-api-key': key }, cache: 'no-store' }), 'Files API state');
  }
  return { name: file.name, uri: file.uri };
}

async function deleteFile(key: string, name: string) {
  await fetch(`${API}/v1beta/${name}`, { method: 'DELETE', headers: { 'x-goog-api-key': key } }).catch(() => null);
}

const sec = (s: number) => `${Math.round(s * 1000) / 1000}s`;

export async function analyzeVideo(input: AnalyzeInput): Promise<AnalyzeOutput> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new VideoError('GEMINI_API_KEY не задан', 500);
  if (!input.question?.trim()) throw new VideoError('нужен question');
  const vids = Array.isArray(input.videos) ? input.videos : [];
  if (vids.length < 1 || vids.length > LIMITS.videos) throw new VideoError('videos: 1 или 2 ролика');
  const fps = input.fps == null ? LIMITS.fps.default : Number(input.fps);
  if (!Number.isFinite(fps) || fps < LIMITS.fps.min || fps > LIMITS.fps.max) throw new VideoError(`fps: от ${LIMITS.fps.min} до ${LIMITS.fps.max}`);
  const maxTokens = input.max_tokens == null ? 6000 : Number(input.max_tokens);
  if (!Number.isFinite(maxTokens) || maxTokens < 200 || maxTokens > LIMITS.max_tokens) throw new VideoError(`max_tokens: от 200 до ${LIMITS.max_tokens}`);
  const model = input.model?.trim() || VIDEO_MODEL;
  if (!/^gemini-[a-z0-9.-]{3,40}$/.test(model)) throw new VideoError(`модель «${model}» — нужна gemini-…`);

  // download + check everything before calling Gemini
  const loaded: { info: VideoInfo; bytes: Uint8Array }[] = [];
  for (let i = 0; i < vids.length; i++) {
    const v = vids[i];
    const label = String(v?.label ?? '').trim() || `video_${i + 1}`;
    if (typeof v?.url !== 'string') throw new VideoError(`videos[${i}]: нужен url (видео — только ссылкой)`);
    const bytes = await download(v.url, `«${label}»`);
    const mime = sniffVideo(bytes);
    if (!mime) throw new VideoError(`«${label}»: это не видео MP4 / MOV / WebM`);
    const duration = mime === 'video/webm' ? webmDuration(bytes) : mp4Duration(bytes);
    const start = v.start == null ? 0 : Number(v.start);
    const end = v.end == null ? duration : Number(v.end);
    if (!Number.isFinite(start) || start < 0) throw new VideoError(`«${label}»: start — секунды ≥ 0`);
    if (end == null) throw new VideoError(`«${label}»: не удалось прочитать длительность — задай end`);
    if (!Number.isFinite(end) || end <= start) throw new VideoError(`«${label}»: end должен быть больше start`);
    if (duration != null && start >= duration) throw new VideoError(`«${label}»: start ${start} c за пределами ролика (${Math.round(duration * 10) / 10} c)`);
    const to = duration != null ? Math.min(end, duration) : end;
    const len = to - start;
    if (len > LIMITS.seconds_per_video) throw new VideoError(`«${label}»: отрезок ${Math.round(len)} c — больше ${LIMITS.seconds_per_video} c, задай start / end`);
    loaded.push({ info: { label, duration, start, end: to, fps, frames: Math.ceil(len * fps), bytes: bytes.length, mime }, bytes });
  }
  const frames = loaded.reduce((s, v) => s + v.info.frames, 0);
  if (frames > LIMITS.frames_per_request) {
    throw new VideoError(`${frames} кадров (секунды × fps) — больше ${LIMITS.frames_per_request}: уменьши fps или отрезок`);
  }

  const total = loaded.reduce((s, v) => s + v.bytes.length, 0);
  const transport: AnalyzeOutput['transport'] = total <= INLINE_MAX ? 'inline' : 'files_api';
  const uploaded: string[] = [];
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const parts: any[] = [{ text: `QUESTION / TASK:\n${input.question.trim()}` }];
    if (input.context?.trim()) parts.push({ text: `CONTEXT:\n${input.context.trim()}` });
    for (const v of loaded) {
      const meta = { fps, start_offset: sec(v.info.start), end_offset: sec(v.info.end) };
      parts.push({ text: `Video "${v.info.label}" (${sec(v.info.start)}–${sec(v.info.end)}, ${fps} fps):` });
      if (transport === 'inline') {
        parts.push({ inline_data: { mime_type: v.info.mime, data: Buffer.from(v.bytes).toString('base64') }, video_metadata: meta });
      } else {
        const f = await uploadFile(key, v.bytes, v.info.mime, v.info.label);
        uploaded.push(f.name);
        parts.push({ file_data: { mime_type: v.info.mime, file_uri: f.uri }, video_metadata: meta });
      }
    }
    if (input.json) parts.push({ text: 'Answer with ONLY valid JSON — no prose, no code fences.' });

    const res = await fetch(`${API}/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        ...(input.system?.trim() ? { systemInstruction: { parts: [{ text: input.system.trim() }] } } : {}),
        contents: [{ role: 'user', parts }],
        generationConfig: { maxOutputTokens: maxTokens + THINKING_EXTRA, ...(input.json ? { responseMimeType: 'application/json' } : {}) },
      }),
      cache: 'no-store',
      signal: AbortSignal.timeout(240_000),
    });
    const j = await gjson(res, 'generateContent');
    const cand = j.candidates?.[0];
    const u = j.usageMetadata ?? {};
    const text = ((cand?.content?.parts ?? []) as { text?: string; thought?: boolean }[])
      .filter((p) => !p.thought)
      .map((p) => p.text ?? '')
      .join('')
      .trim();
    if (!text) {
      const why = j.promptFeedback?.blockReason || cand?.finishReason || 'пустой ответ';
      throw new VideoError(`Gemini не ответил: ${why}`, 502);
    }
    const thinking = u.thoughtsTokenCount ?? 0;
    const out = (u.candidatesTokenCount ?? 0) + thinking;
    const inp = u.promptTokenCount ?? 0;
    return {
      model,
      answer: text,
      truncated: cand?.finishReason === 'MAX_TOKENS',
      videos: loaded.map((v) => v.info),
      usage: {
        input_tokens: inp,
        output_tokens: out,
        thinking_tokens: thinking,
        ...(Array.isArray(u.promptTokensDetails)
          ? { input_by_modality: u.promptTokensDetails.map((d: { modality?: string; tokenCount?: number }) => ({ modality: String(d.modality ?? ''), tokens: d.tokenCount ?? 0 })) }
          : {}),
      },
      transport,
      cost_usd: costOf(model, inp, out),
    };
  } finally {
    await Promise.all(uploaded.map((n) => deleteFile(key, n)));
  }
}
