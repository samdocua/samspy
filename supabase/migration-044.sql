-- SamSpy — migration 044: own file intake for the API — /api/uploads (2026-12-29)
-- One row per signed upload link (bucket 'shares', uploads/<id>/<name>). used_at: a post took the
-- file (its cleaned copy lives under posts/<post id>/…); deleted_at: the file is removed (after use,
-- or 30 days after the upload if no post took it — lib/uploads.ts cleanupUploads).
create table if not exists api_uploads (
  id           uuid primary key,
  created_at   timestamptz not null default now(),
  path         text not null,
  filename     text,
  content_type text not null,
  size         bigint,
  used_at      timestamptz,
  deleted_at   timestamptz
);
alter table api_uploads enable row level security;
create index if not exists api_uploads_old on api_uploads (created_at) where deleted_at is null;
