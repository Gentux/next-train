-- v5: Server-side PRIM stop-monitoring cache keyed by "<monitoring_ref>|<line_ref>".
-- RLS is enabled with no anon/authenticated policies; all access goes through Edge Functions
-- using SUPABASE_SERVICE_ROLE_KEY. Upsert-in-place without a purge cron.

create table if not exists public.stop_cache (
  cache_key text primary key,
  departures jsonb not null,
  fetched_at timestamptz not null,
  constraint stop_cache_key_length_chk
    check (char_length(cache_key) between 1 and 200),
  constraint stop_cache_departures_array_chk
    check (jsonb_typeof(departures) = 'array')
);

alter table public.stop_cache enable row level security;

grant select, insert, update on table public.stop_cache to service_role;
