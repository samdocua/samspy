// SamSpy — PersonaView («Персонаж»): AI check of an AI character's frames (persona QA)
//
// Drop the frames of one or two variants (e.g. 22 = 11 angles × без очков / в очках). The id and the
// expected angle come from the file name (lib/persona/angles.ts: «01_profile_left.jpg» → 01, strict
// profile, nose to the LEFT edge), the variant from «glasses» / «no_glasses» in the name or folder.
// Frame 03 (front) of each variant is its master reference and is not checked itself.
// Pick providers (Claude + a second opinion Gemini / GPT) → «Проверить»: every image is downscaled in
// the browser (long side ≤ 1024 px, JPEG q85) and sent to /api/persona/check as reference + up to 8
// frames per request, per provider. Result table: frame × provider, status colour, issues;
// «Скопировать отчёт» puts a plain-text report in the clipboard. Images are not stored anywhere.
//
// Version history:
//   v0.1.0 (2026-12-14) — initial.
//   v0.2.0 (2026-12-14) — cheaper: images 1024 px, 8 frames per request; a model choice per provider
//                         (Claude Sonnet / Haiku, Gemini Flash / Flash-Lite) to compare cheap models.
'use client';

import { useEffect, useMemo, useState } from 'react';
import { PERSONA_ANGLES, REFERENCE_ID, parseFrameName } from '@/lib/persona/angles';

type Provider = 'claude' | 'gemini' | 'openai';
type Status = 'ok' | 'warn' | 'fail' | 'error';

interface Issue {
  type: string;
  severity: 'warn' | 'fail';
  message: string;
}
interface Frame {
  key: string;
  name: string;
  id: string;
  expected: string;
  variant: string;
  preview: string; // object URL
  file: File;
}
interface Cell {
  status: Status | 'pending';
  issues: Issue[];
}

const PROVIDERS: { id: Provider; label: string }[] = [
  { id: 'claude', label: 'Claude' },
  { id: 'gemini', label: 'Gemini' },
  { id: 'openai', label: 'GPT' },
];
const CHUNK = 8;
const MAX_SIDE = 1024;
// '' = the server's default model for the provider
const MODEL_CHOICES: Record<Provider, { id: string; label: string }[]> = {
  claude: [
    { id: '', label: 'Sonnet' },
    { id: 'claude-haiku-5-5', label: 'Haiku (дешевле)' },
  ],
  gemini: [
    { id: '', label: 'Flash' },
    { id: 'gemini-3.5-flash-lite', label: 'Flash-Lite (дешевле)' },
  ],
  openai: [{ id: '', label: 'по умолчанию' }],
};
const DEFAULT_ACCESSORY = 'thick glossy black rectangular frame, small silver rivets at outer corners';
const btnCls = 'rounded-lg border border-edge bg-white px-3 py-1.5 text-sm font-medium disabled:opacity-40';
const STATUS_CLS: Record<Cell['status'], string> = {
  ok: 'bg-green-50 text-green-800 border-green-200',
  warn: 'bg-amber-50 text-amber-800 border-amber-200',
  fail: 'bg-red-50 text-red-700 border-red-200',
  error: 'bg-gray-100 text-gray-600 border-gray-200',
  pending: 'bg-white text-muted border-edge',
};
const STATUS_LABEL: Record<Cell['status'], string> = { ok: '✓ ok', warn: '⚠ warn', fail: '✕ fail', error: 'ошибка', pending: '…' };

/** Long side ≤ 1024 px, JPEG q85, as a data URL. */
async function shrink(file: File): Promise<string> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return c.toDataURL('image/jpeg', 0.85);
}

const cellKey = (variant: string, id: string, p: Provider) => `${variant}|${id}|${p}`;

