// SamSpy — StorageUsage: how full the Supabase file storage is («Файлообмен», right column)
//
// One bar for all buckets against the Free plan's 1 GB, the «Файлообмен» part (bucket 'shares':
// sendings to the iPhone + posts received from it) on its own line, the 50 MB per-file limit.
// Turns amber from 70 %, red from 90 %. Refreshes when `refreshKey` changes (after a sending or
// a delete) and when the tab opens.
//
// Version history:
//   v0.1.0 (2026-11-30) — initial.
'use client';

import { useEffect, useState } from 'react';

interface Usage {
  total: number;
  limit: number;
  fileLimit: number;
  buckets: { bucket: string; files: number; bytes: number }[];
}

const LABELS: Record<string, string> = {
  shares: 'Файлообмен',
  analysis: 'Анализ (обложки постов)',
  carousels: 'Карусели',
  'quiz-reels': 'Квиз-рилсы',
};

const fmt = (n: number) =>
  n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(2)} ГБ` : n >= 10 * 1024 ** 2 ? `${Math.round(n / 1024 ** 2)} МБ` : `${(n / 1024 ** 2).toFixed(1)} МБ`;

export default function StorageUsage({ visible, refreshKey }: { visible: boolean; refreshKey?: unknown }) {
  const [u, setU] = useState<Usage | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!visible) return;
    let off = false;
    fetch('/api/storage', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => !off && j && setU(j))
      .catch(() => {});
    return () => {
      off = true;
    };
  }, [visible, refreshKey]);

  if (!u) return null;
  const pct = Math.min(100, (u.total / u.limit) * 100);
  const shares = u.buckets.find((b) => b.bucket === 'shares');
  const color = pct >= 90 ? 'bg-red-500' : pct >= 70 ? 'bg-amber-500' : 'bg-accent';

  return (
    <div className="rounded-xl border border-edge bg-white p-4">
      <div className="flex items-baseline justify-between">
        <p className="text-sm font-medium">Память</p>
        <p className="text-xs text-muted">
          {fmt(u.total)} из {fmt(u.limit)} · {pct < 1 ? pct.toFixed(1) : Math.round(pct)}%
        </p>
      </div>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-gray-100">
        <div className={`h-full ${color}`} style={{ width: `${Math.max(pct, 0.5)}%` }} />
      </div>
      <p className="mt-2 text-xs text-muted">
        Файлообмен: <span className="font-medium text-gray-900">{fmt(shares?.bytes ?? 0)}</span> ({shares?.files ?? 0} файлов) · один файл —
        не больше {fmt(u.fileLimit)}
      </p>
      <button className="mt-1 text-xs text-accent hover:underline" onClick={() => setOpen((x) => !x)}>
        {open ? 'Скрыть' : 'Всё хранилище'}
      </button>
      {open && (
        <ul className="mt-1 space-y-0.5 text-xs text-muted">
          {u.buckets.map((b) => (
            <li key={b.bucket} className="flex justify-between">
              <span>{LABELS[b.bucket] ?? b.bucket}</span>
              <span>
                {fmt(b.bytes)} · {b.files}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
