-- SamSpy — migration 026: the sound of posts (2026-11-30)
-- analysis_posts.music: «трек — исполнитель» / «Оригинальный звук · @автор».
-- music_refresh: one dossier whose posts get their sound by paging the feed + Reels tab again
-- (worker kind 'music', lib/analysis/music.ts).
alter table analysis_posts add column if not exists music text;
create table if not exists music_refresh (
  id           uuid primary key default gen_random_uuid(),
  username     text not null,
  job_id       uuid not null,
  since        timestamptz not null,
  feed_cursor  text,
  feed_done    boolean not null default false,
  reels_cursor text,
  reels_done   boolean not null default false,
  pages        integer not null default 0,
  updated      integer not null default 0,
  error        text,
  done         boolean not null default false,
  locked_until timestamptz,
  created_at   timestamptz not null default now()
);
alter table music_refresh enable row level security;
-- samspy_tick gets a 'music' branch: see the function in the database (union with
--   select 'music', id from music_refresh where not done and (locked_until is null or locked_until < now()))
