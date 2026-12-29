// SamSpy — phone page of a share: slides from «Слайды» or photos / videos from «Файлообмен»
//
// Every photo is a full-quality <img> (long press → «Сохранить в Фото»), every video a player.
// «Сохранить все в Фото» opens the iOS share sheet with every file («Сохранить N объектов»);
// «Сохранить обложку» does the same for the cover alone. The files are fetched when the page
// opens, so the tap itself starts the share (iOS wants it right in the tap). Where sharing files
// is not supported, the button downloads them one by one. «Скопировать подпись» copies the post
// caption. «Удалить» removes the files and the link.
//
// Version history:
//   v0.1.0 (2026-11-26) — initial.
//   v0.2.0 (2026-11-27) — the post caption with «Скопировать подпись».
//   v0.3.0 (2026-11-29) — «Файлообмен»: videos (player, saved with the photos), a separate
//                         cover with «Сохранить обложку», download progress.
//   v0.4.0 (2026-12-03) — «Текст на видео / фото» with its own «Скопировать», above the caption.
//   v0.5.0 (2026-12-03) — «Локация» (place + address of the account's city) with copy buttons.
//   v0.5.1 (2026-12-04) — location hint: type the name, pick the row with this address under it.
//   v0.6.0 (2026-12-17) — a post of «План» (share.plan): no «удалятся через N дн.» and no «Удалить»
//                         (the post goes away with «✓ Опубликовано» on the computer).
//   v0.7.0 (2026-12-29) — «Рекомендованная музыка» of a «План» post: each track with «Скопировать»
//                         (paste it into the Instagram music search).
'use client';

import { useEffect, useState } from 'react';
import type { ShareItem, SharePublic } from '@/lib/shares';

async function fetchFile(it: ShareItem, onBytes: (n: number) => void): Promise<File> {
  const res = await fetch(it.url, { cache: 'force-cache' });
  if (!res.ok || !res.body) throw new Error(String(res.status));
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    onBytes(value.length);
  }
  return new File(chunks as BlobPart[], it.name, { type: it.type });
}

async function shareOrDownload(files: File[]): Promise<boolean> {
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (nav.canShare?.({ files }) && nav.share) {
    try {
      await nav.share({ files });
      return true;
    } catch {
      return false; // closed the sheet
    }
  }
  // no file sharing (desktop browsers): download one by one
  for (const f of files) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f);
    a.download = f.name;
    a.click();
    await new Promise((r) => setTimeout(r, 400));
    URL.revokeObjectURL(a.href);
  }
  return true;
}

