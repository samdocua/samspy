// SamSpy — ToPhoneView («Файлообмен» → «С компа на iPhone»)
//
// Photos and videos (+ an optional cover image and the post caption) → one link with a QR code.
// Scanned on the iPhone it opens /s/<token>: «Сохранить все в Фото», «Сохранить обложку»,
// «Скопировать подпись».
// Before upload every file is cleaned in the browser (lib/media/clean.ts): no EXIF / GPS /
// device / dates / XMP in photos, no location / device / software / dates in videos; images and
// video are not re-encoded (except rotated or HEIC/WebP photos → fresh JPEG). Files get neutral
// names (01.jpg, 02.mov …). Uploads go straight to storage (signed URLs) with a progress bar.
// Below: recent sendings (7 days) — QR again, open, send to Telegram, delete.
// «Отправить в Telegram»: the same cleaned upload goes to the bot chat of the chosen account
// (i0002 …, bound on the iPhone with «/start i0002»): albums, the cover, the caption to copy.
//
// Version history:
//   v0.1.0 (2026-11-29) — initial.
//   v0.1.1 (2026-11-29) — became the first sub-tab of «Файлообмен» (was FileExchangeView).
//   v0.1.2 (2026-11-30) — «Очистить» next to «Выбрать файлы»: empties files, cover, caption, title
//                         and the QR (asks first if the files were not sent yet). Sent links stay
//                         in «Последние отправки».
//   v0.2.0 (2026-12-02) — «Отправить в Telegram» (account picker, bot setup button), TG in the list.
//   v0.3.0 (2026-12-03) — «Текст на видео / фото» field, apart from the post caption.
//   v0.4.0 (2026-12-03) — the chosen account goes with the upload: the server adds a random famous
//                         place of its city (shown on the phone page and in Telegram, not here).
//   v0.4.1 (2026-12-15) — pasting a spreadsheet cell (Google Sheets / Excel) into «Текст на видео» or
//                         «Подпись»: the cell's CSV quoting is removed — the outer "…" and the doubled
//                         "" inside become the original text.
'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { cleanMedia, mediaKind, type CleanResult, type MediaKind } from '@/lib/media/clean';
import type { ShareListItem } from '@/lib/shares';

/** A spreadsheet cell copied with line breaks or quotes comes as "…" with every " doubled — undo it. */
function unquoteCell(t: string): string {
  const s = t.replace(/\r\n?/g, '\n').trim();
  if (s.length < 2 || !s.startsWith('"') || !s.endsWith('"')) return t;
  const inner = s.slice(1, -1);
  if (inner.replace(/""/g, '').includes('"')) return t; // a lone " inside: not a quoted cell
  return inner.replace(/""/g, '"');
}

/** onPaste: put the unquoted text where iOS / the browser would paste. */
function pasteUnquoted(e: React.ClipboardEvent<HTMLTextAreaElement>, set: (v: string) => void) {
  const raw = e.clipboardData.getData('text');
  const clean = unquoteCell(raw);
  if (clean === raw) return;
  e.preventDefault();
  const el = e.currentTarget;
  set(el.value.slice(0, el.selectionStart) + clean + el.value.slice(el.selectionEnd));
}

const MAX_FILES = 20;
const CAPTION_MAX = 2200;

interface TgInfo {
  enabled: boolean;
  bot: string | null;
  webhook_ok: boolean;
  labels: { label: string; tg_user: string | null }[];
  error?: string;
}

interface Item {
  id: string;
  file: File;
  kind: MediaKind;
  url: string; // object URL for the preview
}

type Stage = { step: 'clean'; done: number; total: number } | { step: 'upload'; pct: number } | null;

const btnCls = 'rounded-lg border border-edge bg-white px-4 py-2 text-sm font-medium disabled:opacity-40';
const inputCls = 'w-full rounded-lg border border-edge bg-white px-3 py-2 text-sm outline-none focus:border-accent';

