-- SamSpy — migration 027: one-off Apify runs (2026-11-30)
-- A row names an actor and its input; POST /api/cron/apify-run {run_id} (worker secret, started from
-- the database with pg_net) runs it and saves the dataset items or the error here.
create table if not exists apify_runs (
  id          uuid primary key default gen_random_uuid(),
  tag         text,
  actor       text not null,
  input       jsonb not null,
  items       jsonb,
  error       text,
  created_at  timestamptz not null default now(),
  finished_at timestamptz
);
alter table apify_runs enable row level security;
