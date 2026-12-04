-- SamSpy — migration 032: «Анализ» for TikTok (2026-12-04)
-- TikTok accounts live in the same tables as «tt:<handle>». TikTok gives shares and saves of every
-- post publicly — kept here (null for Instagram posts).
alter table analysis_posts add column if not exists shares bigint;
alter table analysis_posts add column if not exists saves bigint;