let seq = 0;
const newId = () => `f${Date.now().toString(36)}${(seq++).toString(36)}`;
const mb = (n: number) => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} МБ`;

function put(url: string, body: Blob, type: string, onProgress: (loaded: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('PUT', url);
    x.setRequestHeader('Content-Type', type);
    x.upload.onprogress = (e) => onProgress(e.loaded);
    x.onload = () => {
      if (x.status >= 200 && x.status < 300) resolve();
      else {
        let msg = `HTTP ${x.status}`;
        try {
          const j = JSON.parse(x.responseText);
          msg = j.message || j.error || msg;
        } catch {
          /* not JSON */
        }
        if (x.status === 413 || /maximum allowed size|too large/i.test(msg)) msg = 'файл больше лимита хранилища';
        reject(new Error(msg));
      }
    };
    x.onerror = () => reject(new Error('сеть оборвалась'));
    x.send(body);
  });
}

export default function ToPhoneView({ visible }: { visible: boolean }) {
  const [items, setItems] = useState<Item[]>([]);
  const [cover, setCover] = useState<Item | null>(null);
  const [caption, setCaption] = useState('');
  const [overlay, setOverlay] = useState('');
  const [title, setTitle] = useState('');
  const [stage, setStage] = useState<Stage>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ url: string; qr: string; token: string } | null>(null);
  const [tgInfo, setTgInfo] = useState<TgInfo | null>(null);
  const [tgLabel, setTgLabel] = useState('');
  const [tgBusy, setTgBusy] = useState<string | null>(null); // share token being sent
  const [tgNote, setTgNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [recent, setRecent] = useState<ShareListItem[]>([]);
  const [shownQr, setShownQr] = useState<{ token: string; qr: string } | null>(null);
  const [drag, setDrag] = useState(false);
  const dragFrom = useRef<number | null>(null);
  const busy = stage !== null;

  const loadRecent = useCallback(async () => {
    try {
      const r = await fetch('/api/shares?kind=files', { cache: 'no-store' });
      const j = await r.json();
      if (r.ok) setRecent(j.shares ?? []);
    } catch {
      /* list is optional */
    }
  }, []);

  const loadTg = useCallback(async (setup = false) => {
    try {
      const r = await fetch('/api/telegram/setup', { method: setup ? 'POST' : 'GET', cache: 'no-store' });
      const j = await r.json();
      setTgInfo(r.ok ? j : { enabled: false, bot: null, webhook_ok: false, labels: [], error: j.error });
      if (r.ok && j.labels?.length) {
        setTgLabel((cur) => {
          if (cur && j.labels.some((l: { label: string }) => l.label === cur)) return cur;
          let saved = '';
          try {
            saved = localStorage.getItem('samspy.tg.label') ?? '';
          } catch {
            /* private mode */
          }
          return j.labels.some((l: { label: string }) => l.label === saved) ? saved : j.labels[0].label;
        });
      }
    } catch {
      /* optional */
    }
  }, []);

  useEffect(() => {
    if (visible) {
      void loadRecent();
      void loadTg();
    }
  }, [visible, loadRecent, loadTg]);

  // anything changed after an upload → the next send uploads again
  useEffect(() => {
    setResult(null);
  }, [items, cover, caption, overlay, title, tgLabel]);

  async function sendTg(token: string) {
    if (!tgLabel) return;
    setTgBusy(token);
    setTgNote(null);
    try {
      localStorage.setItem('samspy.tg.label', tgLabel);
    } catch {
      /* private mode */
    }
    try {
      const r = await fetch('/api/telegram/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, label: tgLabel }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      setTgNote({ ok: true, text: `✓ Отправлено в Telegram → ${tgLabel}` });
    } catch (e) {
      setTgNote({ ok: false, text: `Telegram: ${(e as Error).message}` });
    } finally {
      setTgBusy(null);
    }
  }

  // previews are object URLs — free them when an item goes
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const coverRef = useRef(cover);
  coverRef.current = cover;
  useEffect(
    () => () => {
      for (const i of itemsRef.current) URL.revokeObjectURL(i.url);
      if (coverRef.current) URL.revokeObjectURL(coverRef.current.url);
    },
    []
  );

  function addFiles(list: FileList | File[]) {
    setError(null);
    setResult(null);
    const add: Item[] = [];
    const skipped: string[] = [];
    for (const file of Array.from(list)) {
      const kind = mediaKind(file);
      if (!kind) {
        skipped.push(file.name);
        continue;
      }
      add.push({ id: newId(), file, kind, url: URL.createObjectURL(file) });
    }
    setItems((prev) => {
      const next = [...prev, ...add];
      if (next.length > MAX_FILES) {
        for (const i of next.slice(MAX_FILES)) URL.revokeObjectURL(i.url);
        setError(`Не больше ${MAX_FILES} файлов за раз — лишние не добавлены.`);
        return next.slice(0, MAX_FILES);
      }
      return next;
    });
    if (skipped.length) setError(`Пропущены (не фото и не видео): ${skipped.join(', ')}`);
  }

  function removeItem(id: string) {
    setItems((prev) => {
      const it = prev.find((i) => i.id === id);
      if (it) URL.revokeObjectURL(it.url);
      return prev.filter((i) => i.id !== id);
    });
  }

  function move(from: number, to: number) {
    if (from === to) return;
    setItems((prev) => {
      const next = [...prev];
      const [it] = next.splice(from, 1);
      next.splice(to, 0, it);
      return next;
    });
  }

  function setCoverFile(file: File | undefined) {
    if (!file) return;
    if (mediaKind(file) !== 'image') {
      setError('Обложка — это картинка (JPEG, PNG, HEIC…).');
      return;
    }
    if (cover) URL.revokeObjectURL(cover.url);
    setCover({ id: newId(), file, kind: 'image', url: URL.createObjectURL(file) });
    setResult(null);
  }

  function clearForm() {
    for (const i of items) URL.revokeObjectURL(i.url);
    if (cover) URL.revokeObjectURL(cover.url);
    setItems([]);
    setCover(null);
    setCaption('');
    setOverlay('');
    setTitle('');
    setResult(null);
    setError(null);
    setTgNote(null);
  }

  /** Cleans and uploads the files once; then shows the QR and/or sends to Telegram. */
  async function generate(thenTg = false) {
    if (!items.length || busy) return;
    if (result) {
      if (thenTg) await sendTg(result.token);
      return;
    }
    setError(null);
    setTgNote(null);
    try {
      // 1. metadata off, in the browser
      const all = [...items, ...(cover ? [cover] : [])];
      const cleaned: CleanResult[] = [];
      for (let k = 0; k < all.length; k++) {
        setStage({ step: 'clean', done: k, total: all.length });
        cleaned.push(await cleanMedia(all[k].file));
      }
      const files = cleaned.slice(0, items.length);
      const coverClean = cover ? cleaned[cleaned.length - 1] : null;

      // 2. a share with signed upload URLs
      setStage({ step: 'upload', pct: 0 });
      const res = await fetch('/api/shares', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'files',
          title: title.trim() || `Файлы ${new Date().toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`,
          caption: caption.trim() || null,
          overlay: overlay.trim() || null,
          account: tgInfo?.labels.length ? tgLabel || null : null,
          exts: files.map((f) => f.ext),
          cover: coverClean?.ext ?? null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      const jobs: { url: string; blob: Blob; type: string; name: string }[] = (data.uploads as { url: string }[]).map((u, i) => ({
        url: u.url,
        blob: files[i].blob,
        type: files[i].type,
        name: `файл ${i + 1}`,
      }));
      if (data.cover && coverClean) jobs.push({ url: data.cover.url, blob: coverClean.blob, type: coverClean.type, name: 'обложка' });

      // 3. upload, 3 at a time, one progress bar by bytes
      const total = jobs.reduce((s, j) => s + j.blob.size, 0) || 1;
      const sent = new Array(jobs.length).fill(0);
      const tick = () => setStage({ step: 'upload', pct: Math.round((sent.reduce((a, b) => a + b, 0) / total) * 100) });
      let next = 0;
      await Promise.all(
        Array.from({ length: Math.min(3, jobs.length) }, async () => {
          while (next < jobs.length) {
            const k = next++;
            const j = jobs[k];
            try {
              await put(j.url, j.blob, j.type, (n) => {
                sent[k] = n;
                tick();
              });
            } catch (e) {
              throw new Error(`${j.name} (${mb(j.blob.size)}): ${(e as Error).message}`);
            }
            sent[k] = j.blob.size;
            tick();
          }
        })
      );

      const url = `${window.location.origin}/s/${data.token}`;
      setResult({ url, token: data.token, qr: await QRCode.toDataURL(url, { width: 360, margin: 1 }) });
      void loadRecent();
      setStage(null);
      if (thenTg) await sendTg(data.token);
    } catch (e) {
      setError(`Не получилось: ${(e as Error).message}`);
      void loadRecent();
    } finally {
      setStage(null);
    }
  }

  async function copyLink(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* no clipboard */
    }
  }

  async function showQr(token: string) {
    if (shownQr?.token === token) return setShownQr(null);
    const url = `${window.location.origin}/s/${token}`;
    setShownQr({ token, qr: await QRCode.toDataURL(url, { width: 300, margin: 1 }) });
  }

  async function removeShare(token: string) {
    if (!confirm('Удалить эту отправку? Ссылка и файлы пропадут.')) return;
    await fetch(`/api/s/${token}`, { method: 'DELETE' });
    if (shownQr?.token === token) setShownQr(null);
    void loadRecent();
  }

  const photos = items.filter((i) => i.kind === 'image').length;
  const videos = items.length - photos;
  const totalSize = items.reduce((s, i) => s + i.file.size, 0) + (cover?.file.size ?? 0);

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
      {/* ---------------- left: files, cover, caption ---------------- */}
      <div className="space-y-5">
        <div
          onDragOver={(e) => {
            if (dragFrom.current !== null) return;
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            if (dragFrom.current !== null) return;
            e.preventDefault();
            setDrag(false);
            if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
          }}
          className={`rounded-xl border-2 border-dashed p-4 transition ${drag ? 'border-accent bg-accent/5' : 'border-edge bg-white'}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium">Фото и видео поста</p>
              <p className="text-xs text-muted">
                Перетащи сюда или выбери · до {MAX_FILES} шт. · порядок меняется перетаскиванием · мета удаляется перед загрузкой
              </p>
            </div>
            <div className="flex gap-2">
            {(items.length > 0 || cover || caption || overlay || title || result) && (
              <button
                className={btnCls}
                disabled={busy}
                onClick={() => {
                  if (items.length && !result && !confirm('Очистить? Файлы ещё не отправлены.')) return;
                  clearForm();
                }}
              >
                Очистить
              </button>
            )}
            <label className={`${btnCls} cursor-pointer`}>
              Выбрать файлы
              <input
                type="file"
                multiple
                accept="image/*,video/*,.mov,.heic"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) addFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>
            </div>
          </div>

          {items.length > 0 && (
            <>
              <div className="mt-4 grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-5">
                {items.map((it, i) => (
                  <div
                    key={it.id}
                    draggable={!busy}
                    onDragStart={(e) => {
                      dragFrom.current = i;
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragEnd={() => (dragFrom.current = null)}
                    onDragOver={(e) => {
                      if (dragFrom.current === null) return;
                      e.preventDefault();
                    }}
                    onDrop={(e) => {
                      if (dragFrom.current === null) return;
                      e.preventDefault();
                      e.stopPropagation();
                      move(dragFrom.current, i);
                      dragFrom.current = null;
                    }}
                    className="group relative aspect-[3/4] cursor-grab overflow-hidden rounded-lg border border-edge bg-gray-100"
                  >
                    {it.kind === 'video' ? (
                      <video src={it.url} muted playsInline preload="metadata" className="h-full w-full object-cover" />
                    ) : (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={it.url} alt="" className="h-full w-full object-cover" />
                    )}
                    <span className="absolute left-1.5 top-1.5 rounded bg-black/60 px-1.5 py-0.5 font-mono text-[11px] text-white">
                      {String(i + 1).padStart(2, '0')}
                      {it.kind === 'video' ? ' ▶' : ''}
                    </span>
                    <span className="absolute bottom-1.5 left-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[11px] text-white">
                      {mb(it.file.size)}
                    </span>
                    {!busy && (
                      <button
                        onClick={() => removeItem(it.id)}
                        title="Убрать"
                        className="absolute right-1.5 top-1.5 hidden h-6 w-6 items-center justify-center rounded-full border border-edge bg-white text-xs text-muted hover:text-gray-900 group-hover:flex"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                ))}
              </div>
              <p className="mt-2 text-xs text-muted">
                {[photos ? `${photos} фото` : '', videos ? `${videos} видео` : ''].filter(Boolean).join(' + ')} · {mb(totalSize)}
              </p>
            </>
          )}
        </div>

        {/* cover */}
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            setCoverFile(e.dataTransfer.files[0]);
          }}
          className="flex items-center gap-4 rounded-xl border border-edge bg-white p-4"
        >
          <div className="flex h-24 w-[72px] shrink-0 items-center justify-center overflow-hidden rounded-lg border border-dashed border-edge bg-gray-50 text-xs text-muted">
            {cover ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={cover.url} alt="" className="h-full w-full object-cover" />
            ) : (
              'нет'
            )}
          </div>
          <div className="flex-1">
            <p className="text-sm font-medium">Обложка <span className="font-normal text-muted">— необязательно</span></p>
            <p className="text-xs text-muted">Отдельная картинка: на телефоне сохраняется своей кнопкой, чтобы выбрать её обложкой в Instagram.</p>
            <div className="mt-2 flex gap-2">
              <label className={`${btnCls} cursor-pointer`}>
                {cover ? 'Заменить' : 'Выбрать'}
                <input
                  type="file"
                  accept="image/*,.heic"
                  className="hidden"
                  onChange={(e) => {
                    setCoverFile(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
              </label>
              {cover && (
                <button
                  className={btnCls}
                  disabled={busy}
                  onClick={() => {
                    URL.revokeObjectURL(cover.url);
                    setCover(null);
                  }}
                >
                  Убрать
                </button>
              )}
            </div>
          </div>
        </div>

        {/* text on the video / photo */}
        <div className="rounded-xl border border-edge bg-white p-4">
          <div className="mb-2 flex items-center justify-between">
            <p className="text-sm font-medium">
              Текст на видео / фото <span className="font-normal text-muted">— накладываешь в редакторе Instagram</span>
            </p>
            <span className={`text-xs ${overlay.length > CAPTION_MAX ? 'text-red-600' : 'text-muted'}`}>
              {overlay.length} / {CAPTION_MAX}
            </span>
          </div>
          <textarea
            value={overlay}
            onChange={(e) => setOverlay(e.target.value)}
            onPaste={(e) => pasteUnquoted(e, setOverlay)}
            rows={4}
            placeholder="Текст, который на телефоне скопируется отдельной кнопкой и вставится поверх ролика"
            className={`${inputCls} resize-y leading-snug`}
          />
        </div>

        {/* caption */}
        <div className="rounded-xl border border-edge bg-white p-4">
          <div className="mb-2 flex items-center justify-between">
            <p className="text-sm font-medium">Подпись к посту</p>
            <span className={`text-xs ${caption.length > CAPTION_MAX ? 'text-red-600' : 'text-muted'}`}>
              {caption.length} / {CAPTION_MAX}
            </span>
          </div>
          <textarea
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            onPaste={(e) => pasteUnquoted(e, setCaption)}
            rows={6}
            placeholder="Текст, который на телефоне скопируется одной кнопкой"
            className={`${inputCls} resize-y leading-snug`}
          />
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Название для себя (необязательно) — видно в списке и на телефоне"
            className={`${inputCls} mt-3`}
          />
        </div>
      </div>

      {/* ---------------- right: QR + recent ---------------- */}
      <div className="space-y-5">
        <div className="rounded-xl border border-edge bg-white p-4">
          <button
            onClick={() => void generate(false)}
            disabled={!items.length || busy || caption.length > CAPTION_MAX || overlay.length > CAPTION_MAX}
            className="h-12 w-full rounded-xl bg-accent text-base font-semibold text-white disabled:opacity-50"
          >
            {stage?.step === 'clean'
              ? `Чищу мету ${stage.done + 1}/${stage.total}…`
              : stage?.step === 'upload'
                ? `Загружаю… ${stage.pct}%`
                : 'Сгенерировать QR'}
          </button>
          {stage?.step === 'upload' && (
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-gray-100">
              <div className="h-full bg-accent transition-all" style={{ width: `${stage.pct}%` }} />
            </div>
          )}
          {!items.length && <p className="mt-2 text-xs text-muted">Добавь хотя бы один файл.</p>}
          {error && <p className="mt-2 text-sm text-red-600">{error}</p>}

          {/* Telegram */}
          <div className="mt-4 border-t border-edge pt-4">
            {!tgInfo ? null : !tgInfo.enabled ? (
              <p className="text-xs text-muted">
                Telegram: создай бота у @BotFather и добавь его токен в Vercel как <code>TELEGRAM_BOT_TOKEN</code>.
                {tgInfo.error ? ` (${tgInfo.error})` : ''}
              </p>
            ) : !tgInfo.webhook_ok ? (
              <button className={`${btnCls} w-full`} onClick={() => void loadTg(true)}>
                Подключить бота @{tgInfo.bot}
              </button>
            ) : !tgInfo.labels.length ? (
              <p className="text-xs text-muted">
                На айфоне открой{' '}
                <a className="text-accent hover:underline" href={`https://t.me/${tgInfo.bot}`} target="_blank" rel="noreferrer">
                  @{tgInfo.bot}
                </a>{' '}
                и напиши <code>/start i0002</code> (название аккаунта).{' '}
                <button className="text-accent hover:underline" onClick={() => void loadTg()}>
                  Обновить
                </button>
              </p>
            ) : (
              <>
                <div className="flex gap-2">
                  <select
                    value={tgLabel}
                    onChange={(e) => setTgLabel(e.target.value)}
                    className="min-w-0 flex-1 rounded-lg border border-edge bg-white px-2 text-sm"
                    title="Аккаунт — чат на айфоне, где боту написали /start <название>"
                  >
                    {tgInfo.labels.map((l) => (
                      <option key={l.label} value={l.label}>
                        {l.label}
                        {l.tg_user ? ` · ${l.tg_user}` : ''}
                      </option>
                    ))}
                  </select>
                  <button
                    onClick={() => void generate(true)}
                    disabled={!items.length || busy || !!tgBusy || caption.length > CAPTION_MAX || overlay.length > CAPTION_MAX}
                    className="h-10 rounded-lg bg-[#229ED9] px-4 text-sm font-semibold text-white disabled:opacity-50"
                  >
                    {tgBusy ? 'Отправляю…' : 'Отправить в Telegram'}
                  </button>
                </div>
                <p className="mt-1 text-xs text-muted">
                  Новый айфон: <code>/start i0003</code> в{' '}
                  <a className="text-accent hover:underline" href={`https://t.me/${tgInfo.bot}`} target="_blank" rel="noreferrer">
                    @{tgInfo.bot}
                  </a>
                  ,{' '}
                  <button className="text-accent hover:underline" onClick={() => void loadTg()}>
                    обновить список
                  </button>
                </p>
              </>
            )}
            {tgNote && <p className={`mt-2 text-sm ${tgNote.ok ? 'text-green-700' : 'text-red-600'}`}>{tgNote.text}</p>}
          </div>

          {result && (
            <div className="mt-4 text-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={result.qr} alt="QR" className="mx-auto w-64" />
              <p className="mt-2 text-xs text-muted">Наведи камеру айфона на код и открой ссылку</p>
              <div className="mt-3 flex gap-2">
                <button className={`${btnCls} flex-1`} onClick={() => void copyLink(result.url)}>
                  {copied ? '✓ Скопировано' : 'Скопировать ссылку'}
                </button>
                <a className={`${btnCls} flex-1 text-center`} href={result.url} target="_blank" rel="noreferrer">
                  Открыть
                </a>
              </div>
              <button className="mt-3 text-sm text-accent hover:underline" onClick={clearForm}>
                Новая отправка
              </button>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-edge bg-white p-4">
          <p className="mb-2 text-sm font-medium">Последние отправки</p>
          {!recent.length && <p className="text-xs text-muted">Пока пусто. Отправки удаляются сами через 7 дней.</p>}
          <ul className="divide-y divide-edge">
            {recent.map((r) => {
              const left = Math.max(0, Math.ceil((new Date(r.expires_at).getTime() - Date.now()) / 86_400_000));
              return (
                <li key={r.token} className="py-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm">{r.title || 'Файлы'}</p>
                      <p className="text-xs text-muted">
                        {[r.photos ? `${r.photos} фото` : '', r.videos ? `${r.videos} видео` : '', r.cover ? 'обложка' : '', r.overlay ? 'текст на видео' : '', r.caption ? 'подпись' : '']
                          .filter(Boolean)
                          .join(' · ')}{' '}
                        · ещё {left} дн.
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-1">
                      <button className="rounded-md border border-edge px-2 py-1 text-xs" onClick={() => void showQr(r.token)}>
                        QR
                      </button>
                      <a className="rounded-md border border-edge px-2 py-1 text-xs" href={`/s/${r.token}`} target="_blank" rel="noreferrer">
                        Открыть
                      </a>
                      {tgInfo?.webhook_ok && !!tgLabel && (
                        <button
                          className="rounded-md border border-edge px-2 py-1 text-xs text-[#229ED9] disabled:opacity-40"
                          disabled={!!tgBusy}
                          title={`Отправить в Telegram → ${tgLabel}`}
                          onClick={() => void sendTg(r.token)}
                        >
                          {tgBusy === r.token ? '…' : 'TG'}
                        </button>
                      )}
                      <button className="rounded-md border border-edge px-2 py-1 text-xs text-red-600" onClick={() => void removeShare(r.token)}>
                        ✕
                      </button>
                    </div>
                  </div>
                  {shownQr?.token === r.token && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={shownQr.qr} alt="QR" className="mx-auto mt-2 w-56" />
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );
}
