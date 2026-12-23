// SamSpy — «Анализ»: text on screen of reels (server only)
//
// A reel is sent whole to Gemini (inline video, under 18 MB), which writes out every text shown on
// screen in the order it appears — text that changes during the reel is caught too, not only the
// cover. If the video does not load (expired link, too big) or Gemini fails, the cover is read by
// Claude (ocrCarousel) instead.
// Queue: analysis_posts.screen_wanted; the worker (public.samspy_tick → /api/cron/step?kind=screen)
// claims a few reels per call (public.claim_screen), so several calls run side by side.
//
// Version history:
//   v0.1.0 (2026-11-30) — initial.
//   v0.2.0 (2026-12-23) — screenText(…, { ignorePhoneCta }) for «По конкурентам»: the call to action
//                         at the end of such reels — a phone shown in hand with an app widget / a
//                         handwritten note on its screen («ur stuck w me», «I miss you») — is left
//                         out, so only the reel's own text is kept (and repeats are found by it).

import type { SupabaseClient } from '@supabase/supabase-js';
import { ocrCarousel } from './ai';

const MODEL = process.env.GEMINI_SCREEN_MODEL || 'gemini-3.5-flash-lite';
const FALLBACK_MODEL = 'gemini-3.1-flash-lite';
const MAX_BYTES = 18 * 1024 * 1024;
const PER_CALL = 12;
const CONCURRENCY = 6;

const PROMPT =
  'This is an Instagram reel. Write out EVERY piece of text shown on screen (captions, overlays, titles, lines of a poem), ' +
  'in the order it appears, in the original language, exactly as written, keeping line breaks. ' +
  'Write each distinct text once even if it stays on screen for long; a text that changes gets a new line. ' +
  'Skip watermarks, @handles and app logos. Do NOT transcribe speech or lyrics that are only heard. ' +
  'If there is no text on screen, answer exactly: (без текста). No other words.';

const NO_PHONE_CTA =
  ' IGNORE completely any text that is shown ON A PHONE SCREEN inside the video (a phone held in hand, its home screen, ' +
  'an app widget, a handwritten or sticky note on the phone, app UI, notifications) — that part is an ad / call to action. ' +
  'Write only the text overlaid on the video itself.';

async function gemini(model: string, video: Buffer, extra = ''): Promise<string> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('GEMINI_API_KEY не задан');
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ inline_data: { mime_type: 'video/mp4', data: video.toString('base64') } }, { text: PROMPT + extra }] }],
      generationConfig: { temperature: 0, maxOutputTokens: 2000 },
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(90_000),
  });
  const txt = await res.text();
  if (!res.ok) throw Object.assign(new Error(`Gemini HTTP ${res.status}: ${txt.slice(0, 200)}`), { status: res.status });
  const j = JSON.parse(txt) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] };
  const out = (j.candidates?.[0]?.content?.parts ?? [])
    .filter((p) => !p.thought)
    .map((p) => p.text ?? '')
    .join('')
    .trim();
  if (!out) throw new Error('Gemini: пустой ответ');
  return out;
}

/** Text on screen of one reel: whole video by Gemini, else its cover by Claude. */
export async function screenText(videoUrl: string | null, coverUrl: string | null, opts?: { ignorePhoneCta?: boolean }): Promise<string> {
  const extra = opts?.ignorePhoneCta ? NO_PHONE_CTA : '';
  if (videoUrl) {
    try {
      const v = await fetch(videoUrl, { cache: 'no-store', signal: AbortSignal.timeout(60_000) });
      if (!v.ok) throw new Error(`видео: HTTP ${v.status}`);
      const buf = Buffer.from(await v.arrayBuffer());
      if (buf.byteLength > MAX_BYTES) throw new Error('видео больше 18 МБ');
      try {
        return await gemini(MODEL, buf, extra);
      } catch (e) {
        if ((e as { status?: number }).status === 404) return await gemini(FALLBACK_MODEL, buf, extra);
        throw e;
      }
    } catch {
      /* fall back to the cover */
    }
  }
  if (!coverUrl) return '';
  const ocr = await ocrCarousel([coverUrl]);
  return ocr.replace(/^\s*-{2,}\s*\d+\s*-{2,}\s*$/gm, '').trim();
}

/** One worker call: claims up to PER_CALL wanted reels and reads them. true = something was done. */
export async function stepScreen(sb: SupabaseClient): Promise<boolean> {
  const { data, error } = await sb.rpc('claim_screen', { n: PER_CALL });
  if (error) throw new Error(error.message);
  const todo = (data ?? []) as { id: string; video_url: string | null; display_url: string | null }[];
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const p = todo[next++];
      let text = '';
      try {
        text = await screenText(p.video_url, p.display_url);
      } catch {
        text = ''; // tried — '' and not wanted any more
      }
      await sb.from('analysis_posts').update({ screen_text: text, screen_wanted: false }).eq('id', p.id);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return todo.length > 0;
}
