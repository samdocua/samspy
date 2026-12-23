// SamSpy — TrackView («По конкурентам»): folders of tracked Instagram accounts
//
// Folder chips on top («Tethred» …, «+ Папка»). In a folder: its accounts (reels in the window,
// median views = 1×, status, next collection; add by usernames or links, ✕ to remove), «Собрать
// сейчас», the threshold of «выбиваются» (×), and the reels of the window: text on screen, views,
// ratio to the account's median. Filters: «Все тексты» (repeats hidden) / «Выбиваются» (ratio ≥
// threshold, older than 2 days). The worker collects every 2 days by itself; the page refreshes
// every 30 s while open.
//
// Version history:
//   v0.1.0 (2026-12-23) — initial (replaces the Virlo competitors view).
//   v0.2.0 (2026-12-23) — tiles, two per row; the Russian translation pops up on hover over the text;
//                         one card per text in both filters (the same text in several reels: the best
//                         ratio is shown, with «N роликов · M аккаунтов»).
//   v0.2.1 (2026-12-23) — hover tips on views, the × ratio and «N роликов · M акк.» explaining them.
//   v0.2.2 (2026-12-23) — right of the text: likes / views % and engagement % (likes + comments +
//                         shares + saves) / views, with hover tips; a copy button (two squares) copies
//                         the text on screen.
//   v0.3.0 (2026-12-23) — period (7 / 14 / 30 days / all, by the publication date) and sorting
//                         (× ratio, date, engagement) for both lists.
'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

interface Group {
  id: string;
  name: string;
  window_days: number;
  interval_hours: number;
  min_ratio: number;
  doc_id: string | null;
  accounts: number;
}
interface Account {
  id: string;
  username: string;
  status: string;
  error: string | null;
  reels: number;
  median_views: number | null;
  next_run_at: string;
  last_run_at: string | null;
  locked_until: string | null;
}
interface Reel {
  id: string;
  username: string;
  shortcode: string;
  url: string;
  posted_at: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  reposts: number | null;
  display_url: string | null;
  screen_text: string | null;
  screen_norm: string | null;
  screen_ru: string | null;
  screen_wanted: boolean;
  screen_error: string | null;
  dup_of: string | null;
  ratio: number | null;
}

const btn = 'rounded-lg border border-edge bg-white px-3 py-1.5 text-sm font-medium disabled:opacity-40';
const fmt = (n: number | null) => (n == null ? '—' : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n));
const day = (s: string | null) => (s ? new Date(s).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }) : '—');
const YOUNG_MS = 2 * 86_400_000;
const pct = (a: number, v: number) => `${((a / v) * 100).toFixed(1).replace('.', ',')}%`;

/** likes / views % and engagement % of a reel (null when there are no views). */
function stats(r: Reel) {
  const v = r.views ?? 0;
  if (!v) return null;
  const parts = [r.likes, r.comments, r.shares, r.saves].filter((x): x is number => x != null);
  return {
    likes: r.likes != null ? pct(r.likes, v) : null,
    eng: parts.length ? pct(parts.reduce((a, b) => a + b, 0), v) : null,
    hasMeta: r.shares != null || r.saves != null,
  };
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      title="Скопировать текст"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          const ta = document.createElement('textarea');
          ta.value = text;
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
        }
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
      className="rounded-md border border-edge bg-white p-1 text-muted hover:text-gray-900"
    >
      {done ? (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
      ) : (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>
      )}
    </button>
  );
}

