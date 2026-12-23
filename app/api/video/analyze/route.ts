// SamSpy — POST /api/video/analyze: «Разбор видео» — Gemini watches 1–2 videos (fps + sound)
//
//   body: { videos: [{ label, url, start?, end? }] (1–2, by link only), fps? (1–24, default 12),
//           question, system?, context?, model?, max_tokens? (≤ 8000, default 6000), json? }
//   -> { model, answer, truncated, videos: [{ label, duration, start, end, fps, frames, bytes, mime }],
//        usage, transport, cost_usd }
//   GET -> default model, allowed hosts and limits
//
// Access: the app password (cookie) or «Authorization: Bearer <SAMSPY_API_TOKEN>» (middleware.ts).
// Nothing of the request or the answer is stored — only the call (table video_calls).
//
// Version history:
//   v0.1.0 (2026-12-23) — initial.

import { NextResponse } from 'next/server';
import { ALLOWED_HOSTS, LIMITS, VIDEO_MODEL } from '@/lib/video';
import { runAnalyze } from '@/lib/videoRun';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET() {
  return NextResponse.json({ model: VIDEO_MODEL, allowed_hosts: ALLOWED_HOSTS, limits: LIMITS });
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  if (!body) return NextResponse.json({ error: 'Некорректный JSON. Видео — только ссылкой (url), не base64.' }, { status: 400 });
  return runAnalyze(body, req.headers.get('authorization') ? 'api' : 'ui');
}
