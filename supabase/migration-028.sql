-- SamSpy — migration 028: «Файлообмен» → Telegram (2026-12-02)
-- tg_chats: an account label (i0002 …) bound to the Telegram chat of the iPhone that holds it,
-- by «/start i0002» in the bot. One label = one chat (the latest /start wins); a chat may hold
-- several labels.
create table if not exists tg_chats (
  label       text primary key,
  chat_id     bigint not null,
  tg_user     text,
  created_at  timestamptz not null default now()
);
alter table tg_chats enable row level security;
