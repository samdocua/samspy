-- SamSpy — migration 043: «Совет по сценам» (/api/council, MCP) (2026-12-25)
-- One row per scene of a reel being recreated (3–4 s): the original clip, its breakdown and the
-- accepted start frame; one row per check with its verdict, so the models can be reminded of their
-- earlier remarks. Files live in the private bucket 'council'. Everything about a scene is deleted
-- with «forget» (rows cascade, files are removed by the app).

create table if not exists council_scenes (
  id            uuid primary key default gen_random_uuid(),
  created_at    timestamptz not null default now(),
  project       text,                                -- scenes of one reel share it
  title         text,
  stage         text not null default 'frame',       -- frame | video | done
  differences   text,                                -- what is changed on purpose
  breakdown     jsonb not null default '{}'::jsonb,  -- Gemini's description of the original clip
  duration      numeric(6,2),
  ref_frames    integer not null default 0,          -- <id>/ref_0.jpg …
  frame_path    text,                                -- the accepted start frame
  video_path    text,                                -- the accepted video
  spent_usd     numeric(10,6) not null default 0
);
create index if not exists council_scenes_project on council_scenes (project, created_at);

create table if not exists council_checks (
  id            uuid primary key default gen_random_uuid(),
  scene_id      uuid not null references council_scenes(id) on delete cascade,
  created_at    timestamptz not null default now(),
  stage         text not null,                       -- frame | video
  status        text not null default 'running',     -- running | done | error
  accepted      boolean,
  result        jsonb,                               -- verdicts of the models
  error         text,
  cost_usd      numeric(10,6) not null default 0,
  ms            integer
);
create index if not exists council_checks_scene on council_checks (scene_id, created_at);

alter table council_scenes enable row level security;
alter table council_checks enable row level security;

create or replace function public.council_spend(p_scene uuid, p_usd numeric)
returns void language sql security definer set search_path = public as $$
  update council_scenes set spent_usd = spent_usd + p_usd where id = p_scene;
$$;
revoke all on function public.council_spend(uuid, numeric) from public, anon, authenticated;
grant execute on function public.council_spend(uuid, numeric) to service_role;

insert into storage.buckets (id, name, public, file_size_limit)
values ('council', 'council', false, 52428800)
on conflict (id) do nothing;
