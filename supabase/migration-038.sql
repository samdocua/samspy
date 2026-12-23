-- SamSpy — migration 038: «Разбор видео» (/api/video/analyze) — call log (2026-12-23)
-- Only the fact of each call: no videos, links, questions or answers.
create table if not exists video_calls (
  id            uuid primary key default gen_random_uuid(),
  created_at    timestamptz not null default now(),
  model         text not null,
  videos        integer,
  seconds       numeric(8,2),
  fps           numeric(5,2),
  frames        integer,
  transport     text,                       -- inline | files_api
  input_tokens  integer,
  output_tokens integer,
  cost_usd      numeric(10,6),
  ms            integer,
  ok            boolean not null default true,
  error         text,
  via           text not null default 'api' -- api (Bearer) | ui | test (worker secret)
);
alter table video_calls enable row level security;
create index if not exists video_calls_created on video_calls (created_at desc);
