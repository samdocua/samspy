// SamSpy — «По конкурентам»: groups of tracked Instagram accounts (server only)
//
// A group («Tethred») holds accounts. The worker (public.samspy_tick):
//   kind 'track'        stepTrack(account) — when the account is due (next_run_at, every
//                       interval_hours = 48 h): reels of the last window_days (21) from its reels tab
//                       (ScrapeCreators /v1/instagram/user/reels, ~1 credit per page); new reels are
//                       added, the known ones get fresh views; then the account's median views (1×,
//                       reels 2–9 days old) and every reel's ratio = views / median.
//   kind 'trackscreen'  stepTrackScreen() — text on screen of new reels: the whole video by Gemini
//                       (lib/analysis/screen.ts), cover by Claude if the video fails. The text is
//                       normalised (case, spaces, punctuation ignored → text_norm); a text ≥ 80 % like
//                       one the group has joins its variants (screen_norm = their key); a reel whose
//                       key an earlier reel of the group already has gets dup_of → kept once.
// The group's Google Doc is filled outside SamSpy (a scheduled task of Claude reads the rows where
// doc_written_at is null and marks them).
//
// Version history:
//   v0.1.0 (2026-12-23) — initial.
//   v0.1.1 (2026-12-23) — the phone CTA at the end of the reels (a note / widget on a phone screen) is
//                         ignored when the text is read; repeats are found by the reel's own text.
//   v0.2.0 (2026-12-23) — kind 'trackru': stepTrackRu() translates the texts into Russian (Gemini,
//                         up to 25 texts per call, line breaks kept) → screen_ru, shown on hover.
//   v0.2.1 (2026-12-23) — the median (1×) is taken over reels 2–9 days old (the last week, without the
//                         freshest that are still growing); fewer than MEDIAN_MIN_REELS there → over the
//                         whole window. Ratios are still set for every reel of the window.
//   v0.2.2 (2026-12-23) — translations are cleaned of HTML entities (&nbsp;, a stray «bsp;», &amp; …)
//                         and spaces at line starts.
//   v0.3.0 (2026-12-23) — near-repeats: a new text that is ≥ SIMILAR (80 %) like a text of the group
//                         (letter trigrams, Dice) joins that text — screen_norm becomes the key of its
//                         group of variants, text_norm keeps the reel's own normalised text.

import type { SupabaseClient } from '@supabase/supabase-js';
import { scReelsPage, ScNotFound, type IgPost } from '@/lib/scrape/sc';
import { screenText } from '@/lib/analysis/screen';

const MAX_PAGES = 8;
const LOCK_MS = 5 * 60_000;
const RETRY_MS = 60 * 60_000;
const MEDIAN_DAYS = Math.max(3, Number(process.env.TRACK_MEDIAN_DAYS) || 7);
const MEDIAN_SKIP_DAYS = 2; // reels younger than this are still growing
const MEDIAN_MIN_REELS = 5;
const SCREEN_PER_CALL = 10;
const SCREEN_CONCURRENCY = 5;

export function normUsername(raw: string): string | null {
  const s = raw.trim().replace(/^@/, '');
  const m = s.match(/instagram\.com\/([A-Za-z0-9._]{1,30})/i);
  const u = (m ? m[1] : s).toLowerCase();
  return /^[a-z0-9._]{1,30}$/.test(u) && !['reel', 'p', 'stories', 'explore'].includes(u) ? u : null;
}

