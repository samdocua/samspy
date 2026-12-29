// SamSpy — PostsPlanView («План»): posts ready for the accounts AI0101 … AI0301
//
// Sub-tabs per account (with the number of posts). Every post is a card: a preview (the photo, the
// first frame of the video, «1/N» for a carousel) and its QR right away — scan it from the list and
// the phone opens /s/<token> with everything: «Сохранить все в Фото», the cover, «Скопировать текст»,
// «Скопировать подпись». «Открыть» shows the whole post here (all files, cover, text on the photo /
// video, caption, each with «Скопировать»). «✓ Опубликовано» (after a confirm) deletes the post and
// its files, the QR stops working. Posts are added by Claude from a chat (POST /api/posts with the
// Bearer token) — the list refreshes every 30 s while the tab is open, and by «Обновить».
//
// Version history:
//   v0.1.0 (2026-12-17) — initial (replaces the carousel content plan).
//   v0.2.0 (2026-12-29) — accounts AI0103, AI0203, AI0301; «Рекомендованная музыка» in the post
//                         (each track with «Скопировать»).
'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';

const ACCOUNTS = ['ai0101', 'ai0102', 'ai0103', 'ai0201', 'ai0202', 'ai0203', 'ai0301'] as const;
type Account = (typeof ACCOUNTS)[number];
const label = (a: string) => a.toUpperCase();

interface Item {
  name: string;
  url: string;
  type: string;
  kind: 'image' | 'video';
}
interface Post {
  id: string;
  account: Account;
  token: string;
  phone_url: string;
  title: string | null;
  caption: string | null;
  overlay: string | null;
  music?: string[];
  items: Item[];
  cover: Item | null;
  created_at: string;
}

const btnCls = 'rounded-lg border border-edge bg-white px-3 py-1.5 text-sm font-medium disabled:opacity-40';
const REFRESH_MS = 30_000;

function Preview({ it, className }: { it: Item; className: string }) {
  if (it.kind === 'video') {
    // #t=0.1 makes Safari / Chrome paint the first frame without playing
    return <video src={`${it.url}#t=0.1`} muted playsInline preload="metadata" className={className} />;
  }
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={it.url} alt="" loading="lazy" className={className} />;
}