export default function PersonaView() {
  const [frames, setFrames] = useState<Frame[]>([]);
  const [providers, setProviders] = useState<Provider[]>(['claude', 'gemini']);
  const [picked, setPicked] = useState<Record<Provider, string>>({ claude: '', gemini: '', openai: '' });
  const [used, setUsed] = useState<Partial<Record<Provider, string>>>({}); // model that answered
  const [accessory, setAccessory] = useState(DEFAULT_ACCESSORY);
  const [cells, setCells] = useState<Record<string, Cell>>({});
  const [summaries, setSummaries] = useState<string[]>([]);
  const [cost, setCost] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [env, setEnv] = useState<{ keys: Record<Provider, boolean>; models: Record<Provider, string> } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    fetch('/api/persona/check')
      .then((r) => r.json())
      .then(setEnv)
      .catch(() => null);
  }, []);

  const variants = useMemo(() => Array.from(new Set(frames.map((f) => f.variant))).sort(), [frames]);
  const refOf = (v: string) => frames.find((f) => f.variant === v && f.id === REFERENCE_ID);
  const toCheck = (v: string) => frames.filter((f) => f.variant === v && f.id && f.id !== REFERENCE_ID).sort((a, b) => a.id.localeCompare(b.id));

  function addFiles(list: FileList | null) {
    const add = Array.from(list ?? [])
      .filter((f) => f.type.startsWith('image/'))
      .map((file) => {
        const path = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
        const p = parseFrameName(path);
        return { key: `${path}-${file.size}-${Math.random()}`, name: path, ...p, preview: URL.createObjectURL(file), file };
      });
    setFrames((fs) => {
      // the same variant + id replaces the old frame
      const rest = fs.filter((f) => !add.some((a) => a.id && a.id === f.id && a.variant === f.variant));
      return [...rest, ...add].slice(0, 30);
    });
    setCells({});
    setSummaries([]);
    setCost(0);
  }

  function update(key: string, p: Partial<Frame>) {
    setFrames((fs) => fs.map((f) => (f.key === key ? { ...f, ...p } : f)));
  }

  function clearAll() {
    frames.forEach((f) => URL.revokeObjectURL(f.preview));
    setFrames([]);
    setCells({});
    setSummaries([]);
    setCost(0);
    setError(null);
  }

  async function run() {
    setError(null);
    setSummaries([]);
    setCost(0);
    const missingRef = variants.filter((v) => !refOf(v));
    if (missingRef.length) {
      setError(`Нет анфаса 03 для варианта: ${missingRef.join(', ')}`);
      return;
    }
    const noId = frames.filter((f) => !f.id);
    if (noId.length) {
      setError(`Не понял номер кадра (нужно «01_…» в имени): ${noId.map((f) => f.name).join(', ')}`);
      return;
    }
    const active = providers.filter((p) => env?.keys?.[p] !== false);
    if (!active.length) {
      setError('Выбери хотя бы одну модель с заданным ключом.');
      return;
    }
    setBusy(true);
    setUsed({});
    const init: Record<string, Cell> = {};
    for (const v of variants) for (const f of toCheck(v)) for (const p of active) init[cellKey(v, f.id, p)] = { status: 'pending', issues: [] };
    setCells(init);

    try {
      // shrink once
      const small = new Map<string, string>();
      for (const f of frames) small.set(f.key, await shrink(f.file));

      const jobs: (() => Promise<void>)[] = [];
      for (const v of variants) {
        const ref = small.get(refOf(v)!.key)!;
        const list = toCheck(v);
        for (let i = 0; i < list.length; i += CHUNK) {
          const chunk = list.slice(i, i + CHUNK);
          for (const p of active) {
            jobs.push(async () => {
              const set = (c: Record<string, Cell>) => setCells((s) => ({ ...s, ...c }));
              try {
                const res = await fetch('/api/persona/check', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    mode: 'persona',
                    provider: p,
                    model: picked[p] || undefined,
                    reference: ref,
                    variant: v,
                    accessory: v === 'glasses' && accessory.trim() ? accessory.trim() : undefined,
                    images: chunk.map((f) => ({ id: f.id, image: small.get(f.key), expected: f.expected })),
                  }),
                });
                const j = await res.json();
                if (j.skipped) {
                  set(Object.fromEntries(chunk.map((f) => [cellKey(v, f.id, p), { status: 'error', issues: [{ type: 'other', severity: 'warn', message: j.reason }] }])));
                  return;
                }
                if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`);
                if (j.model) setUsed((u) => ({ ...u, [p]: j.model }));
                set(
                  Object.fromEntries(
                    (j.results as { id: string; status: Status; issues: Issue[] }[]).map((r) => [cellKey(v, r.id, p), { status: r.status, issues: r.issues }])
                  )
                );
                if (j.summary) setSummaries((s) => [...s, `${PROVIDERS.find((x) => x.id === p)!.label} · ${v} · ${chunk.map((f) => f.id).join(',')}: ${j.summary}`]);
                if (typeof j.cost_usd === 'number') setCost((c) => c + j.cost_usd);
              } catch (e) {
                set(Object.fromEntries(chunk.map((f) => [cellKey(v, f.id, p), { status: 'error', issues: [{ type: 'other', severity: 'warn', message: (e as Error).message }] }])));
              }
            });
          }
        }
      }
      // 3 requests at a time
      let next = 0;
      await Promise.all(
        Array.from({ length: Math.min(3, jobs.length) }, async () => {
          while (next < jobs.length) await jobs[next++]();
        })
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const shown = providers.filter((p) => Object.keys(cells).some((k) => k.endsWith(`|${p}`)));

  async function copyReport() {
    const lines: string[] = [`Проверка персонажа — ${new Date().toLocaleString('ru-RU')}`];
    lines.push(`Модели: ${shown.map((p) => `${PROVIDERS.find((x) => x.id === p)!.label} (${used[p] ?? env?.models?.[p] ?? '?'})`).join(', ')}`);
    for (const v of variants) {
      lines.push('', `## ${v}`);
      for (const f of toCheck(v)) {
        lines.push(`${f.id} ${PERSONA_ANGLES[f.id]?.file ?? ''}`);
        for (const p of shown) {
          const c = cells[cellKey(v, f.id, p)];
          if (!c) continue;
          const label = PROVIDERS.find((x) => x.id === p)!.label;
          lines.push(`  ${label}: ${c.status}`);
          for (const i of c.issues) lines.push(`    - [${i.severity}/${i.type}] ${i.message}`);
        }
      }
    }
    if (summaries.length) lines.push('', 'Сводки:', ...summaries.map((s) => `- ${s}`));
    if (cost) lines.push('', `Стоимость: $${cost.toFixed(4)}`);
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError('Не удалось скопировать — браузер не дал доступ к буферу.');
    }
  }

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-edge bg-white p-4">
        <h2 className="text-lg font-semibold">Проверка персонажа</h2>
        <p className="mt-1 text-sm text-muted">
          Кадры одного-двух вариантов (11 ракурсов × без очков / в очках). Номер и ракурс берутся из имени файла («01_profile_left.jpg»), вариант — из
          «glasses» / «no_glasses» в имени или папке. Кадр 03 — эталон своего варианта. Картинки нигде не сохраняются.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <label className={`${btnCls} cursor-pointer`}>
            Добавить кадры
            <input type="file" accept="image/*" multiple className="hidden" onChange={(e) => (addFiles(e.target.files), (e.target.value = ''))} />
          </label>
          <label className={`${btnCls} cursor-pointer`}>
            Папкой
            <input
              type="file"
              multiple
              className="hidden"
              // @ts-expect-error — non-standard attribute for picking a folder
              webkitdirectory=""
              onChange={(e) => (addFiles(e.target.files), (e.target.value = ''))}
            />
          </label>
          {frames.length > 0 && (
            <button className={`${btnCls} text-red-600`} onClick={clearAll} disabled={busy}>
              Очистить
            </button>
          )}
          <span className="ml-auto flex items-center gap-3 text-sm">
            {PROVIDERS.map((p) => (
              <label key={p.id} className={`flex items-center gap-1 ${env?.keys?.[p.id] === false ? 'opacity-40' : ''}`} title={env?.models?.[p.id]}>
                <input
                  type="checkbox"
                  checked={providers.includes(p.id)}
                  disabled={busy || env?.keys?.[p.id] === false}
                  onChange={(e) => setProviders((ps) => (e.target.checked ? [...ps, p.id] : ps.filter((x) => x !== p.id)))}
                />
                {p.label}
                {env?.keys?.[p.id] === false && <span className="text-xs">(нет ключа)</span>}
                {MODEL_CHOICES[p.id].length > 1 && (
                  <select
                    value={picked[p.id]}
                    disabled={busy}
                    onChange={(e) => setPicked((m) => ({ ...m, [p.id]: e.target.value }))}
                    className="ml-1 rounded border border-edge bg-white px-1 py-0.5 text-xs"
                  >
                    {MODEL_CHOICES[p.id].map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                )}
              </label>
            ))}
          </span>
        </div>
        {variants.includes('glasses') && (
          <label className="mt-3 block text-sm">
            <span className="text-muted">Аксессуар (вариант glasses):</span>
            <input value={accessory} onChange={(e) => setAccessory(e.target.value)} className="mt-1 w-full rounded-lg border border-edge px-3 py-2 text-sm" />
          </label>
        )}
        <div className="mt-4 flex items-center gap-3">
          <button className={`${btnCls} !border-accent !bg-accent text-white`} disabled={busy || !frames.length} onClick={() => void run()}>
            {busy ? 'Проверяю…' : `Проверить (${variants.reduce((n, v) => n + toCheck(v).length, 0)} кадров)`}
          </button>
          {Object.keys(cells).length > 0 && !busy && (
            <button className={btnCls} onClick={() => void copyReport()}>
              {copied ? '✓ Скопировано' : 'Скопировать отчёт'}
            </button>
          )}
          {cost > 0 && <span className="text-sm text-muted">≈ ${cost.toFixed(4)}</span>}
        </div>
        {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
      </div>

      {variants.map((v) => (
        <div key={v} className="rounded-xl border border-edge bg-white p-4">
          <h3 className="font-semibold">
            {v}{' '}
            <span className="text-sm font-normal text-muted">
              {refOf(v) ? `эталон: ${refOf(v)!.name}` : '— нет кадра 03 (эталон)'}
            </span>
          </h3>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted">
                  <th className="w-24 p-2">Кадр</th>
                  <th className="w-64 p-2">Ожидаемый ракурс</th>
                  {(shown.length ? shown : providers).map((p) => (
                    <th key={p} className="p-2">
                      {PROVIDERS.find((x) => x.id === p)!.label} <span className="font-normal">{used[p] ?? (picked[p] || env?.models?.[p])}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {frames
                  .filter((f) => f.variant === v)
                  .sort((a, b) => (a.id || '99').localeCompare(b.id || '99'))
                  .map((f) => (
                    <tr key={f.key} className="border-t border-edge align-top">
                      <td className="p-2">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={f.preview} alt="" className="h-24 w-20 rounded object-cover" />
                        <p className="mt-1 text-xs">
                          {f.id || '??'} {f.id === REFERENCE_ID && <b>эталон</b>}
                        </p>
                        <p className="max-w-[6rem] truncate text-[10px] text-muted" title={f.name}>
                          {f.name}
                        </p>
                      </td>
                      <td className="p-2">
                        {f.id === REFERENCE_ID ? (
                          <span className="text-xs text-muted">эталон, не проверяется</span>
                        ) : (
                          <textarea
                            value={f.expected}
                            onChange={(e) => update(f.key, { expected: e.target.value })}
                            rows={3}
                            disabled={busy}
                            className="w-full resize-none rounded border border-edge p-1 text-xs"
                          />
                        )}
                      </td>
                      {(shown.length ? shown : providers).map((p) => {
                        const c = cells[cellKey(v, f.id, p)];
                        return (
                          <td key={p} className="p-2">
                            {c && (
                              <div className={`rounded-lg border p-2 ${STATUS_CLS[c.status]}`}>
                                <p className="text-xs font-semibold">{STATUS_LABEL[c.status]}</p>
                                {c.issues.map((i, n) => (
                                  <p key={n} className="mt-1 text-xs leading-snug">
                                    <span className="font-medium">{i.severity === 'fail' ? '✕' : '⚠'} {i.type}:</span> {i.message}
                                  </p>
                                ))}
                              </div>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}

      {summaries.length > 0 && (
        <div className="rounded-xl border border-edge bg-white p-4 text-sm">
          <h3 className="mb-2 font-semibold">Сводки моделей</h3>
          <ul className="space-y-1">
            {summaries.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
