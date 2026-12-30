# next-train

Lightweight Garmin Connect IQ watch app and zero-build mobile web view displaying the next two departures for **Transilien Line R** (`Bourron-Marlotte-Grez` and `Paris Gare de Lyon`).

See [`SPEC.md`](SPEC.md) for the functional scope, JSON data contract, UX layouts, and roadmap.

## Structure

- `supabase/functions/transilien-next/` — Supabase Edge Function (Deno / TypeScript) querying the PRIM Île-de-France Mobilités API (`stop-monitoring`) for Line R (`STIF:Line::C01731:`), with CORS enabled and JWT verification (`verify_jwt = true`).
- `web/` — Zero-build static mobile web client (vanilla HTML/CSS/JS + minimal PWA manifest) ready for direct Netlify deployment.
- `watch/` — Garmin Connect IQ (Monkey C) app targeting **Forerunner 165 Music** (`fr165m`) and **vívoactive 5** (`vivoactive5`), both 390×390 px round AMOLED displays.

## Setup & Usage

### 1. Backend (`supabase/functions/transilien-next`)

- Copy `supabase/.env.example` to `supabase/.env` and set `PRIM_API_KEY` (never commit secrets).
- Type-check and run unit tests:
  ```bash
  deno check supabase/functions/transilien-next/index.ts supabase/functions/transilien-next/index_test.ts
  deno test supabase/functions/transilien-next/index_test.ts
  ```
- Push secret and deploy to Supabase:
  ```bash
  supabase secrets set --env-file supabase/.env
  supabase functions deploy transilien-next
  ```
- Clients must authenticate using the project's public **publishable** (or legacy `anon`) key via `Authorization: Bearer <key>` / `apikey: <key>`.

### 2. Web Client (`web/`)

- Live URL (temporary): https://next-train-idf.netlify.app/
- Zero build step: open locally or deploy on Netlify with:
  - **Publish directory:** `web`
  - **Build command:** *(leave empty)*
- Features 45 s auto-refresh while visible, `localStorage` cache fallback, and a minimal `manifest.json` PWA setup for pinning to a smartphone home screen.

### 3. Watch App (`watch/`)

- Install the Garmin Connect IQ SDK (with `fr165m` and `vivoactive5` devices via SDK Manager) and generate a developer signing key outside the repository (e.g. `~/.Garmin/developer_key.der`).
- Copy `watch/source/LocalConfig.mc.example` to `watch/source/LocalConfig.mc` (gitignored) and set `AUTH_TOKEN` to your Supabase **publishable** (or `anon`) key. This fallback is used on USB-sideloaded `.prg` builds where Garmin Connect settings are unavailable.
- Compile both targets (strict type checking):
  ```bash
  MONKEYC=~/.Garmin/ConnectIQ/Sdks/connectiq-sdk-lin-9.3.1-2026-12-07-7ab200325/bin/monkeyc
  "$MONKEYC" -d fr165m -f watch/monkey.jungle -o watch/bin/next-train-fr165m.prg -y ~/.Garmin/developer_key.der -l 3 -w
  "$MONKEYC" -d vivoactive5 -f watch/monkey.jungle -o watch/bin/next-train-vivoactive5.prg -y ~/.Garmin/developer_key.der -l 3 -w
  ```
- Copy the matching `.prg` into `GARMIN/APPS/` on each watch.
- **Navigation:** swipe left/right to switch direction (`cards`), swipe up/down (or Up/Down buttons on `fr165m`) to switch station (`stops`), tap / Start button to refresh.