function Qr({ url, size }: { url: string; size: number }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let on = true;
    QRCode.toDataURL(url, { width: size * 2, margin: 1 })
      .then((d) => on && setSrc(d))
      .catch(() => null);
    return () => {
      on = false;
    };
  }, [url, size]);
  // eslint-disable-next-line @next/next/no-img-element
  return src ? <img src={src} alt="QR" width={size} height={size} className="rounded-md" /> : <div style={{ width: size, height: size }} className="rounded-md bg-gray-100" />;
}

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export default function PostsPlanView({ visible }: { visible: boolean }) {
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [account, setAccount] = useState<Account>('ai0101');
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Post | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    try {
      const a = localStorage.getItem('samspy.plan.account') as Account | null;
      if (a && ACCOUNTS.includes(a)) setAccount(a);
    } catch {
      /* no storage */
    }
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem('samspy.plan.account', account);
    } catch {
      /* no storage */
    }
  }, [account]);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/posts', { cache: 'no-store' });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`);
      setPosts(j.posts as Post[]);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    void load();
    const t = setInterval(() => document.visibilityState === 'visible' && void load(), REFRESH_MS);
    return () => clearInterval(t);
  }, [visible, load]);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const p of posts ?? []) c[p.account] = (c[p.account] ?? 0) + 1;
    return c;
  }, [posts]);
  const shown = (posts ?? []).filter((p) => p.account === account);

  async function published(p: Post) {
    if (!confirm(`Пост опубликован? Он уйдёт из плана ${label(p.account)}, файлы удалятся, QR перестанет работать.`)) return;
    setBusy(p.id);
    try {
      const res = await fetch(`/api/posts/${p.id}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 404) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
      setPosts((ps) => (ps ?? []).filter((x) => x.id !== p.id));
      if (open?.id === p.id) setOpen(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function doCopy(key: string, text: string) {
    if (await copy(text)) {
      setCopied(key);
      setTimeout(() => setCopied((c) => (c === key ? null : c)), 1500);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {ACCOUNTS.map((a) => (
          <button
            key={a}
            onClick={() => setAccount(a)}
            className={`rounded-full border px-4 py-1.5 text-sm font-medium ${a === account ? 'border-accent bg-accent text-white' : 'border-edge bg-white'}`}
          >
            {label(a)} <span className={a === account ? 'text-white/80' : 'text-muted'}>{counts[a] ?? 0}</span>
          </button>
        ))}
        <button className={`${btnCls} ml-auto`} onClick={() => void load()}>
          Обновить
        </button>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}

      {posts && !shown.length && (
        <div className="rounded-xl border border-dashed border-edge bg-white p-8 text-center text-sm text-muted">
          В плане {label(account)} постов нет. Их добавляет Claude из чата: <code>POST /api/posts</code> с аккаунтом {account}.
        </div>
      )}
      {!posts && !error && <p className="text-sm text-muted">Загружаю…</p>}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {shown.map((p, n) => {
          const first = p.items[0] ?? p.cover;
          return (
            <div key={p.id} className="flex flex-col rounded-xl border border-edge bg-white p-3">
              <div className="flex gap-3">
                <button onClick={() => setOpen(p)} className="relative h-48 w-36 shrink-0 overflow-hidden rounded-lg bg-gray-100" title="Открыть">
                  {first && <Preview it={first} className="h-full w-full object-cover" />}
                  {p.items.length > 1 && <span className="absolute right-1 top-1 rounded bg-black/60 px-1.5 text-xs text-white">1/{p.items.length}</span>}
                  {first?.kind === 'video' && <span className="absolute bottom-1 left-1 rounded bg-black/60 px-1.5 text-xs text-white">▶ видео</span>}
                </button>
                <div className="flex flex-1 flex-col items-center justify-center gap-1">
                  <Qr url={p.phone_url} size={140} />
                  <span className="text-[11px] text-muted">сканируй телефоном</span>
                </div>
              </div>
              <p className="mt-2 truncate text-sm font-medium" title={p.title ?? undefined}>
                {n + 1}. {p.title || p.caption?.split('\n')[0] || 'Без названия'}
              </p>
              <div className="mt-2 flex gap-2">
                <button className={`${btnCls} flex-1`} onClick={() => setOpen(p)}>
                  Открыть
                </button>
                <button className={`${btnCls} flex-1 !border-green-600 !bg-green-600 text-white`} disabled={busy === p.id} onClick={() => void published(p)}>
                  {busy === p.id ? '…' : '✓ Опубликовано'}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {open && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4" onClick={() => setOpen(null)}>
          <div className="my-8 w-full max-w-3xl rounded-xl bg-white p-5" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs text-muted">{label(open.account)}</p>
                <h3 className="text-lg font-semibold">{open.title || 'Пост'}</h3>
              </div>
              <button className={btnCls} onClick={() => setOpen(null)}>
                ✕
              </button>
            </div>

            <div className="mt-4 flex gap-4">
              <div className="flex-1">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {open.items.map((it, i) =>
                    it.kind === 'video' ? (
                      <video key={i} src={it.url} controls playsInline className="w-full rounded-lg bg-black" />
                    ) : (
                      // eslint-disable-next-line @next/next/no-img-element
                      <a key={i} href={it.url} target="_blank" rel="noreferrer">
                        <img src={it.url} alt="" className="w-full rounded-lg" />
                      </a>
                    )
                  )}
                </div>
                {open.cover && (
                  <div className="mt-3">
                    <p className="mb-1 text-xs font-medium text-muted">Обложка</p>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={open.cover.url} alt="" className="h-40 rounded-lg" />
                  </div>
                )}
              </div>
              <div className="flex shrink-0 flex-col items-center gap-1">
                <Qr url={open.phone_url} size={160} />
                <button className="text-xs text-accent hover:underline" onClick={() => void doCopy('link', open.phone_url)}>
                  {copied === 'link' ? '✓ ссылка скопирована' : 'скопировать ссылку'}
                </button>
              </div>
            </div>

            {([
              ['overlay', 'Текст на фото / видео', open.overlay],
              ['caption', 'Подпись к посту', open.caption],
            ] as const).map(([k, title, text]) =>
              text ? (
                <div key={k} className="mt-4">
                  <div className="mb-1 flex items-center justify-between">
                    <p className="text-sm font-medium">{title}</p>
                    <button className={btnCls} onClick={() => void doCopy(k, text)}>
                      {copied === k ? '✓ Скопировано' : 'Скопировать'}
                    </button>
                  </div>
                  <pre className="whitespace-pre-wrap rounded-lg border border-edge bg-gray-50 p-3 font-sans text-sm">{text}</pre>
                </div>
              ) : null
            )}

            {open.music && open.music.length > 0 && (
              <div className="mt-4">
                <p className="mb-1 text-sm font-medium">Рекомендованная музыка</p>
                <ul className="space-y-1">
                  {open.music.map((t, i) => (
                    <li key={i} className="flex items-center justify-between gap-2 rounded-lg border border-edge bg-gray-50 px-3 py-2 text-sm">
                      <span>🎵 {t}</span>
                      <button className={btnCls} onClick={() => void doCopy(`music${i}`, t)}>
                        {copied === `music${i}` ? '✓ Скопировано' : 'Скопировать'}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="mt-5 flex justify-end">
              <button className={`${btnCls} !border-green-600 !bg-green-600 text-white`} disabled={busy === open.id} onClick={() => void published(open)}>
                ✓ Опубликовано
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
