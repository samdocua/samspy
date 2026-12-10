-- SamSpy — migration 034: «С iPhone на комп» → «Из галереи» (2026-12-10)
-- inbox_posts.source: 'instagram' (a link, downloaded by the server) | 'gallery' (photos / videos
-- picked in the phone's gallery and uploaded by the phone straight into the bucket 'shares'
-- under inbox/<id>/, as they are — no metadata cleaning).
alter table inbox_posts add column if not exists source text not null default 'instagram';
