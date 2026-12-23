// SamSpy — home page
//   v0.1.0 (2026-11-17) — three tabs; competitors + top live.
//   v0.1.1 (2026-11-17) — logout button (auth).
//   v0.3.0 (2026-11-17) — platform pills (Instagram | TikTok) above the tabs;
//                         each platform has its own three tabs + data.
//   v0.4.0 (2026-11-18) — «Слайды» tab (AI slide generator). Not tied to a
//                         platform, so the platform pills hide on it.
//   v0.5.0 (2026-11-18) — merged «Карусели» tab (Instagram only): carousel slide
//                         texts via Apify + Claude OCR (from the carousels branch).
//   v0.6.0 (2026-11-19) — «→ В слайды»: carousel texts handed to SlidesView; the
//                         carousels tab stays mounted so an open job isn't lost.
//   v0.7.0 (2026-11-20) — «Размножение» tab: one photo → N slightly different AI copies.
//                         Not tied to a platform (pills hidden), stays mounted.
//   v0.8.0 (2026-11-22) — «Анализ» tab (Instagram only): account dossier from a link.
//   v0.9.0 (2026-11-22) — «План» tab: carousel content plan → «Слайды».
//   v0.10.0 (2026-11-29) — «Файлообмен» tab: photos / videos / cover / caption → QR for the iPhone.
//   v0.11.0 (2026-12-04) — «Анализ» for TikTok too (same tab, platform prop).
//   v0.11.1 (2026-12-04) — the «Анализ» block was still hidden on the TikTok pill.
//   v0.12.0 (2026-12-14) — «Персонаж» tab: AI check of AI-character frames (persona QA).
//   v0.13.0 (2026-12-17) — «План» = posts for the accounts AI0101 … AI0202 (PostsPlanView), on both
//                          platform pills; the carousel content plan (PlanView) is no longer shown.
//   v0.14.0 (2026-12-23) — «По конкурентам» = folders of tracked accounts (TrackView), Instagram;
//                          the Virlo competitors view is gone.
'use client';

import { useState } from 'react';
import type { Platform } from '@/lib/types/db';
import TrackView from './components/TrackView';
import TopReelsView from './components/TopReelsView';
import SearchView from './components/SearchView';
import SlidesView from './components/SlidesView';
import CarouselsView from './components/CarouselsView';
import MultiplyView from './components/MultiplyView';
import AnalysisView from './components/AnalysisView';
import PostsPlanView from './components/PostsPlanView';
import FileExchangeView from './components/FileExchangeView';
import PersonaView from './components/PersonaView';
import type { SlidesImport } from '@/lib/carousels/toSlides';

async function logout() {
  await fetch('/api/auth/logout', { method: 'POST' });
  window.location.href = '/login';
}

type Tab = 'competitors' | 'search' | 'top' | 'carousels' | 'analysis' | 'plan' | 'slides' | 'multiply' | 'persona' | 'files';

// tabs not tied to Instagram / TikTok — the platform pills hide on them
const PLATFORMLESS: Tab[] = ['plan', 'slides', 'multiply', 'persona', 'files'];

// platforms: tab shown only for these platforms (omit = all platforms)
const TABS: { id: Tab; label: string; platforms?: Platform[] }[] = [
  { id: 'competitors', label: 'По конкурентам' },
  { id: 'search', label: 'По поисковым запросам' },
  { id: 'top', label: 'Топ' },
  { id: 'carousels', label: 'Карусели', platforms: ['instagram'] },
  { id: 'analysis', label: 'Анализ' },
  { id: 'plan', label: 'План' },
  { id: 'slides', label: 'Слайды' },
  { id: 'multiply', label: 'Размножение' },
  { id: 'persona', label: 'Персонаж' },
  { id: 'files', label: 'Файлообмен' },
];

const PLATFORMS: { id: Platform; label: string }[] = [
  { id: 'instagram', label: 'Instagram' },
  { id: 'tiktok', label: 'TikTok' },
];

export default function Home() {
  const [platform, setPlatform] = useState<Platform>('instagram');
  const [tab, setTab] = useState<Tab>('competitors');
  const [slidesImport, setSlidesImport] = useState<SlidesImport | null>(null);

  return (
    <main className="mx-auto max-w-7xl px-4 py-6">
      {/* brand + logout */}
      <div className="mb-5 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent font-bold text-white">
            S
          </div>
          <h1 className="text-lg font-bold">SamSpy</h1>
        </div>
        <button
          onClick={logout}
          className="text-xs text-muted hover:text-gray-900"
        >
          Выйти
        </button>
      </div>

      {/* platform pills — not shown on the slides / multiply tabs */}
      {!PLATFORMLESS.includes(tab) && (
        <div className="mb-5 flex gap-2">
          {PLATFORMS.map((pf) => {
            const active = platform === pf.id;
            return (
              <button
                key={pf.id}
                onClick={() => {
                  setPlatform(pf.id);
                  // «Карусели» exists only for Instagram
                  const t = TABS.find((x) => x.id === tab);
                  if (t?.platforms && !t.platforms.includes(pf.id)) setTab('competitors');
                }}
                className={`rounded-full px-4 py-1.5 text-sm font-medium transition ${
                  active
                    ? 'bg-accent text-white'
                    : 'border border-edge bg-white text-muted hover:text-gray-900'
                }`}
              >
                {pf.label}
              </button>
            );
          })}
        </div>
      )}

      {/* tabs */}
      <div className="mb-6 flex gap-1 border-b border-edge">
        {TABS.filter((t) => !t.platforms || t.platforms.includes(platform)).map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`border-b-2 px-4 py-2 text-sm transition ${
              tab === t.id
                ? 'border-accent text-gray-900 font-medium'
                : 'border-transparent text-muted hover:text-gray-900'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* content — keyed by platform so switching resets view state */}
      {tab === 'competitors' && (
        <TrackView />
      )}
      {tab === 'search' && <SearchView key={platform} platform={platform} />}
      {tab === 'top' && <TopReelsView key={platform} platform={platform} />}
      {/* carousels stays mounted (keeps an open job + its progress polling) */}
      <div className={tab === 'carousels' && platform === 'instagram' ? '' : 'hidden'}>
        <CarouselsView
          onSendToSlides={(imp) => {
            setSlidesImport(imp);
            setTab('slides');
          }}
        />
      </div>
      {/* analysis stays mounted too (keeps advancing running dossier jobs) */}
      <div className={tab === 'analysis' ? '' : 'hidden'}>
        <AnalysisView platform={platform} />
      </div>
      {/* plan: posts for the accounts, refreshed while visible */}
      <div className={tab === 'plan' ? '' : 'hidden'}>
        <PostsPlanView visible={tab === 'plan'} />
      </div>
      {/* slides stays mounted so generated images survive tab switches */}
      <div className={tab === 'slides' ? '' : 'hidden'}>
        <SlidesView visible={tab === 'slides'} incoming={slidesImport} />
      </div>
      {/* multiply stays mounted too — copies survive tab switches */}
      <div className={tab === 'multiply' ? '' : 'hidden'}>
        <MultiplyView visible={tab === 'multiply'} />
      </div>
      {/* persona check stays mounted — frames and results survive tab switches */}
      <div className={tab === 'persona' ? '' : 'hidden'}>
        <PersonaView />
      </div>
      {/* file exchange stays mounted — picked files survive tab switches */}
      <div className={tab === 'files' ? '' : 'hidden'}>
        <FileExchangeView visible={tab === 'files'} />
      </div>
    </main>
  );
}
