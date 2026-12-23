-- SamSpy — migration 039: «По конкурентам» → groups of tracked accounts (2026-12-23)
-- A group (e.g. «Tethred») holds Instagram accounts; every 2 days the worker collects their reels
-- of the last 3 weeks (ScrapeCreators), Gemini reads the text on screen, the same text (case,
-- spaces, punctuation ignored) is kept once per group (dup_of), and every reel gets its ratio to
-- the account's median views (1× = median). doc_written_at marks texts already put into the
-- group's Google Doc. The old Virlo competitors data is deleted.

create table if not exists track_groups (
  id             uuid primary key default gen_random_uuid(),
  name           text not null unique,
  window_days    integer not null default 21,
  interval_hours integer not null default 48,
  min_ratio      numeric not null default 3,
  doc_id         text,                      -- the group's Google Doc
  created_at     timestamptz not null default now()
);

create table if not exists track_accounts (
  id            uuid primary key default gen_random_uuid(),
  group_id      uuid not null references track_groups(id) on delete cascade,
  username      text not null,
  status        text not null default 'new',   -- new | ok | error
  error         text,
  reels         integer not null default 0,    -- in the window
  median_views  bigint,
  next_run_at   timestamptz not null default now(),
  locked_until  timestamptz,
  last_run_at   timestamptz,
  created_at    timestamptz not null default now(),
  unique (group_id, username)
);

create table if not exists track_reels (
  id                uuid primary key default gen_random_uuid(),
  group_id          uuid not null references track_groups(id) on delete cascade,
  account_id        uuid not null references track_accounts(id) on delete cascade,
  username          text not null,
  shortcode         text not null,
  url               text not null,
  posted_at         timestamptz,
  views             bigint,
  likes             bigint,
  comments          bigint,
  caption           text,
  video_url         text,
  display_url       text,
  screen_text       text,
  screen_norm       text,
  screen_wanted     boolean not null default true,
  screen_claimed_at timestamptz,
  screen_error      text,
  dup_of            uuid references track_reels(id) on delete set null,
  ratio             numeric,
  doc_written_at    timestamptz,
  first_seen_at     timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (group_id, shortcode)
);
create index if not exists track_reels_account on track_reels (account_id, posted_at desc);
create index if not exists track_reels_screen on track_reels (screen_claimed_at) where screen_wanted;
create index if not exists track_reels_norm on track_reels (group_id, screen_norm);

alter table track_groups enable row level security;
alter table track_accounts enable row level security;
alter table track_reels enable row level security;

-- claim reels whose text on screen is still to read
create or replace function public.claim_track_screen(n integer)
returns table(id uuid, video_url text, display_url text)
language sql security definer set search_path = public as $$
  update track_reels r set screen_claimed_at = now()
  where r.id in (
    select q.id from track_reels q
    where q.screen_wanted and (q.screen_claimed_at is null or q.screen_claimed_at < now() - interval '5 minutes')
    order by q.screen_claimed_at nulls first, q.posted_at desc
    limit n for update skip locked)
  returning r.id, r.video_url, r.display_url;
$$;

-- the old Virlo competitors: gone (search reels stay)
delete from reel_snapshots where reel_id in (select id from reels where competitor_id is not null or source = 'competitor');
delete from reels where competitor_id is not null or source = 'competitor';
delete from competitors;

-- tick: + kind 'track' (an account due) and 'trackscreen' (texts on screen)
create or replace function public.samspy_tick()
returns integer language plpgsql security definer set search_path to 'public', 'extensions' as $function$
declare
  base text;
  sec  text;
  r    record;
  n    integer := 0;
  busy integer;
  analysis_slots constant integer := 2;
begin
  select value into base from worker_config where key = 'base_url';
  select value into sec  from worker_config where key = 'secret';
  if base is null or sec is null then return 0; end if;

  select count(*) into busy from analysis_jobs
   where status in ('slides','apify','save','thumbs','stats','comments','texts','tag','breakdown','synth')
     and locked_until > now();

  for r in
    (select 'analysis' as k, id from analysis_jobs
      where status in ('slides','apify','save','thumbs','stats','comments','texts','tag','breakdown','synth')
        and (locked_until is null or locked_until < now())
      order by updated_at
      limit greatest(0, analysis_slots - busy))
    union all
    (select 'carousels', id from carousel_jobs
      where status in ('apify','ocr','check','escalate','stats')
        and (locked_until is null or locked_until < now()))
    union all
    (select 'plan', id from content_plans
      where status = 'generating'
        and (locked_until is null or locked_until < now()))
    union all
    (select 'screen', id from analysis_posts
      where screen_wanted and (screen_claimed_at is null or screen_claimed_at < now() - interval '5 minutes')
      limit 1)
    union all
    (select 'music', id from music_refresh
      where not done and (locked_until is null or locked_until < now()))
    union all
    (select 'track', id from track_accounts
      where next_run_at <= now() and (locked_until is null or locked_until < now())
      order by next_run_at
      limit 3)
    union all
    (select 'trackscreen', id from track_reels
      where screen_wanted and (screen_claimed_at is null or screen_claimed_at < now() - interval '5 minutes')
      limit 2)
  loop
    perform net.http_post(
      url := base || '/api/cron/step?kind=' || r.k || '&id=' || r.id,
      body := '{}'::jsonb,
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-worker-secret', sec),
      timeout_milliseconds := 5000
    );
    n := n + 1;
  end loop;
  return n;
end;
$function$;
