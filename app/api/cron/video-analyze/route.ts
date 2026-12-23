// SamSpy — POST /api/cron/video-analyze (worker secret): the same «Разбор видео» as
// /api/video/analyze, for checks started from the database with pg_net (the answer lands in
// net._http_response, nothing else is kept). Body as /api/video/analyze.
//
// Version history:
//   v0.1.0 (2026-12-23) — initial.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { workerAuthorized } from '@/lib/worker';
import { runAnalyze } from '@/lib/videoRun';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function POST(req: Request) {
  if (!(await workerAuthorized(createServiceClient(), req))) return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  return runAnalyze(await req.json().catch(() => ({})), 'test');
}
