-- SamSpy — migration 041: «По конкурентам» — shares / saves / reposts by Apify (2026-12-23)
-- The reels tab of ScrapeCreators gives views, likes and comments only. Worker kind 'trackmeta'
-- (one call per group) sends reels older than 2 days to the Apify actor
-- data-slayer/instagram-post-details in runs of up to 25 links (viral ones first), polls the run
-- and saves share_count / save_count / repost_count. Each reel is fetched once (meta_at).
-- A run has a spending cap; when Apify refuses to start (no money) the group pauses 12 h.
alter table track_reels add column if not exists shares integer;
alter table track_reels add column if not exists saves integer;
alter table track_reels add column if not exists reposts integer;
alter table track_reels add column if not exists meta_at timestamptz;
alter table track_reels add column if not exists meta_run_id text;
alter table track_reels add column if not exists meta_tries integer not null default 0;
alter table track_reels add column if not exists meta_error text;
create index if not exists track_reels_meta on track_reels (group_id) where meta_at is null;

alter table track_groups add column if not exists meta_run_id text;
alter table track_groups add column if not exists meta_run_started_at timestamptz;
alter table track_groups add column if not exists meta_locked_until timestamptz;
alter table track_groups add column if not exists meta_paused_until timestamptz;
alter table track_groups add column if not exists meta_error text;

-- tick: + kind 'trackmeta'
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
    union all
    (select 'trackru', id from track_reels
      where screen_ru is null and not screen_wanted and coalesce(screen_norm, '') <> '' and ru_error is null
        and (ru_claimed_at is null or ru_claimed_at < now() - interval '5 minutes')
      limit 2)
    union all
    (select 'trackmeta', id from track_groups
      where (meta_locked_until is null or meta_locked_until < now())
        and (meta_paused_until is null or meta_paused_until < now())
        and (meta_run_id is not null or exists (
          select 1 from track_reels q where q.group_id = track_groups.id and q.meta_at is null
            and q.meta_run_id is null and q.posted_at < now() - interval '2 days')))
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
