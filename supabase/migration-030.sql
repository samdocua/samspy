-- SamSpy — migration 030: «Текст на видео / фото» in «Файлообмен» (2026-12-03)
-- slide_shares.overlay: text that goes ON the video / photo in Instagram's editor, kept apart from
-- the post caption; the phone page and the Telegram bot give it its own copy button / message.
alter table slide_shares add column if not exists overlay text;