/** Text without case, spaces and punctuation — the same text once per group. */
export function normText(t: string | null): string {
  if (!t || /^\(без текста\)$/i.test(t.trim())) return '';
  return t
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[’'`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Near-repeats: share of common letter trigrams (Dice) at which two texts count as one. */
export const SIMILAR = 0.8;

function trigrams(s: string): Set<string> {
  const t = ` ${s} `;
  const out = new Set<string>();
  for (let i = 0; i + 3 <= t.length; i++) out.add(t.slice(i, i + 3));
  return out;
}

export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  const x = trigrams(a);
  const y = trigrams(b);
  let common = 0;
  for (const g of x) if (y.has(g)) common++;
  return (2 * common) / (x.size + y.size || 1);
}

/** The key (screen_norm) of the group of variants this text belongs to, or the text itself. */
async function variantKey(sb: SupabaseClient, groupId: string, selfId: string, norm: string): Promise<string> {
  const { data } = await sb
    .from('track_reels')
    .select('screen_norm,text_norm')
    .eq('group_id', groupId)
    .neq('id', selfId)
    .not('text_norm', 'is', null)
    .neq('text_norm', '')
    .limit(5000)
    .returns<{ screen_norm: string | null; text_norm: string }[]>();
  let best: { key: string; sim: number } | null = null;
  const seen = new Set<string>();
  for (const r of data ?? []) {
    if (!r.screen_norm || seen.has(r.text_norm)) continue;
    seen.add(r.text_norm);
    const sim = similarity(norm, r.text_norm);
    if (sim >= SIMILAR && (!best || sim > best.sim)) best = { key: r.screen_norm, sim };
  }
  return best?.key ?? norm;
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

export async function stepTrack(sb: SupabaseClient, accountId: string): Promise<boolean> {
  const { data: acc } = await sb
    .from('track_accounts')
    .update({ locked_until: new Date(Date.now() + LOCK_MS).toISOString() })
    .eq('id', accountId)
    .or(`locked_until.is.null,locked_until.lt.${new Date().toISOString()}`)
    .select('id,group_id,username')
    .maybeSingle<{ id: string; group_id: string; username: string }>();
  if (!acc) return false;
  const { data: g } = await sb.from('track_groups').select('window_days,interval_hours').eq('id', acc.group_id).single<{ window_days: number; interval_hours: number }>();
  const since = Date.now() - (g?.window_days ?? 21) * 86_400_000;
  const until = Date.now() + 240_000;

  try {
    const items: IgPost[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const r = await scReelsPage(acc.username, cursor, { until });
      items.push(...r.items);
      // the reels tab may start with pinned reels: stop only when a whole page is older than the window
      const anyNew = r.items.some((it) => it.timestamp && new Date(it.timestamp).getTime() >= since);
      if (!r.next || !anyNew || Date.now() > until - 30_000) break;
      cursor = r.next;
    }
    const fresh = items.filter((it) => it.shortCode && it.timestamp && new Date(it.timestamp).getTime() >= since);
    const rows = fresh.map((it) => ({
      group_id: acc.group_id,
      account_id: acc.id,
      username: acc.username,
      shortcode: it.shortCode!,
      url: `https://www.instagram.com/reel/${it.shortCode}/`,
      posted_at: it.timestamp,
      views: it.videoPlayCount ?? it.videoViewCount ?? null,
      likes: it.likesCount ?? null,
      comments: it.commentsCount ?? null,
      caption: it.caption ?? null,
      video_url: it.videoUrl ?? null,
      display_url: it.displayUrl ?? null,
      updated_at: new Date().toISOString(),
    }));
    if (rows.length) {
      const { error } = await sb.from('track_reels').upsert(rows, { onConflict: 'group_id,shortcode' });
      if (error) throw new Error(error.message);
    }
    // ratios over the window
    const { data: inWin } = await sb
      .from('track_reels')
      .select('id,views,posted_at')
      .eq('account_id', acc.id)
      .gte('posted_at', new Date(since).toISOString())
      .returns<{ id: string; views: number | null; posted_at: string | null }[]>();
    const views = (list: { views: number | null }[]) =>
      list.map((r) => r.views).filter((v): v is number => typeof v === 'number' && v >= 0);
    const now = Date.now();
    const lastWeek = (inWin ?? []).filter((r) => {
      const age = r.posted_at ? now - Date.parse(r.posted_at) : -1;
      return age >= MEDIAN_SKIP_DAYS * 86_400_000 && age < (MEDIAN_SKIP_DAYS + MEDIAN_DAYS) * 86_400_000;
    });
    const med = median(views(lastWeek).length >= MEDIAN_MIN_REELS ? views(lastWeek) : views(inWin ?? []));
    for (const r of inWin ?? []) {
      const ratio = med && r.views != null ? Math.round((r.views / med) * 100) / 100 : null;
      await sb.from('track_reels').update({ ratio }).eq('id', r.id);
    }
    await sb
      .from('track_accounts')
      .update({
        status: 'ok',
        error: null,
        reels: inWin?.length ?? 0,
        median_views: med,
        last_run_at: new Date().toISOString(),
        next_run_at: new Date(Date.now() + (g?.interval_hours ?? 48) * 3_600_000).toISOString(),
        locked_until: null,
      })
      .eq('id', acc.id);
  } catch (e) {
    const msg = e instanceof ScNotFound ? 'аккаунт не найден или закрыт' : (e as Error).message;
    await sb
      .from('track_accounts')
      .update({ status: 'error', error: msg.slice(0, 300), next_run_at: new Date(Date.now() + RETRY_MS).toISOString(), locked_until: null })
      .eq('id', acc.id);
  }
  return true;
}

export async function stepTrackScreen(sb: SupabaseClient): Promise<boolean> {
  const { data, error } = await sb.rpc('claim_track_screen', { n: SCREEN_PER_CALL });
  if (error) throw new Error(error.message);
  const list = (data ?? []) as { id: string; video_url: string | null; display_url: string | null }[];
  if (!list.length) return false;
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(SCREEN_CONCURRENCY, list.length) }, async () => {
      while (next < list.length) {
        const r = list[next++];
        try {
          const text = (await screenText(r.video_url, r.display_url, { ignorePhoneCta: true })).trim();
          const own = normText(text);
          const { data: me } = await sb
            .from('track_reels')
            .update({ screen_text: text || '(без текста)', screen_norm: own, text_norm: own, screen_wanted: false, screen_error: null })
            .eq('id', r.id)
            .select('id,group_id,posted_at')
            .single<{ id: string; group_id: string; posted_at: string | null }>();
          const norm = me && own ? await variantKey(sb, me.group_id, me.id, own) : own;
          if (me && norm !== own) await sb.from('track_reels').update({ screen_norm: norm }).eq('id', me.id);
          if (me && norm) {
            // the earliest reel of the group with the same text keeps it; the others point to it
            const { data: first } = await sb
              .from('track_reels')
              .select('id')
              .eq('group_id', me.group_id)
              .eq('screen_norm', norm)
              .order('posted_at', { ascending: true, nullsFirst: false })
              .order('id')
              .limit(1)
              .maybeSingle<{ id: string }>();
            if (first && first.id !== me.id) await sb.from('track_reels').update({ dup_of: first.id }).eq('id', me.id);
            if (first && first.id === me.id) await sb.from('track_reels').update({ dup_of: me.id }).eq('group_id', me.group_id).eq('screen_norm', norm).neq('id', me.id);
          }
        } catch (e) {
          await sb.from('track_reels').update({ screen_wanted: false, screen_error: (e as Error).message.slice(0, 300) }).eq('id', r.id);
        }
      }
    })
  );
  return true;
}