export default function TrackView() {
  const [groups, setGroups] = useState<Group[]>([]);
  const [gid, setGid] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [reels, setReels] = useState<Reel[]>([]);
  const [group, setGroup] = useState<Group | null>(null);
  const [filter, setFilter] = useState<'all' | 'viral'>('viral');
  const [onlyAcc, setOnlyAcc] = useState<string | null>(null);
  const [period, setPeriod] = useState<0 | 7 | 14 | 30>(0);
  const [sortBy, setSortBy] = useState<'ratio' | 'date' | 'eng'>('ratio');
  const [adding, setAdding] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/track${gid ? `?group=${gid}` : ''}`, { cache: 'no-store' });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`);
      setGroups(j.groups ?? []);
      setGroup(j.group ?? null);
      setAccounts(j.accounts ?? []);
      setReels(j.reels ?? []);
      if (!gid && j.group) setGid(j.group.id);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [gid]);

  useEffect(() => {
    void load();
    const t = setInterval(() => document.visibilityState === 'visible' && void load(), 30_000);
    return () => clearInterval(t);
  }, [load]);

  async function act(body: Record<string, unknown>) {
    setBusy(true);
    try {
      const res = await fetch('/api/track', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`);
      await load();
      return j;
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const pending = reels.filter((r) => r.screen_wanted).length;
  // reels of one text (by its normalised form), for «N роликов · M аккаунтов»
  const uses = useMemo(() => {
    const m = new Map<string, { n: number; accounts: Set<string> }>();
    for (const r of reels) {
      if (!r.screen_norm) continue;
      const u = m.get(r.screen_norm) ?? { n: 0, accounts: new Set<string>() };
      u.n++;
      u.accounts.add(r.username);
      m.set(r.screen_norm, u);
    }
    return m;
  }, [reels]);

  const shown = useMemo(() => {
    const from = period ? Date.now() - period * 86_400_000 : 0;
    const list = reels.filter(
      (r) => (!onlyAcc || r.username === onlyAcc) && (!from || (r.posted_at != null && Date.parse(r.posted_at) >= from))
    );
    // one card per text
    const best = new Map<string, Reel>();
    for (const r of list) {
      if (filter === 'viral') {
        if ((r.ratio ?? 0) < (group?.min_ratio ?? 3) || !r.posted_at || Date.now() - new Date(r.posted_at).getTime() < YOUNG_MS) continue;
      }
      const k = r.screen_norm || r.id;
      const cur = best.get(k);
      const better =
        filter === 'viral'
          ? !cur || (r.ratio ?? 0) > (cur.ratio ?? 0)
          : !cur || (cur.dup_of != null && r.dup_of == null); // «все»: the first reel of the text when it is in the period
      if (better) best.set(k, r);
    }
    const engOf = (r: Reel) => {
      const v = r.views ?? 0;
      if (!v) return -1;
      return [r.likes, r.comments, r.shares, r.saves].reduce<number>((a, b) => a + (b ?? 0), 0) / v;
    };
    const key: Record<typeof sortBy, (r: Reel) => number> = {
      ratio: (r) => r.ratio ?? -1,
      date: (r) => (r.posted_at ? Date.parse(r.posted_at) : 0),
      eng: engOf,
    };
    return Array.from(best.values()).sort((a, b) => key[sortBy](b) - key[sortBy](a));
  }, [reels, filter, onlyAcc, group, period, sortBy]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {groups.map((g) => (
          <button
            key={g.id}
            onClick={() => (setGid(g.id), setOnlyAcc(null))}
            className={`rounded-full border px-4 py-1.5 text-sm font-medium ${g.id === group?.id ? 'border-accent bg-accent text-white' : 'border-edge bg-white'}`}
          >
            {g.name} <span className={g.id === group?.id ? 'text-white/80' : 'text-muted'}>{g.accounts}</span>
          </button>
        ))}
        <button
          className={btn}
          disabled={busy}
          onClick={() => {
            const name = prompt('Название папки');
            if (name) void act({ action: 'add_group', name }).then((j) => j?.group && setGid(j.group.id));
          }}
        >
          + Папка
        </button>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}

      {group && (
        <>
          <div className="rounded-xl border border-edge bg-white p-4">
            <div className="flex flex-wrap items-center gap-3">
              <h3 className="font-semibold">{group.name}</h3>
              <span className="text-sm text-muted">
                ролики за {group.window_days} дн. · сбор раз в {Math.round(group.interval_hours / 24)} дн.
                {pending > 0 && ` · читаю текст на экране: ещё ${pending}`}
              </span>
              <button className={`${btn} ml-auto`} disabled={busy} onClick={() => void act({ action: 'run_now', group_id: group.id })}>
                Собрать сейчас
              </button>
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {accounts.map((a) => (
                <span
                  key={a.id}
                  className={`group flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs ${onlyAcc === a.username ? 'border-accent bg-accent/10' : 'border-edge'} ${a.status === 'error' ? 'text-red-600' : ''}`}
                  title={a.error ?? `медиана ${fmt(a.median_views)} · следующий сбор ${day(a.next_run_at)}`}
                >
                  <button onClick={() => setOnlyAcc(onlyAcc === a.username ? null : a.username)}>
                    @{a.username} <span className="text-muted">{a.status === 'new' ? '…' : `${a.reels} · 1×=${fmt(a.median_views)}`}</span>
                  </button>
                  <button
                    className="ml-0.5 text-muted hover:text-red-600"
                    onClick={() => confirm(`Убрать @${a.username} из папки? Его ролики тоже удалятся.`) && void act({ action: 'remove_account', id: a.id })}
                  >
                    ✕
                  </button>
                </span>
              ))}
            </div>
            <div className="mt-3 flex gap-2">
              <input
                value={adding}
                onChange={(e) => setAdding(e.target.value)}
                placeholder="Добавить аккаунты: @name или ссылки через пробел"
                className="flex-1 rounded-lg border border-edge px-3 py-1.5 text-sm"
              />
              <button
                className={btn}
                disabled={busy || !adding.trim()}
                onClick={() => void act({ action: 'add_accounts', group_id: group.id, accounts: adding }).then((j) => j && setAdding(''))}
              >
                Добавить
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button className={`${btn} ${filter === 'viral' ? '!border-accent !bg-accent text-white' : ''}`} onClick={() => setFilter('viral')}>
              Выбиваются (≥ {group.min_ratio}×, без повторов)
            </button>
            <button className={`${btn} ${filter === 'all' ? '!border-accent !bg-accent text-white' : ''}`} onClick={() => setFilter('all')}>
              Все тексты (без повторов)
            </button>
            <label className="ml-2 flex items-center gap-1 text-sm text-muted">
              порог
              <input
                type="number"
                min={1}
                step={0.5}
                defaultValue={group.min_ratio}
                key={group.id + group.min_ratio}
                onBlur={(e) => Number(e.target.value) !== group.min_ratio && void act({ action: 'set', group_id: group.id, min_ratio: Number(e.target.value) })}
                className="w-16 rounded border border-edge px-2 py-1 text-sm"
              />
              ×
            </label>
            <span className="ml-auto text-sm text-muted">{shown.length} текстов</span>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted">Опубликованы:</span>
            {([
              [7, '7 дней'],
              [14, '14 дней'],
              [30, '30 дней'],
              [0, 'всё время'],
            ] as const).map(([d, label]) => (
              <button key={d} className={`${btn} !py-1 ${period === d ? '!border-accent !bg-accent text-white' : ''}`} onClick={() => setPeriod(d)}>
                {label}
              </button>
            ))}
            <span className="ml-3 text-muted">Сортировка:</span>
            {([
              ['ratio', 'во сколько раз выбивается', 'По множителю: просмотры ÷ медиана аккаунта за последнюю неделю'],
              ['date', 'новые сверху', 'По дате публикации'],
              ['eng', 'вовлечённость', '(лайки + комменты + отправки + сохранения) ÷ просмотры'],
            ] as const).map(([k, label, tip]) => (
              <button key={k} title={tip} className={`${btn} !py-1 ${sortBy === k ? '!border-accent !bg-accent text-white' : ''}`} onClick={() => setSortBy(k)}>
                {label}
              </button>
            ))}
          </div>

          <div className="grid gap-3 lg:grid-cols-2">
            {shown.map((r) => {
              const u = r.screen_norm ? uses.get(r.screen_norm) : undefined;
              return (
                <div key={r.id} className="flex gap-3 rounded-xl border border-edge bg-white p-3">
                  <a href={r.url} target="_blank" rel="noreferrer" className="h-40 w-28 shrink-0 overflow-hidden rounded-lg bg-gray-100">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {r.display_url && <img src={r.display_url} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-cover" />}
                  </a>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                      <span className="font-medium text-gray-800">@{r.username}</span>
                      <span>{day(r.posted_at)}</span>
                      <span className="cursor-help" title={`Просмотры ролика: ${(r.views ?? 0).toLocaleString('ru-RU')}`}>👁 {fmt(r.views)}</span>
                      {r.ratio != null && (
                        <span
                          className={`cursor-help rounded px-1.5 font-semibold ${r.ratio >= (group.min_ratio ?? 3) ? 'bg-green-100 text-green-800' : 'bg-gray-100'}`}
                          title={(() => {
                            const med = accounts.find((a) => a.username === r.username)?.median_views;
                            return (
                              `Во сколько раз ролик набрал больше просмотров, чем обычно у @${r.username}.\n` +
                              `Обычно (медиана роликов за последнюю неделю, без 2 самых свежих дней) — ${med != null ? med.toLocaleString('ru-RU') : '?'} просмотров = 1×.\n` +
                              `Этот ролик: ${(r.views ?? 0).toLocaleString('ru-RU')} → ${r.ratio}×. «Выбиваются» — от ${group.min_ratio ?? 3}×.`
                            );
                          })()}
                        >
                          {r.ratio}×
                        </span>
                      )}
                      {u && u.n > 1 && (
                        <span
                          className="cursor-help rounded bg-amber-50 px-1.5 text-amber-800"
                          title={
                            `Этот же текст есть в ${u.n} роликах у ${u.accounts.size} аккаунтов: ` +
                            Array.from(u.accounts).map((a) => '@' + a).join(', ') +
                            `.\nПоказан ролик с лучшим множителем.`
                          }
                        >
                          {u.n} роликов · {u.accounts.size} акк.
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex items-start gap-3">
                      <div className="group relative min-w-0 flex-1">
                        <pre className="cursor-help whitespace-pre-wrap font-sans text-sm">
                          {r.screen_wanted ? <span className="text-muted">читаю текст…</span> : r.screen_text || <span className="text-muted">{r.screen_error ?? '(без текста)'}</span>}
                        </pre>
                        {!r.screen_wanted && r.screen_text && (
                          <div className="pointer-events-none absolute left-0 top-full z-20 mt-1 hidden w-max max-w-sm whitespace-pre-wrap rounded-lg bg-gray-900 px-3 py-2 text-sm text-white shadow-lg group-hover:block">
                            {r.screen_ru || 'перевод ещё готовится…'}
                          </div>
                        )}
                      </div>
                      {(() => {
                        const st = stats(r);
                        return (
                          <div className="flex shrink-0 flex-col items-end gap-1 text-xs">
                            {!r.screen_wanted && r.screen_text && <CopyButton text={r.screen_text} />}
                            {st?.likes && (
                              <span
                                className="cursor-help rounded bg-pink-50 px-1.5 text-pink-800"
                                title={`Лайки от просмотров: ${(r.likes ?? 0).toLocaleString('ru-RU')} лайков ÷ ${(r.views ?? 0).toLocaleString('ru-RU')} просмотров.`}
                              >
                                ♥ {st.likes}
                              </span>
                            )}
                            {st?.eng && (
                              <span
                                className="cursor-help rounded bg-blue-50 px-1.5 text-blue-800"
                                title={
                                  `Вовлечённость: (лайки + комменты + отправки + сохранения) ÷ просмотры.\n` +
                                  `Лайки ${(r.likes ?? 0).toLocaleString('ru-RU')} · комменты ${(r.comments ?? 0).toLocaleString('ru-RU')} · ` +
                                  `отправки ${r.shares != null ? r.shares.toLocaleString('ru-RU') : '—'} · сохранения ${r.saves != null ? r.saves.toLocaleString('ru-RU') : '—'}` +
                                  (r.reposts != null ? ` · репосты ${r.reposts.toLocaleString('ru-RU')} (не входят)` : '') +
                                  (st.hasMeta ? '' : '\nОтправки и сохранения ещё не собраны (ролику меньше 2 дней) — пока только лайки и комменты.')
                                }
                              >
                                ⚡ {st.eng}
                              </span>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
      {!groups.length && !error && <p className="text-sm text-muted">Папок пока нет.</p>}
    </div>
  );
}
