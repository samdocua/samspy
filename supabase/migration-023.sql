-- SamSpy — migration 023: «Файлообмен» → «С iPhone на комп» (2026-11-29)
-- phone_inboxes: the key of the phone page /i/<token> (QR on the computer); «Сменить QR» puts a
--                new row in place of the old one.
-- inbox_posts:   an Instagram link sent from the phone; the server downloads the whole post
--                (video / photos / carousel + caption) into the bucket 'shares' under inbox/<id>/.
--                Kept 7 days.
create table if not exists phone_inboxes (
  id          uuid primary key default gen_random_uuid(),
  token       text not null unique,
  created_at  timestamptz not null default now()
);
alter table phone_inboxes enable row level security;

create table if not exists inbox_posts (
  id          uuid primary key default gen_random_uuid(),
  url         text not null,
  status      text not null default 'pending',   -- pending | done | error
  error       text,
  owner       text,
  shortcode   text,
  caption     text,
  files       text[] not null default '{}',
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default now() + interval '7 days'
);
alter table inbox_posts enable row level security;
create index if not exists inbox_posts_created on inbox_posts (created_at desc);