const mb = (n: number) => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} МБ`;

export default function ShareClient({ share }: { share: SharePublic }) {
  const isFiles = share.kind === 'files';
  const [files, setFiles] = useState<File[] | null>(null);
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [loaded, setLoaded] = useState(0);
  const [loadErr, setLoadErr] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [deleted, setDeleted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  const photos = share.items.filter((i) => i.kind === 'image').length;
  const videos = share.items.length - photos;

  async function copyTrack(i: number, text: string) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.getElementById(`share-music${i}`) as HTMLInputElement | null;
      ta?.focus();
      ta?.select();
      return;
    }
    setCopied(`music${i}`);
    setTimeout(() => setCopied((c) => (c === `music${i}` ? null : c)), 1500);
  }

  async function copyText(which: 'caption' | 'overlay' | 'place' | 'address') {
    const text =
      (which === 'caption'
        ? share.caption
        : which === 'overlay'
          ? share.overlay
          : which === 'place'
            ? share.location?.name
            : share.location?.address) ?? '';
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // older iOS without clipboard API: select the text so «Копировать» is one tap away
      const ta = document.getElementById(`share-${which}`) as HTMLTextAreaElement | HTMLInputElement | null;
      ta?.focus();
      ta?.select();
      return;
    }
    setCopied(which);
    setTimeout(() => setCopied(null), 2000);
  }

  useEffect(() => {
    let off = false;
    const add = (n: number) => !off && setLoaded((x) => x + n);
    Promise.all(share.items.map((it) => fetchFile(it, add)))
      .then((f) => !off && setFiles(f))
      .catch(() => !off && setLoadErr(true));
    if (share.cover) {
      fetchFile(share.cover, add)
        .then((f) => !off && setCoverFile(f))
        .catch(() => !off && setLoadErr(true));
    }
    return () => {
      off = true;
    };
  }, [share.items, share.cover]);

  async function saveAll() {
    if (!files) return;
    if (await shareOrDownload(files)) {
      setNote(
        videos
          ? 'Готово. Если файлы не появились в «Фото», выбери в меню «Сохранить объекты» / «Сохранить видео».'
          : 'Готово. Если слайды не появились в «Фото», выбери в меню «Сохранить изображения».'
      );
    }
  }

  async function saveCover() {
    if (coverFile && (await shareOrDownload([coverFile]))) setNote('Обложка отправлена в «Фото».');
  }

  async function remove() {
    if (!confirm('Удалить эти файлы и ссылку? Сохранённое в «Фото» останется.')) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/s/${share.token}`, { method: 'DELETE' });
      if (res.ok) setDeleted(true);
      else setNote('Не удалось удалить, попробуй ещё раз.');
    } finally {
      setBusy(false);
    }
  }

  if (deleted) {
    return (
      <main className="mx-auto max-w-md px-5 py-16 text-center">
        <p className="text-lg font-semibold">Удалено</p>
        <p className="mt-2 text-sm text-muted">Файлы и ссылка удалены.</p>
      </main>
    );
  }

  const left = Math.max(0, Math.ceil((new Date(share.expires_at).getTime() - Date.now()) / 86_400_000));
  const what = isFiles
    ? [photos ? `${photos} фото` : '', videos ? `${videos} видео` : ''].filter(Boolean).join(' + ')
    : `${share.items.length} шт.`;
  const allLabel = files
    ? `Сохранить все (${files.length}) в Фото`
    : loadErr
      ? 'Не загрузилось — обнови'
      : `Загружаю… ${loaded ? mb(loaded) : ''}`;

  return (
    <main className="mx-auto max-w-md px-4 pb-16 pt-6">
      <h1 className="text-lg font-semibold">{share.title || (isFiles ? 'Файлы' : 'Слайды')}</h1>
      <p className="mt-1 text-xs text-muted">
        {what}
        {share.plan ? ` · пост ${share.plan.account.toUpperCase()}` : ` · удалятся сами через ${left} дн.`} · фото можно сохранить и по отдельности: зажми пальцем → «Сохранить в Фото»
      </p>

      <div className="sticky top-0 z-10 -mx-4 mt-4 flex gap-2 bg-[#f7f7f8]/95 px-4 py-3 backdrop-blur">
        <button
          onClick={() => void saveAll()}
          disabled={!files}
          className="h-12 flex-1 rounded-xl bg-accent text-base font-semibold text-white disabled:opacity-50"
        >
          {allLabel}
        </button>
        {!share.plan && (
          <button
            onClick={() => void remove()}
            disabled={busy}
            className="h-12 rounded-xl border border-edge bg-white px-4 text-sm font-medium text-red-600 disabled:opacity-50"
          >
            Удалить
          </button>
        )}
      </div>
      {note && <p className="mt-1 text-xs text-muted">{note}</p>}

      {share.location && (
        <div className="mt-3 rounded-xl border border-edge bg-white p-3">
          <p className="mb-2 text-xs font-medium text-muted">📍 Локация — {share.location.city}. Вставь название в поиск «Add location» и выбери строку, где под ним этот адрес</p>
          {(['place', 'address'] as const).map((k) => (
            <div key={k} className="mt-2 flex items-center gap-2">
              <input
                id={`share-${k}`}
                readOnly
                value={k === 'place' ? share.location!.name : share.location!.address}
                className="min-w-0 flex-1 bg-transparent text-[15px] outline-none"
              />
              <button onClick={() => void copyText(k)} className="h-10 shrink-0 rounded-lg bg-gray-900 px-3 text-sm font-semibold text-white">
                {copied === k ? '✓' : k === 'place' ? 'Название' : 'Адрес'}
              </button>
            </div>
          ))}
        </div>
      )}

      {share.overlay && (
        <div className="mt-3 rounded-xl border border-edge bg-white p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-medium text-muted">Текст на видео / фото</span>
            <button
              onClick={() => void copyText('overlay')}
              className="h-10 rounded-lg bg-gray-900 px-4 text-sm font-semibold text-white"
            >
              {copied === 'overlay' ? '✓ Скопировано' : 'Скопировать текст'}
            </button>
          </div>
          <textarea
            id="share-overlay"
            readOnly
            value={share.overlay}
            rows={Math.min(6, share.overlay.split('\n').length + 1)}
            className="w-full resize-none bg-transparent text-[15px] leading-snug outline-none"
          />
        </div>
      )}

      {share.music && share.music.length > 0 && (
        <div className="mt-3 rounded-xl border border-edge bg-white p-3">
          <span className="text-xs font-medium text-muted">Рекомендованная музыка</span>
          <div className="mt-2 space-y-2">
            {share.music.map((t, i) => (
              <div key={i} className="flex items-center gap-2">
                <input id={`share-music${i}`} readOnly value={t} className="h-10 min-w-0 flex-1 bg-transparent text-[15px] outline-none" />
                <button onClick={() => void copyTrack(i, t)} className="h-10 shrink-0 rounded-lg bg-gray-900 px-3 text-sm font-semibold text-white">
                  {copied === `music${i}` ? '✓' : 'Скопировать'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {share.caption && (
        <div className="mt-3 rounded-xl border border-edge bg-white p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-medium text-muted">Подпись к посту</span>
            <button
              onClick={() => void copyText('caption')}
              className="h-10 rounded-lg bg-gray-900 px-4 text-sm font-semibold text-white"
            >
              {copied === 'caption' ? '✓ Скопировано' : 'Скопировать подпись'}
            </button>
          </div>
          <textarea
            id="share-caption"
            readOnly
            value={share.caption}
            rows={Math.min(6, share.caption.split('\n').length + 1)}
            className="w-full resize-none bg-transparent text-[15px] leading-snug outline-none"
          />
        </div>
      )}

      {share.cover && (
        <div className="mt-3 rounded-xl border border-edge bg-white p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-medium text-muted">Обложка</span>
            <button
              onClick={() => void saveCover()}
              disabled={!coverFile}
              className="h-10 rounded-lg bg-gray-900 px-4 text-sm font-semibold text-white disabled:opacity-50"
            >
              Сохранить обложку
            </button>
          </div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={share.cover.url} alt="Обложка" className="w-full rounded-lg" />
        </div>
      )}

      <div className="mt-3 space-y-4">
        {share.items.map((it, i) => (
          <figure key={it.url}>
            <figcaption className="mb-1 font-mono text-xs text-muted">
              {String(i + 1).padStart(2, '0')}
              {it.kind === 'video' ? ' · видео' : ''}
            </figcaption>
            {it.kind === 'video' ? (
              <video src={it.url} controls playsInline preload="metadata" className="w-full rounded-xl border border-edge bg-black" />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={it.url} alt={`Файл ${i + 1}`} className="w-full rounded-xl border border-edge" />
            )}
          </figure>
        ))}
      </div>
    </main>
  );
}
