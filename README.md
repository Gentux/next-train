# next-train

Lightweight Garmin Connect IQ watch app and zero-build mobile web view displaying the next two departures for Île-de-France transit lines (defaults to **Transilien Line R** — `Bourron-Marlotte-Grez` and `Paris Gare de Lyon`, with contextual Melun bus `34`).

See [`SPEC.md`](SPEC.md) for the functional scope, JSON data contract, UX layouts, and roadmap (v1–v5).

## Structure

- `supabase/migrations/` — Postgres schema (`public.profiles` with immutable 6-character codes and `public.stop_cache` for 5-minute server-side PRIM caching; RLS enabled with minimal `service_role` grants).
- `supabase/functions/_shared/` — Shared CORS/JSON helpers (`Cache-Control: no-store`), Haversine/coordinate parsing, PostgREST client, profile validation, zero-dependency stores (`profiles.ts`, `stop_cache.ts`), and test helpers.
- `supabase/functions/transilien-next/` — Edge Function (Deno / TypeScript) split into `prim.ts`, `cards.ts`, `default_stops.ts`, and `index.ts`; queries the PRIM Île-de-France Mobilités API (`stop-monitoring`) with 5-minute server-side caching, bounded upstream concurrency (max 2), structured `429`/`502` errors, partial-failure handling, immutable `?profile=<code>` configs, `?show_optional=true`, GPS filtering/sorting, and hardcoded default fallback (`verify_jwt = true`).
- `supabase/functions/profile/` — Edge Function serving `GET /profile?code=<code>` and immutable `POST /profile` (always generates a new 6-character code).
- `supabase/functions/search/` — Edge Function serving `GET /search?q=<query>` backed by the public IDFM Open Data API, resolving `StopArea` refs and official hex line colors.
- `web/` — Zero-build static mobile web client (`shared.js` config/helpers, `index.html` viewer, `config.html` profile configurator, minimal PWA manifest) configured via `netlify.toml`.
- `watch/` — Garmin Connect IQ (Monkey C) app targeting **Forerunner 165 Music** (`fr165m`) and **vívoactive 5** (`vivoactive5`), both 390×390 px round AMOLED displays.
- `.github/workflows/ci.yml` — Automated checks for Deno Edge Functions and web client syntax/manifest validation.

## Setup & Usage

### 1. Backend (`supabase/`)

- Copy `supabase/.env.example` to `supabase/.env` and set `PRIM_API_KEY` (never commit secrets).
- Type-check, lint, and run unit tests (configured in `deno.json`):
  ```bash
  deno task check
  deno task lint
  deno task test
  ```
- Push database migrations, secret, and deploy all three Edge Functions:
  ```bash
  supabase db push
  supabase secrets set --env-file supabase/.env
  supabase functions deploy transilien-next
  supabase functions deploy profile
  supabase functions deploy search
  ```
- Clients must authenticate using the project's public **publishable** (or legacy `anon`) key via `Authorization: Bearer <key>` / `apikey: <key>`.

### 2. Web Client (`web/`)

- Live URL (temporary): https://next-train-idf.netlify.app/
- Configurator: https://next-train-idf.netlify.app/config.html (search stops & lines, set `primary`/`optional` priority and GPS radius, save to receive a new immutable 6-character code and direct `?profile=<code>` link).
- Zero build step (deployment settings and headers are versioned in `netlify.toml`):
  - **Publish directory:** `web`
  - **Build command:** *(leave empty)*
- Features 45 s auto-refresh while visible (pauses on permanent `400`/`404` errors), request timeouts, no persisted departure cache on cold start (`"Fetching data..."`), up to 10 min of in-session stale countdown adjustment on network failure, optional `show_optional` toggle, and a minimal `manifest.json` PWA setup (persists only the active profile code, `show_optional` flag, and last GPS position in `localStorage`).

### 3. Watch App (`watch/`)

- Install the Garmin Connect IQ SDK (with `fr165m` and `vivoactive5` devices via SDK Manager) and generate a developer signing key outside the repository (e.g. `~/.Garmin/developer_key.der`).
- Copy `watch/source/LocalConfig.mc.example` to `watch/source/LocalConfig.mc` (gitignored) and set `AUTH_TOKEN` to your Supabase **publishable** (or `anon`) key, plus optional `PROFILE_CODE` and `SHOW_OPTIONAL`. This fallback is used on USB-sideloaded `.prg` builds where Garmin Connect's `settings.xml` UI is unavailable (installing via the Connect IQ Store — including a private Beta listing — enables native phone settings).
- Compile both targets (strict type checking; point `MONKEYC` to your installed Connect IQ SDK):
  ```bash
  MONKEYC="$(which monkeyc)" # or ~/.Garmin/ConnectIQ/Sdks/<sdk-version>/bin/monkeyc
  "$MONKEYC" -d fr165m -f watch/monkey.jungle -o watch/bin/next-train-fr165m.prg -y ~/.Garmin/developer_key.der -l 3 -w
  "$MONKEYC" -d vivoactive5 -f watch/monkey.jungle -o watch/bin/next-train-vivoactive5.prg -y ~/.Garmin/developer_key.der -l 3 -w
  ```
- Copy the matching `.prg` into `GARMIN/APPS/` on each watch.
- **Navigation:** swipe left/right to switch direction (`cards`), swipe up/down (or Up/Down buttons on `fr165m`) to switch station (`stops`), tap / Start button to refresh.
