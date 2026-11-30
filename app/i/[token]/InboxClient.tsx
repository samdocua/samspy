// SamSpy — phone page «С iPhone на комп» (client)
//
// Paste an Instagram link (post, Reels, carousel) → «Отправить на комп». The server downloads the
// whole post (video, photos, caption) and it shows up in «Файлообмен» on the computer. A link in
// the clipboard is picked up by «Вставить из буфера» (iOS asks once). Sent links of this visit
// are listed with their result.
//
// Version history:
//   v0.1.0 (2026-11-29) — initial.
//   v0.1.1 (2026-11-29) — accepts share links instagram.com/share/<id>; the link is trimmed of
//                         spaces and line breaks before the check.
//   v0.2.0 (2026-11-30) — «Просто ссылка»: any link or text (profile, site …) sent as is.
'use client';

import { useState } from 'react';

interface Sent {
  url: string;
  state: 'sending' | 'done' | 'error';
  note: string;
}

const IG = /instagram\.com\/(?:[\w.]+\/)?(?:share\/(?:(?:p|reel|reels|tv)\/)?|p\/|reels?\/|tv\/)[\w-]{5,}/i;

export default function InboxClient({ token }: { token: string }) {
  const [url, setUrl] = useState('');
  const [sent, setSent] = useState<Sent[]>([]);
  const [hint, setHint] = useState<string | null>(null);
  const [plain, setPlain] = useState('');
  const [plainNote, setPlainNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [plainBusy, setPlainBusy] = useState(false);

  async function pastePlain() {
    setPlainNote(null);
    try {
      const t = (await navigator.clipboard.readText()).trim();
      if (t) setPlain(t);
      else setPlainNote({ ok: false, text: 'Буфер пуст.' });
    } catch {
      setPlainNote({ ok: false, text: 'Не дали доступ к буферу — зажми поле и выбери «Вставить».' });
    }
  }

  async function sendPlain() {
    const text = plain.trim();
    if (!text) return;
    setPlainBusy(true);
    setPlainNote(null);
    try {
      const res = await fetch(`/api/i/${token}/link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`);
      setPlain('');
      setPlainNote({ ok: true, text: 'На компе ✓' });
    } catch (e) {
      setPlainNote({ ok: false, text: (e as Error).message });
    } finally {
      setPlainBusy(false);
    }
  }

  async function paste() {
    setHint(null);
    try {
      const t = (await navigator.clipboard.readText()).trim();
      if (t) setUrl(t);
      else setHint('Буфер пуст.');
    } catch {
      setHint('Не дали доступ к буферу — зажми поле и выбери «Вставить».');
    }
  }

  async function send() {
    const link = url.replace(/\s+/g, '');
    if (!IG.test(link)) {
      setHint('Нужна ссылка на пост или Reels из Instagram («Поделиться» → «Копировать ссылку»).');
      return;
    }
    setHint(null);
    setUrl('');
    setSent((s) => [{ url: link, state: 'sending', note: 'Скачиваю…' }, ...s]);
    const upd = (p: Partial<Sent>) => setSent((s) => s.map((x) => (x.url === link && x.state === 'sending' ? { ...x, ...p } : x)));
    try {
      const res = await fetch(`/api/i/${token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: link }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`);
      if (j.ok) upd({ state: 'done', note: `На компе ✓ ${j.files} ${j.files === 1 ? 'файл' : 'файла(ов)'}${j.owner ? ` · @${j.owner}` : ''}` });
      else throw new Error(j.error ?? 'не получилось');
    } catch (e) {
      upd({ state: 'error', note: (e as Error).message });
    }
  }

  return (
    <main className="mx-auto max-w-md px-4 pb-16 pt-8">
      <h1 className="text-xl font-semibold">На комп</h1>
      <p className="mt-1 text-sm text-muted">Пост или Reels из Instagram — скачается целиком (видео, фото, подпись) и появится на компе во вкладке «Файлообмен».</p>

      <textarea
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        rows={3}
        inputMode="url"
        placeholder="https://www.instagram.com/reel/…"
        className="mt-5 w-full resize-none rounded-xl border border-edge bg-white px-3 py-3 text-[16px] outline-none focus:border-accent"
      />
      <div className="mt-3 flex gap-2">
        <button onClick={() => void paste()} className="h-12 flex-1 rounded-xl border border-edge bg-white text-base font-medium">
          Вставить из буфера
        </button>
        <button
          onClick={() => void send()}
          disabled={!url.trim()}
          className="h-12 flex-1 rounded-xl bg-accent text-base font-semibold text-white disabled:opacity-50"
        >
          Отправить
        </button>
      </div>
      {hint && <p className="mt-2 text-sm text-red-600">{hint}</p>}

      {sent.length > 0 && (
        <ul className="mt-6 space-y-2">
          {sent.map((s, i) => (
            <li key={`${s.url}-${i}`} className="rounded-xl border border-edge bg-white px-3 py-2">
              <p className="truncate font-mono text-xs text-muted">{s.url.replace(/^https?:\/\/(www\.)?/, '')}</p>
              <p className={`mt-0.5 text-sm ${s.state === 'error' ? 'text-red-600' : s.state === 'done' ? 'text-green-700' : ''}`}>
                {s.state === 'sending' ? '⏳ ' : ''}
                {s.note}
              </p>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-10 border-t border-edge pt-6">
        <h2 className="text-lg font-semibold">Просто ссылка</h2>
        <p className="mt-1 text-sm text-muted">Профиль, сайт, любая ссылка или текст — придёт на комп как есть, ничего не скачивается.</p>
        <textarea
          value={plain}
          onChange={(e) => setPlain(e.target.value)}
          rows={2}
          placeholder="https://www.instagram.com/username"
          className="mt-4 w-full resize-none rounded-xl border border-edge bg-white px-3 py-3 text-[16px] outline-none focus:border-accent"
        />
        <div className="mt-3 flex gap-2">
          <button onClick={() => void pastePlain()} className="h-12 flex-1 rounded-xl border border-edge bg-white text-base font-medium">
            Вставить из буфера
          </button>
          <button
            onClick={() => void sendPlain()}
            disabled={!plain.trim() || plainBusy}
            className="h-12 flex-1 rounded-xl bg-gray-900 text-base font-semibold text-white disabled:opacity-50"
          >
            {plainBusy ? '…' : 'Отправить'}
          </button>
        </div>
        {plainNote && <p className={`mt-2 text-sm ${plainNote.ok ? 'text-green-700' : 'text-red-600'}`}>{plainNote.text}</p>}
      </div>

      <p className="mt-8 text-xs text-muted">Совет: «Поделиться» → «На экран Домой», чтобы открывать эту страницу одной иконкой.</p>
    </main>
  );
}
