-- SamSpy — migration 036: «Совет моделей» (/api/advisor) — call log (2026-12-16)
-- Only the fact of each call: no question, context, images or answer.
create table if not exists advisor_calls (
  id            uuid primary key default gen_random_uuid(),
  created_at    timestamptz not null default now(),
  provider      text not null,             -- claude | gemini | openai
  model         text not null,
  images        integer not null default 0,
  input_tokens  integer,
  output_tokens integer,
  cost_usd      numeric(10,6),
  ms            integer,
  ok            boolean not null default true,
  error         text,                      -- short provider error, never the prompt
  via           text not null default 'api' -- api (Bearer token) | ui
);
alter table advisor_calls enable row level security;
create index if not exists advisor_calls_created on advisor_calls (created_at desc);
