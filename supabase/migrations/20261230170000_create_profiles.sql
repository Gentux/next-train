-- v4: Immutable user profiles identified by a 6-character unambiguous uppercase code.
-- RLS is enabled with no anon/authenticated policies; all access goes through Edge Functions
-- using SUPABASE_SERVICE_ROLE_KEY.

create table if not exists public.profiles (
  code text primary key,
  label text,
  stops jsonb not null,
  created_at timestamptz not null default now(),
  constraint profiles_code_format_chk
    check (code ~ '^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$'),
  constraint profiles_label_length_chk
    check (label is null or char_length(label) <= 60),
  constraint profiles_stops_array_chk
    check (
      jsonb_typeof(stops) = 'array'
      and jsonb_array_length(stops) between 1 and 8
    )
);

alter table public.profiles enable row level security;
