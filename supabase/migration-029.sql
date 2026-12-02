-- SamSpy — migration 029: «🗑 Удалить всё» in the Telegram bot (2026-12-02)
-- tg_sends: one sending to a chat with every message id it made (albums, cover, caption, the
-- summary with the button), so the button can delete them all (bots: within 48 h).
create table if not exists tg_sends (
  id           uuid primary key default gen_random_uuid(),
  chat_id      bigint not null,
  label        text,
  share_token  text,
  message_ids  bigint[] not null default '{}',
  deleted_at   timestamptz,
  created_at   timestamptz not null default now()
);
alter table tg_sends enable row level security;
