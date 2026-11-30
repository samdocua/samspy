// SamSpy — «Анализ»: the sound of posts already collected (server only)
//
// A row of music_refresh = one account's dossier (job_id) whose posts get their sound: the grid
// feed and then the Reels tab are paged again (12 posts a credit) down to the dossier's period
// start, and analysis_posts.music is set by shortcode. New collections save the sound on their
// own (postRows); this is for dossiers made before that.
// The worker (public.samspy_tick → /api/cron/step?kind=music&id=<row>) runs one ~40 s step per call.
//
// Version history:
//   v0.1.0 (2026-11-30) — initial.

import type { SupabaseClient } from '@supabase/supabase-js';
import { scPostsPage, scReelsPage, ScNotFound, type IgPost } from '@/lib/scrape/sc';

const BUDGET_MS = 40_000;
const LOCK_MS = 120_000;

interface Row {
  id: string;
  username: string;
  job_id: string;
  since: string;
  feed_cursor: string | null;
  feed_done: boolean;
  reels_cursor: string | null;
  reels_done: boolean;
  pages: number;
  updated: number;
  done: boolean;
  locked_until: string | null;
}

async function saveMusic(sb: SupabaseClient, jobId: string, items: IgPost[]): Promise<number> {
  let n = 0;
  for (const it of items) {
    if (!it.shortCode || !it.music) continue;
    const { data } = await sb
      .from('analysis_posts')
      .update({ music: it.music })
      .eq('job_id', jobId)
      .eq('shortcode', it.shortCode)
      .select('id');
    n += data?.length ?? 0;
  }
  return n;
}

export async function stepMusic(sb: SupabaseClient, id: string): Promise<boolean> {
  const { data: r } = await sb.from('music_refresh').select('*').eq('id', id).maybeSingle<Row>();
  if (!r || r.done) return false;
  if (r.locked_until && new Date(r.locked_until).getTime() > Date.now()) return false;
  await sb.from('music_refresh').update({ locked_until: new Date(Date.now() + LOCK_MS).toISOString() }).eq('id', id);

  const deadline = Date.now() + BUDGET_MS;
  const sinceMs = new Date(r.since).getTime();
  const patch: Partial<Row> & { error?: string | null } = {};
  try {
    for (const tab of ['feed', 'reels'] as const) {
      const doneKey = tab === 'feed' ? 'feed_done' : 'reels_done';
      const curKey = tab === 'feed' ? 'feed_cursor' : 'reels_cursor';
      while (!r[doneKey] && Date.now() < deadline - 6_000) {
        let page;
        try {
          page = tab === 'feed' ? await scPostsPage(r.username, r[curKey]) : await scReelsPage(r.username, r[curKey]);
        } catch (e) {
          if (!(e instanceof ScNotFound)) throw e;
          r[doneKey] = true;
          break;
        }
        r.pages += 1;
        r.updated += await saveMusic(sb, r.job_id, page.items);
        r[curKey] = page.next;
        const last = page.items[page.items.length - 1];
        const past = !!last?.timestamp && new Date(last.timestamp).getTime() < sinceMs && !last.isPinned;
        if (!page.next || !page.items.length || past) r[doneKey] = true;
        await sb
          .from('music_refresh')
          .update({ [curKey]: r[curKey], [doneKey]: r[doneKey], pages: r.pages, updated: r.updated })
          .eq('id', id);
      }
    }
    patch.done = r.feed_done && r.reels_done;
    patch.error = null;
  } catch (e) {
    patch.error = (e as Error).message.slice(0, 300);
  }
  await sb.from('music_refresh').update({ ...patch, locked_until: null }).eq('id', id);
  return true;
}
