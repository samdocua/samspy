// SamSpy — «По конкурентам»: shares, saves and reposts of tracked reels (Apify, server only)
//
// The reels tab of ScrapeCreators gives views, likes and comments only. Worker kind 'trackmeta'
// calls stepTrackMeta(group) every 20 s while the group has reels without them:
//   • no run yet  → takes up to META_BATCH (25) reels older than 2 days that were never fetched —
//                   viral ones first (ratio ≥ min_ratio), then by ratio — and starts the Apify actor
//                   data-slayer/instagram-post-details with a spending cap per run;
//   • run going   → waits (up to RUN_TIMEOUT_MS, then aborts it);
//   • run ended   → reads its dataset (also of a failed / capped run) and saves share_count,
//                   save_count, repost_count by shortcode. A reel missing from the answer is tried
//                   once more, then marked meta_error.
// Each reel is fetched once (meta_at). When Apify refuses to start a run (no money, bad token),
// the group pauses for 12 h with meta_error; nothing else in SamSpy is affected.
// Several Apify accounts: APIFY_TOKEN, then APIFY_TOKEN_2, APIFY_TOKEN_3 … — when one has no money
// left (HTTP 402) the run is started with the next one. The run id is kept as «<n>:<runId>» so
// polling uses the same account.
// Env: APIFY_TOKEN (+ APIFY_TOKEN_2 …); APIFY_META_ACTOR (default data-slayer~instagram-post-details);
// APIFY_META_BATCH (25); APIFY_META_MAX_USD (cap per run, 0.20).
//
// Version history:
//   v0.1.0 (2026-12-23) — initial.
//   v0.2.0 (2026-12-24) — several Apify tokens (APIFY_TOKEN_2 …): the next one is used when a token
//                         has no money left.

import type { SupabaseClient } from '@supabase/supabase-js';
import { RUN_FAILED, shortcodeFromUrl } from '@/lib/carousels/apify';

const API = 'https://api.apify.com/v2';
const ACTOR = process.env.APIFY_META_ACTOR || 'data-slayer~instagram-post-details';
const META_BATCH = Math.max(1, Math.min(100, Number(process.env.APIFY_META_BATCH) || 25));
const MAX_USD = Math.max(0.02, Number(process.env.APIFY_META_MAX_USD) || 0.2);
const LOCK_MS = 3 * 60_000;
const WAIT_MS = 20_000;
const RUN_TIMEOUT_MS = 15 * 60_000;
const PAUSE_NO_MONEY_MS = 12 * 60 * 60_000;
const PAUSE_ERROR_MS = 60 * 60_000;
const MAX_TRIES = 2;

/** All configured Apify tokens, in order of use. */
function tokens(): string[] {
  const list = [process.env.APIFY_TOKEN];
  for (let i = 2; i <= 9; i++) list.push(process.env[`APIFY_TOKEN_${i}`]);
  const out = list.filter((t): t is string => !!t && t.trim() !== '').map((t) => t.trim());
  if (!out.length) throw new Error('APIFY_TOKEN is not set.');
  return out;
}

/** «<n>:<runId>» → token n and the Apify run id (old values without «n:» → the first token). */
function splitRun(stored: string): { token: string; runId: string } {
  const m = /^(\d+):(.+)$/.exec(stored);
  const list = tokens();
  const n = m ? Number(m[1]) : 0;
  return { token: list[n] ?? list[0], runId: m ? m[2] : stored };
}

