-- SamSpy — migration 022: «Файлообмен» (2026-11-29)
-- Shares to the phone now carry photos and videos (jpg / png / mp4 / mov) and an optional
-- separate cover image. kind: 'slides' (from «Слайды») | 'files' (the «Файлообмен» tab).
alter table slide_shares add column if not exists cover text;
alter table slide_shares add column if not exists kind text not null default 'slides';
create index if not exists slide_shares_kind_created on slide_shares (kind, created_at desc);
