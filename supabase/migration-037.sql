-- SamSpy — migration 037: «План» → posts ready for the accounts AI0101 … AI0202 (2026-12-17)
-- A post: its files (photos / videos, in order), an optional cover, the text on the photo / video
-- and the caption. Files live in the bucket 'shares' under posts/<id>/. `token` opens the phone
-- page /s/<token> (the QR in the plan). «✓ Опубликовано» deletes the row and the files.
create table if not exists account_posts (
  id         uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  account    text not null check (account in ('ai0101', 'ai0102', 'ai0201', 'ai0202')),
  token      text not null unique,
  title      text,
  caption    text,
  overlay    text,
  files      text[] not null default '{}',
  cover      text,
  via        text not null default 'api'   -- api (Claude, Bearer token) | ui
);
alter table account_posts enable row level security;
create index if not exists account_posts_account on account_posts (account, created_at);
