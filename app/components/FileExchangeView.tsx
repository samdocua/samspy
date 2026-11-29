// SamSpy — FileExchangeView («Файлообмен» tab)
//
// Two sub-tabs, switched by pills like Instagram / TikTok:
//   «С компа на iPhone» — photos / videos / cover / caption → QR → saved on the iPhone (ToPhoneView)
//   «С iPhone на комп»  — Instagram link pasted on the iPhone → the whole post here (FromPhoneView)
// Both stay mounted, so picked files and the list survive switching.
//
// Version history:
//   v0.1.0 (2026-11-29) — initial (the whole tab was «С компа на iPhone»).
//   v0.2.0 (2026-11-29) — sub-tabs; «С iPhone на комп» added; the first moved to ToPhoneView.
'use client';

import { useEffect, useState } from 'react';
import ToPhoneView from './ToPhoneView';
import FromPhoneView from './FromPhoneView';

type Sub = 'to' | 'from';
const SUBS: { id: Sub; label: string }[] = [
  { id: 'to', label: 'С компа на iPhone' },
  { id: 'from', label: 'С iPhone на комп' },
];

export default function FileExchangeView({ visible }: { visible: boolean }) {
  const [sub, setSub] = useState<Sub>('to');
  useEffect(() => {
    try {
      if (localStorage.getItem('samspy.files.sub') === 'from') setSub('from');
    } catch {
      /* private mode */
    }
  }, []);

  function pick(s: Sub) {
    setSub(s);
    try {
      localStorage.setItem('samspy.files.sub', s);
    } catch {
      /* private mode */
    }
  }

  return (
    <div>
      <div className="mb-5 flex gap-2">
        {SUBS.map((s) => (
          <button
            key={s.id}
            onClick={() => pick(s.id)}
            className={`rounded-full px-4 py-1.5 text-sm font-medium transition ${
              sub === s.id ? 'bg-accent text-white' : 'border border-edge bg-white text-muted hover:text-gray-900'
            }`}
          >
            {s.label}
          </button>
        ))}
      </div>
      <div className={sub === 'to' ? '' : 'hidden'}>
        <ToPhoneView visible={visible && sub === 'to'} />
      </div>
      <div className={sub === 'from' ? '' : 'hidden'}>
        <FromPhoneView visible={visible && sub === 'from'} />
      </div>
    </div>
  );
}