async function getRun(runId: string, tok: string): Promise<{ status: string; defaultDatasetId?: string }> {
  const res = await fetch(`${API}/actor-runs/${runId}?token=${tok}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Apify HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return ((await res.json()) as { data: { status: string; defaultDatasetId?: string } }).data;
}

interface MetaItem {
  code?: string;
  shortcode?: string;
  shortCode?: string;
  post_url?: string;
  url?: string;
  input?: string;
  inputUrl?: string;
  share_count?: number | null;
  save_count?: number | null;
  repost_count?: number | null;
  error?: string;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);

function itemCode(it: MetaItem): string {
  return (
    it.code ||
    it.shortcode ||
    it.shortCode ||
    shortcodeFromUrl(it.post_url || '') ||
    shortcodeFromUrl(it.url || '') ||
    shortcodeFromUrl(it.inputUrl || it.input || '')
  );
}

async function startRunWith(tok: string, urls: string[]): Promise<string> {
  const qs = new URLSearchParams({ token: tok, maxItems: String(urls.length), maxTotalChargeUsd: MAX_USD.toFixed(2) });
  const res = await fetch(`${API}/acts/${ACTOR}/runs?${qs}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ postUrls: urls }),
    cache: 'no-store',
  });
  const txt = await res.text();
  if (!res.ok) {
    const err = new Error(`Apify HTTP ${res.status}: ${txt.slice(0, 300)}`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return (JSON.parse(txt) as { data: { id: string } }).data.id;
}

async function getItems(datasetId: string, tok: string): Promise<MetaItem[]> {
  const res = await fetch(`${API}/datasets/${datasetId}/items?clean=true&format=json&token=${tok}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Apify HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json() as Promise<MetaItem[]>;
}

async function abortRun(runId: string, tok: string) {
  await fetch(`${API}/actor-runs/${runId}/abort?token=${tok}`, { method: 'POST', cache: 'no-store' }).catch(() => {});
}

const noMoney = (e: Error & { status?: number }) =>
  e.status === 402 || /not enough|insufficient|credit|usage limit|exceed|payment|balance/i.test(e.message);

/** Starts the run with the first token that has money; returns «<n>:<runId>». */
async function startRun(urls: string[]): Promise<string> {
  const list = tokens();
  let last: Error | null = null;
  for (let n = 0; n < list.length; n++) {
    try {
      return `${n}:${await startRunWith(list[n], urls)}`;
    } catch (e) {
      last = e as Error;
      if (!noMoney(last as Error & { status?: number })) throw last;
    }
  }
  throw last ?? new Error('Apify: no token');
}

export async function stepTrackMeta(sb: SupabaseClient, groupId: string): Promise<boolean> {
  const now = Date.now();
  // lock the group for this step
  const { data: locked } = await sb
    .from('track_groups')
    .update({ meta_locked_until: new Date(now + LOCK_MS).toISOString() })
    .eq('id', groupId)
    .or(`meta_locked_until.is.null,meta_locked_until.lt.${new Date(now).toISOString()}`)
    .select('id, min_ratio, meta_run_id, meta_run_started_at')
    .maybeSingle<{ id: string; min_ratio: number; meta_run_id: string | null; meta_run_started_at: string | null }>();
  if (!locked) return false;
  const release = (ms = 0, extra: Record<string, unknown> = {}) =>
    sb.from('track_groups').update({ meta_locked_until: ms ? new Date(Date.now() + ms).toISOString() : null, ...extra }).eq('id', groupId);

  try {
    if (locked.meta_run_id) return await finishRun(sb, locked.id, locked.meta_run_id, locked.meta_run_started_at, release);

    // pick the next batch: never fetched, older than 2 days, viral first
    const { data: rows, error } = await sb
      .from('track_reels')
      .select('id, url, shortcode, ratio')
      .eq('group_id', groupId)
      .is('meta_at', null)
      .is('meta_run_id', null)
      .lt('posted_at', new Date(now - 2 * 24 * 3600_000).toISOString())
      .order('ratio', { ascending: false, nullsFirst: false })
      .order('posted_at', { ascending: false })
      .limit(META_BATCH);
    if (error) throw new Error(error.message);
    const list = (rows ?? []) as { id: string; url: string; shortcode: string; ratio: number | null }[];
    if (!list.length) {
      await release();
      return false;
    }
    let runId: string;
    try {
      runId = await startRun(list.map((r) => r.url || `https://www.instagram.com/reel/${r.shortcode}/`));
    } catch (e) {
      const err = e as Error & { status?: number };
      const pause = noMoney(err) ? PAUSE_NO_MONEY_MS : PAUSE_ERROR_MS;
      await release(0, {
        meta_paused_until: new Date(Date.now() + pause).toISOString(),
        meta_error: (noMoney(err) ? 'Apify: нет денег или лимит — ' : 'Apify: ') + err.message.slice(0, 300),
      });
      return true;
    }
    await sb.from('track_reels').update({ meta_run_id: runId }).in('id', list.map((r) => r.id));
    await release(WAIT_MS, { meta_run_id: runId, meta_run_started_at: new Date().toISOString(), meta_error: null });
    return true;
  } catch (e) {
    await release(PAUSE_ERROR_MS, { meta_error: (e as Error).message.slice(0, 300) });
    throw e;
  }
}

async function finishRun(
  sb: SupabaseClient,
  groupId: string,
  runId: string,
  startedAt: string | null,
  release: (ms?: number, extra?: Record<string, unknown>) => PromiseLike<unknown>
): Promise<boolean> {
  const { token: tok, runId: apifyId } = splitRun(runId);
  const run = await getRun(apifyId, tok);
  const ended = run.status === 'SUCCEEDED' || RUN_FAILED.includes(run.status);
  if (!ended) {
    if (startedAt && Date.now() - Date.parse(startedAt) > RUN_TIMEOUT_MS) await abortRun(apifyId, tok);
    await release(WAIT_MS);
    return true;
  }
  const items = run.defaultDatasetId ? await getItems(run.defaultDatasetId, tok).catch(() => [] as MetaItem[]) : [];
  const byCode = new Map<string, MetaItem>();
  for (const it of items) {
    const c = itemCode(it);
    if (c && !it.error) byCode.set(c, it);
  }
  const { data: reels } = await sb
    .from('track_reels')
    .select('id, shortcode, meta_tries')
    .eq('group_id', groupId)
    .eq('meta_run_id', runId);
  // a run that ended with no items at all (no money mid-run, blocked) → pause, do not burn tries
  if (!byCode.size && run.status !== 'SUCCEEDED') {
    await sb.from('track_reels').update({ meta_run_id: null }).eq('group_id', groupId).eq('meta_run_id', runId);
    await release(0, {
      meta_run_id: null,
      meta_run_started_at: null,
      meta_paused_until: new Date(Date.now() + PAUSE_ERROR_MS).toISOString(),
      meta_error: `Apify run ${run.status} без результатов`,
    });
    return true;
  }
  for (const r of (reels ?? []) as { id: string; shortcode: string; meta_tries: number }[]) {
    const it = byCode.get(r.shortcode);
    if (it) {
      await sb
        .from('track_reels')
        .update({
          shares: num(it.share_count),
          saves: num(it.save_count),
          reposts: num(it.repost_count),
          meta_at: new Date().toISOString(),
          meta_run_id: null,
          meta_error: null,
        })
        .eq('id', r.id);
    } else {
      const tries = r.meta_tries + 1;
      await sb
        .from('track_reels')
        .update(
          tries >= MAX_TRIES
            ? { meta_run_id: null, meta_tries: tries, meta_at: new Date().toISOString(), meta_error: `нет в ответе Apify (${run.status})` }
            : { meta_run_id: null, meta_tries: tries }
        )
        .eq('id', r.id);
    }
  }
  await release(0, { meta_run_id: null, meta_run_started_at: null });
  return true;
}
