-- SamSpy — migration 024: «С iPhone на комп» → «Просто ссылка» (2026-11-30)
-- Any link or text sent from the phone page (an Instagram profile, a site …); shown on the
-- computer as is, nothing downloaded. Kept 7 days.
create table if not exists inbox_links (
  id          uuid primary key default gen_random_uuid(),
  text        text not null,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default now() + interval '7 days'
);
alter table inbox_links enable row level security;
create index if not exists inbox_links_created on inbox_links (created_at desc);
