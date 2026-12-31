// SamSpy — /s/:token — slides sent «На телефон» or files from «Файлообмен»
// (public page, no password: the token is the key)
//
// Version history:
//   v0.1.0 (2026-11-26) — initial.
//   v0.2.0 (2026-11-29) — «Файлообмен» shares too; neutral title.
//   v0.2.1 (2026-12-31) — fetchCache 'force-no-store': always the current post (caption, title, music).

import type { Metadata } from 'next';
import { createServiceClient } from '@/lib/supabase';
import { getShare } from '@/lib/shares';
import ShareClient from './ShareClient';

export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';
export const revalidate = 0;

export const metadata: Metadata = {
  title: 'SamSpy',
  robots: { index: false, follow: false },
};

export default async function SharePage({ params }: { params: { token: string } }) {
  const share = await getShare(createServiceClient(), params.token);
  if (!share) {
    return (
      <main className="mx-auto max-w-md px-5 py-16 text-center">
        <p className="text-lg font-semibold">Ссылка не найдена</p>
        <p className="mt-2 text-sm text-muted">Файлы удалены или прошло 7 дней.</p>
      </main>
    );
  }
  return <ShareClient share={share} />;
}
