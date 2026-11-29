// SamSpy — /i/:token — «С iPhone на комп»: paste an Instagram link on the phone, the post lands
// on the computer (public page, no password: the token from the QR is the key)
//
// Version history:
//   v0.1.0 (2026-11-29) — initial.

import type { Metadata, Viewport } from 'next';
import { createServiceClient } from '@/lib/supabase';
import { checkInboxToken } from '@/lib/inbox';
import InboxClient from './InboxClient';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'На комп',
  robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: 'На комп', statusBarStyle: 'default' },
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1, maximumScale: 1 };

export default async function InboxPage({ params }: { params: { token: string } }) {
  const ok = await checkInboxToken(createServiceClient(), params.token);
  if (!ok) {
    return (
      <main className="mx-auto max-w-md px-5 py-16 text-center">
        <p className="text-lg font-semibold">Ссылка устарела</p>
        <p className="mt-2 text-sm text-muted">Отсканируй QR на компе заново: «Файлообмен» → «С iPhone на комп».</p>
      </main>
    );
  }
  return <InboxClient token={params.token} />;
}
