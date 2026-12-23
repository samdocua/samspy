-- SamSpy — migration 040: «По конкурентам» — Russian translation of the text on screen (2026-12-23)
-- screen_ru: the text in Russian (Gemini), shown as a hover tip in the tab and put into the Sheet.
-- Worker kind 'trackru' translates rows that have a text but no translation yet, in batches.
alter table track_reels add column if not exists screen_ru text;
alter table track_reels add column if not exists ru_claimed_at timestamptz;
alter table track_reels add column if not exists ru_error text;
create index if not exists track_reels_ru on track_reels (ru_claimed_at) where screen_ru is null;

create or replace function public.claim_track_ru(n integer)
returns table(id uuid, screen_text text)
language sql security definer set search_path = public as $$
  update track_reels r set ru_claimed_at = now()
  where r.id in (
    select q.id from track_reels q
    where q.screen_ru is null and not q.screen_wanted and coalesce(q.screen_norm, '') <> '' and q.ru_error is null
      and (q.ru_claimed_at is null or q.ru_claimed_at < now() - interval '5 minutes')
    order by q.posted_at desc
    limit n for update skip locked)
  returning r.id, r.screen_text;
$$;

-- tick: + kind 'trackru'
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
