// SamSpy — POST /api/cron/apify-run {run_id}  (worker secret)
// Runs one Apify actor that a row of apify_runs names (actor + input) and saves its dataset items
// (or the error) in that row. For one-off data pulls started from the database (pg_net), such as
// trying a new actor on a few posts before using it. Auth: x-worker-secret header (lib/worker.ts).
//
// Version history:
//   v0.1.0 (2026-11-30) — initial.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { workerAuthorized } from '@/lib/worker';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function POST(req: Request) {
  const sb = createServiceClient();
  if (!(await workerAuthorized(sb, req))) return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  const { run_id } = (await req.json().catch(() => ({}))) as { run_id?: string };
  const { data: run } = await sb.from('apify_runs').select('id,actor,input,finished_at').eq('id', run_id ?? '').maybeSingle();
  if (!run) return NextResponse.json({ error: 'Нет такого запуска.' }, { status: 404 });
  if (run.finished_at) return NextResponse.json({ ok: true, already: true });
  const token = process.env.APIFY_TOKEN;
  let items: unknown = null;
  let error: string | null = null;
  try {
    if (!token) throw new Error('APIFY_TOKEN не задан');
    const actor = String(run.actor).replace('/', '~');
    const res = await fetch(
      `https://api.apify.com/v2/acts/${encodeURIComponent(actor)}/run-sync-get-dataset-items?token=${token}&timeout=280`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(run.input), cache: 'no-store' }
    );
    const text = await res.text();
    if (!res.ok) throw new Error(`Apify HTTP ${res.status}: ${text.slice(0, 400)}`);
    items = JSON.parse(text);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  await sb.from('apify_runs').update({ items, error, finished_at: new Date().toISOString() }).eq('id', run.id);
  return NextResponse.json({ ok: !error, error });
}
