-- SamSpy — migration 035: «Персонаж» — AI checks of AI-character frames (2026-12-14)
-- Only the fact and the result of each check: no images, no base64.
create table if not exists persona_checks (
  id            uuid primary key default gen_random_uuid(),
  created_at    timestamptz not null default now(),
  provider      text not null,            -- claude | gemini | openai
  model         text not null,
  variant       text,
  accessory     text,
  frames        text[] not null default '{}',
  results       jsonb not null,           -- [{ id, status, issues: [{type, severity, message}] }]
  summary       text,
  input_tokens  integer,
  output_tokens integer,
  cost_usd      numeric(10,6),
  via           text not null default 'ui' -- ui | api (Bearer token)
);
alter table persona_checks enable row level security;
create index if not exists persona_checks_created on persona_checks (created_at desc);
