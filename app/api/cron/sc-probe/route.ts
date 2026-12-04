// SamSpy — POST /api/cron/sc-probe {probe_id}  (worker secret)
// Calls one ScrapeCreators endpoint that a row of sc_probes names (path + params) and saves the
// raw answer there. For checking a new endpoint's real shape before parsing it (TikTok), started
// from the database with pg_net. Costs 1 credit per call.
//
// Version history:
//   v0.1.0 (2026-12-04) — initial.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { workerAuthorized } from '@/lib/worker';
import { scGet } from '@/lib/scrape/sc';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function POST(req: Request) {
  const sb = createServiceClient();
  if (!(await workerAuthorized(sb, req))) return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  const { probe_id } = (await req.json().catch(() => ({}))) as { probe_id?: string };
  const { data: p } = await sb.from('sc_probes').select('id,path,params,finished_at').eq('id', probe_id ?? '').maybeSingle();
  if (!p) return NextResponse.json({ error: 'Нет такой пробы.' }, { status: 404 });
  if (p.finished_at) return NextResponse.json({ ok: true, already: true });
  let body: unknown = null;
  let error: string | null = null;
  try {
    body = await scGet<unknown>(String(p.path), (p.params ?? {}) as Record<string, string>, { until: Date.now() + 90_000 });
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  await sb.from('sc_probes').update({ body, error, finished_at: new Date().toISOString() }).eq('id', p.id);
  return NextResponse.json({ ok: !error, error });
}
