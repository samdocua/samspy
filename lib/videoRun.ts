// SamSpy — «Разбор видео»: one call of analyzeVideo with its log row (table video_calls), as a JSON
// response. Shared by /api/video/analyze and the worker-secret test route /api/cron/video-analyze.
//
// Version history:
//   v0.1.0 (2026-12-23) — initial.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { VIDEO_MODEL, VideoError, analyzeVideo, type AnalyzeInput } from '@/lib/video';

export async function runAnalyze(body: unknown, via: string) {
  const started = Date.now();
  const sb = createServiceClient();
  const input = (body ?? {}) as AnalyzeInput;
  try {
    const out = await analyzeVideo(input);
    await sb
      .from('video_calls')
      .insert({
        model: out.model,
        videos: out.videos.length,
        seconds: out.videos.reduce((s, v) => s + (v.end - v.start), 0),
        fps: out.videos[0]?.fps ?? null,
        frames: out.videos.reduce((s, v) => s + v.frames, 0),
        transport: out.transport,
        input_tokens: out.usage.input_tokens,
        output_tokens: out.usage.output_tokens,
        cost_usd: out.cost_usd,
        ms: Date.now() - started,
        ok: true,
        via,
      })
      .then(
        () => null,
        () => null
      );
    return NextResponse.json(out);
  } catch (e) {
    const err = e instanceof VideoError ? e : new VideoError((e as Error).message, 502);
    await sb
      .from('video_calls')
      .insert({ model: (input as AnalyzeInput)?.model || VIDEO_MODEL, ms: Date.now() - started, ok: false, error: err.message.slice(0, 300), via })
      .then(
        () => null,
        () => null
      );
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
}

