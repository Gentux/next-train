-- Grant minimal required privileges for immutable profile storage to service_role.
-- RLS remains enabled with no anon/authenticated policies.

grant select, insert on table public.profiles to service_role;
