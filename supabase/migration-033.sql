-- SamSpy — migration 033: raw ScrapeCreators answers for checking endpoint shapes (2026-12-04)
create table if not exists sc_probes (
  id          uuid primary key default gen_random_uuid(),
  path        text not null,
  params      jsonb not null default '{}',
  body        jsonb,
  error       text,
  created_at  timestamptz not null default now(),
  finished_at timestamptz
);
alter table sc_probes enable row level security;