// ---------------------------------------------------------------------------------------------
// Russian translation of the texts (shown on hover, put into the Sheet)

const RU_MODEL = process.env.GEMINI_TRANSLATE_MODEL || 'gemini-3.5-flash-lite';
const RU_PER_CALL = 25;

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', laquo: '«', raquo: '»', mdash: '—', ndash: '–', hellip: '…' };

/** Removes HTML entities the model sometimes leaks («&nbsp;», a cut «bsp;») and stray spaces. */
export function cleanRu(t: string): string {
  return t
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
    .replace(/(^|[\s\n])n?bsp;/g, '$1')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();
}

async function translateBatch(texts: string[]): Promise<string[]> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('GEMINI_API_KEY не задан');
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${RU_MODEL}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [
            {
              text:
                'Translate each English text of this JSON array into natural, colloquial Russian (texts from Instagram reels about ' +
                'relationships; keep the tone, slang and emoji; keep the line breaks as \\n). Answer with ONLY a JSON array of strings ' +
                'of the same length and order.\n' + JSON.stringify(texts),
            },
          ],
        },
      ],
      generationConfig: { temperature: 0.2, responseMimeType: 'application/json', maxOutputTokens: 8000 },
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(90_000),
  });
  const txt = await res.text();
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}: ${txt.slice(0, 200)}`);
  const j = JSON.parse(txt) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] };
  const out = (j.candidates?.[0]?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join('');
  const arr = JSON.parse(out.slice(out.indexOf('['), out.lastIndexOf(']') + 1));
  if (!Array.isArray(arr) || arr.length !== texts.length) throw new Error('перевод: не тот размер ответа');
  return arr.map((x) => cleanRu(String(x ?? '')));
}

export async function stepTrackRu(sb: SupabaseClient): Promise<boolean> {
  const { data, error } = await sb.rpc('claim_track_ru', { n: RU_PER_CALL });
  if (error) throw new Error(error.message);
  const list = (data ?? []) as { id: string; screen_text: string }[];
  if (!list.length) return false;
  try {
    const ru = await translateBatch(list.map((r) => r.screen_text));
    for (let i = 0; i < list.length; i++) {
      await sb.from('track_reels').update({ screen_ru: ru[i] || null, ru_error: ru[i] ? null : 'пустой перевод' }).eq('id', list[i].id);
    }
  } catch (e) {
    // one by one, so a single odd text does not block the others
    for (const r of list) {
      try {
        const [one] = await translateBatch([r.screen_text]);
        await sb.from('track_reels').update({ screen_ru: one || null, ru_error: one ? null : 'пустой перевод' }).eq('id', r.id);
      } catch (e2) {
        await sb.from('track_reels').update({ ru_error: (e2 as Error).message.slice(0, 300) }).eq('id', r.id);
      }
    }
    void e;
  }
  return true;
}
