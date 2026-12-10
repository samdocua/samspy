// SamSpy — FromPhoneView («Файлообмен» → «С iPhone на комп»)
//
// Right: a permanent QR of the phone page /i/<token> (scan once, keep it on the Home Screen),
// «Сменить QR» makes a new key and the old link stops working; a field to paste a link right here.
// Left: posts sent from the phone, newest first, refreshed every few seconds while the tab is
// open: author, caption with «Скопировать подпись», every file (video / photo / carousel) with
// «Скачать» and «Скачать все». Files are cleaned of metadata in the browser before saving
// (lib/media/clean.ts) and named author_code_01.mp4. Kept 7 days, «✕» deletes now.
//
// Version history:
//   v0.1.0 (2026-11-29) — initial.
//   v0.2.0 (2026-11-30) — «Ссылки с айфона» above the posts: links / text sent with «Просто ссылка»
//                         (Instagram profile shown as @name), «Скопировать», ✕.
//   v0.3.0 (2026-12-10) — «📱 Из галереи» posts (photos / videos uploaded from the phone's gallery):
//                         downloaded as they are, without metadata cleaning; «⏳ Загружается с телефона…».
'use client';

import { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { cleanMedia } from '@/lib/media/clean';
import type { InboxFile, InboxLink, InboxPost } from '@/lib/inbox';

const btnCls = 'rounded-lg border border-edge bg-white px-3 py-1.5 text-sm font-medium disabled:opacity-40';

async function saveClean(f: InboxFile, raw = false) {
  const res = await fetch(f.url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const blob = await res.blob();
  if (raw) {
    // gallery files: as they came from the phone
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = f.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    return;
  }
  const r = await cleanMedia(new File([blob], f.name, { type: blob.type || (f.kind === 'video' ? 'video/mp4' : 'image/jpeg') }));
  const name = f.name.replace(/\.\w+$/, `.${r.ext}`);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(r.blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/** A short label: Instagram / TikTok profile → @name, other links → host + path, text as is. */
function linkLabel(text: string): { label: string; href: string | null } {
  const t = text.trim();
  let u: URL | null = null;
  try {
    u = new URL(/^https?:\/\//i.test(t) ? t : /^[\w-]+(\.[\w-]+)+\//.test(t) ? `https://${t}` : '');
  } catch {
    u = null;
  }
  if (!u || /\s/.test(t)) return { label: t, href: null };
  const host = u.hostname.replace(/^www\.|^m\./, '');
  const parts = u.pathname.split('/').filter(Boolean);
  if ((host === 'instagram.com' || host === 'threads.net') && parts.length === 1 && !['p', 'reel', 'reels', 'tv', 'stories'].includes(parts[0]))
    return { label: `@${parts[0]} · ${host === 'instagram.com' ? 'Instagram' : 'Threads'}`, href: u.toString() };
  if (host === 'tiktok.com' && parts[0]?.startsWith('@') && parts.length === 1) return { label: `${parts[0]} · TikTok`, href: u.toString() };
  const path = decodeURIComponent(u.pathname.replace(/\/$/, ''));
  return { label: `${host}${path.length > 60 ? `${path.slice(0, 60)}…` : path}`, href: u.toString() };
}

const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return 'только что';
  if (m < 60) return `${m} мин назад`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} ч назад`;
  return new Date(iso).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' });
};

export default function FromPhoneView({ visible }: { visible: boolean }) {
  const [token, setToken] = useState<string | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [posts, setPosts] = useState<InboxPost[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState('');
  const [sending, setSending] = useState(false);
  const [busy, setBusy] = useState<string | null>(null); // file url / post id being saved
  const [copied, setCopied] = useState<string | null>(null);
  const [links, setLinks] = useState<InboxLink[]>([]);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/inbox', { cache: 'no-store' });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      setToken(j.token);
      setPosts(j.posts ?? []);
      setLinks(j.links ?? []);
      setError(null);
    } catch (e) {
      setError(`Не загрузилось: ${(e as Error).message}`);
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    void load();
    const t = setInterval(() => document.visibilityState === 'visible' && void load(), 4000);
    return () => clearInterval(t);
  }, [visible, load]);

  useEffect(() => {
    if (!token) return;
    void QRCode.toDataURL(`${window.location.origin}/i/${token}`, { width: 360, margin: 1 }).then(setQr);
  }, [token]);

  async function rotate() {
    if (!confirm('Сделать новый QR? Старая ссылка на айфоне перестанет работать — отсканируешь заново.')) return;
    const r = await fetch('/api/inbox/rotate', { method: 'POST' });
    const j = await r.json();
    if (r.ok) setToken(j.token);
  }

  async function sendHere() {
    if (!link.trim()) return;
    setSending(true);
    setError(null);
    try {
      const r = await fetch('/api/inbox', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: link.trim() }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      if (j.post?.status === 'error') setError(`Не скачалось: ${j.post.error}`);
      setLink('');
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  }

  async function saveOne(f: InboxFile, raw = false) {
    setBusy(f.url);
    try {
      await saveClean(f, raw);
    } catch (e) {
      setError(`${f.name}: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  }

  async function saveAll(p: InboxPost) {
    setBusy(p.id);
    try {
      for (const f of p.files) {
        await saveClean(f, p.source === 'gallery');
        await new Promise((r) => setTimeout(r, 400));
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function copyCaption(p: InboxPost) {
    try {
      await navigator.clipboard.writeText(p.caption ?? '');
      setCopied(p.id);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      /* no clipboard */
    }
  }

  async function remove(p: InboxPost) {
    if (!confirm('Удалить этот пост из полученных?')) return;
    await fetch(`/api/inbox/${p.id}`, { method: 'DELETE' });
    setPosts((x) => x.filter((y) => y.id !== p.id));
  }

  const phoneUrl = token ? `${typeof window !== 'undefined' ? window.location.origin : ''}/i/${token}` : '';

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
      {/* ---------------- left: received posts ---------------- */}
      <div className="space-y-4">
        {error && <p className="text-sm text-red-600">{error}</p>}
        {links.length > 0 && (
          <div className="rounded-xl border border-edge bg-white p-4">
            <p className="mb-2 text-sm font-medium">Ссылки с айфона</p>
            <ul className="divide-y divide-edge">
              {links.map((l) => {
                const { label, href } = linkLabel(l.text);
                return (
                  <li key={l.id} className="flex items-center justify-between gap-3 py-2">
                    <div className="min-w-0">
                      {href ? (
                        <a href={href} target="_blank" rel="noreferrer" className="block truncate text-sm text-accent hover:underline" title={l.text}>
                          {label}
                        </a>
                      ) : (
                        <p className="whitespace-pre-wrap break-words text-sm">{label}</p>
                      )}
                      <p className="text-xs text-muted">{ago(l.created_at)}</p>
                    </div>
                    <div className="flex shrink-0 gap-2">
                      <button
                        className={btnCls}
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(l.text);
                            setCopied(l.id);
                            setTimeout(() => setCopied(null), 1500);
                          } catch {
                            /* no clipboard */
                          }
                        }}
                      >
                        {copied === l.id ? '✓' : 'Скопировать'}
                      </button>
                      <button
                        className={`${btnCls} text-red-600`}
                        title="Удалить"
                        onClick={async () => {
                          await fetch(`/api/inbox/links/${l.id}`, { method: 'DELETE' });
                          setLinks((x) => x.filter((y) => y.id !== l.id));
                        }}
                      >
                        ✕
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {!posts.length && !links.length && (
          <div className="flex min-h-[240px] items-center justify-center rounded-xl border border-edge bg-white px-8 text-center text-sm text-muted">
            Пока ничего. Отсканируй QR айфоном и отправь пост, Reels или просто ссылку — появится здесь через несколько секунд.
          </div>
        )}
        {posts.map((p) => (
          <div key={p.id} className="rounded-xl border border-edge bg-white p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-medium">
                  {p.source === 'gallery' ? (
                    '📱 Из галереи'
                  ) : (
                    <>
                      {p.owner ? `@${p.owner}` : 'Instagram'}{' '}
                      <a href={p.url} target="_blank" rel="noreferrer" className="font-normal text-muted hover:underline">
                        {p.shortcode}
                      </a>
                    </>
                  )}
                </p>
                <p className="text-xs text-muted">
                  {ago(p.created_at)}
                  {p.status === 'done' && ` · ${p.files.filter((f) => f.kind === 'video').length ? `${p.files.filter((f) => f.kind === 'video').length} видео` : ''}${
                    p.files.filter((f) => f.kind === 'video').length && p.files.filter((f) => f.kind === 'image').length ? ' + ' : ''
                  }${p.files.filter((f) => f.kind === 'image').length ? `${p.files.filter((f) => f.kind === 'image').length} фото` : ''}`}
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                {p.status === 'done' && p.files.length > 1 && (
                  <button className={btnCls} disabled={busy !== null} onClick={() => void saveAll(p)}>
                    {busy === p.id ? 'Сохраняю…' : `Скачать все (${p.files.length})`}
                  </button>
                )}
                {p.status === 'done' && p.files.length === 1 && (
                  <button className={`${btnCls} !border-accent !bg-accent text-white`} disabled={busy !== null} onClick={() => void saveOne(p.files[0], p.source === 'gallery')}>
                    {busy === p.files[0].url ? 'Сохраняю…' : 'Скачать'}
                  </button>
                )}
                <button className={`${btnCls} text-red-600`} onClick={() => void remove(p)} title="Удалить">
                  ✕
                </button>
              </div>
            </div>

            {p.status === 'pending' && <p className="mt-3 text-sm">{p.source === 'gallery' ? '⏳ Загружается с телефона…' : '⏳ Скачиваю с Instagram…'}</p>}
            {p.status === 'error' && <p className="mt-3 text-sm text-red-600">{p.source === 'gallery' ? 'Не загрузилось' : 'Не скачалось'}: {p.error}</p>}
            {p.status === 'done' && p.error && <p className="mt-3 text-sm text-amber-700">{p.error}</p>}

            {p.status === 'done' && (
              <div className="mt-3 flex gap-3 overflow-x-auto pb-1">
                {p.files.map((f) => (
                  <div key={f.url} className="w-40 shrink-0">
                    <div className="aspect-[9/16] overflow-hidden rounded-lg border border-edge bg-black">
                      {f.kind === 'video' ? (
                        <video src={f.url} controls playsInline preload="metadata" className="h-full w-full object-contain" />
                      ) : (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={f.url} alt="" className="h-full w-full object-contain" />
                      )}
                    </div>
                    {p.files.length > 1 && (
                      <button className="mt-1 w-full text-xs text-accent hover:underline disabled:opacity-40" disabled={busy !== null} onClick={() => void saveOne(f, p.source === 'gallery')}>
                        {busy === f.url ? 'Сохраняю…' : `Скачать ${f.name.match(/_(\d+)\.\w+$/)?.[1] ?? ''}`}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}

            {p.caption && (
              <div className="mt-3 rounded-lg bg-gray-50 p-3">
                <div className="mb-1 flex items-center justify-between">
                  <span className="text-xs font-medium text-muted">Подпись</span>
                  <button className="text-xs font-medium text-accent hover:underline" onClick={() => void copyCaption(p)}>
                    {copied === p.id ? '✓ Скопировано' : 'Скопировать подпись'}
                  </button>
                </div>
                <p className="max-h-32 overflow-y-auto whitespace-pre-wrap text-sm leading-snug">{p.caption}</p>
              </div>
            )}
          </div>
        ))}
      </div>

      {/* ---------------- right: QR ---------------- */}
      <div className="space-y-5">
        <div className="rounded-xl border border-edge bg-white p-4 text-center">
          <p className="text-sm font-medium">QR для айфона</p>
          <p className="mt-1 text-xs text-muted">Наведи камеру, открой ссылку и вставь ссылку на пост из Instagram. QR постоянный: можно добавить страницу на экран «Домой».</p>
          {qr ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={qr} alt="QR" className="mx-auto mt-3 w-64" />
          ) : (
            <div className="mx-auto mt-3 h-64 w-64 animate-pulse rounded-lg bg-gray-100" />
          )}
          <div className="mt-3 flex gap-2">
            <a className={`${btnCls} flex-1`} href={phoneUrl || '#'} target="_blank" rel="noreferrer">
              Открыть страницу
            </a>
            <button className={`${btnCls} flex-1`} onClick={() => void rotate()}>
              Сменить QR
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-edge bg-white p-4">
          <p className="mb-2 text-sm font-medium">Или вставь ссылку здесь</p>
          <div className="flex gap-2">
            <input
              value={link}
              onChange={(e) => setLink(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void sendHere()}
              placeholder="https://www.instagram.com/reel/…"
              className="min-w-0 flex-1 rounded-lg border border-edge bg-white px-3 py-2 text-sm outline-none focus:border-accent"
            />
            <button className={btnCls} disabled={sending || !link.trim()} onClick={() => void sendHere()}>
              {sending ? '…' : 'Скачать'}
            </button>
          </div>
          <p className="mt-2 text-xs text-muted">Каждая ссылка — 1 кредит ScrapeCreators (~$0.002). Полученное хранится 7 дней.</p>
        </div>
      </div>
    </div>
  );
}
