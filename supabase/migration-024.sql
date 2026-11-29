-- SamSpy — migration 024: storage usage for «Файлообмен» (2026-11-30)
-- storage_usage(): files and bytes per bucket (storage.objects is not reachable over the API).
-- Only the service role may call it.
create or replace function public.storage_usage()
returns table(bucket text, files bigint, bytes bigint)
language sql security definer set search_path = '' stable as $$
  select bucket_id::text, count(*), coalesce(sum((metadata->>'size')::bigint), 0)::bigint
  from storage.objects group by bucket_id;
$$;
revoke all on function public.storage_usage() from public, anon, authenticated;
grant execute on function public.storage_usage() to service_role;
