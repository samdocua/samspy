-- SamSpy — migration 025: text on screen of reels (2026-11-30)
-- analysis_posts.screen_text: every text shown on screen in a reel (Gemini reads the whole video;
-- the cover by Claude when the video does not load). screen_wanted queues a reel, the worker
-- (samspy_tick → /api/cron/step?kind=screen) claims a few per call with claim_screen().
alter table analysis_posts add column if not exists screen_text text;
alter table analysis_posts add column if not exists screen_wanted boolean not null default false;
alter table analysis_posts add column if not exists screen_claimed_at timestamptz;
create index if not exists analysis_posts_screen_wanted on analysis_posts (screen_claimed_at) where screen_wanted;

create or replace function public.claim_screen(n integer)
returns table(id uuid, video_url text, display_url text)
language sql security definer set search_path = public as $$
  update analysis_posts p set screen_claimed_at = now()
  where p.id in (
    select q.id from analysis_posts q
    where q.screen_wanted and (q.screen_claimed_at is null or q.screen_claimed_at < now() - interval '5 minutes')
    order by q.screen_claimed_at nulls first
    limit n for update skip locked)
  returning p.id, p.video_url, p.display_url;
$$;
revoke all on function public.claim_screen(integer) from public, anon, authenticated;
grant execute on function public.claim_screen(integer) to service_role;


-- samspy_tick: one 'screen' call per tick while reels wait in the queue
CREATE OR REPLACE FUNCTION public.samspy_tick()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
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
