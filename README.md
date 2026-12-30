# next-train

Lightweight Garmin Connect IQ watch app and zero-build mobile web view displaying the next two departures for **Transilien Line R** (`Bourron-Marlotte-Grez` and `Paris Gare de Lyon`).

See [`SPEC.md`](SPEC.md) for the functional scope, JSON data contract, UX layouts, and roadmap.

## Structure

- `supabase/functions/transilien-next/` — Supabase Edge Function (Deno / TypeScript) querying the PRIM Île-de-France Mobilités API and returning a minimal JSON payload with CORS enabled.
- `web/` — Zero-build static mobile web client (vanilla HTML/CSS/JS) ready for direct Netlify deployment.
- `watch/` — Garmin Connect IQ (Monkey C) project targeting **Forerunner 165 Music** (`fr165m`) and **vívoactive 5** (`vivoactive5`).

## Local Setup

1. **Backend (`transilien-next`)**
   - Copy `supabase/.env.example` to `supabase/.env` and set `PRIM_API_KEY` (never commit secrets).
   - Set the production secret in Supabase: `supabase secrets set PRIM_API_KEY=<your-key>`.
   - Type-check: `deno check supabase/functions/transilien-next/index.ts`.
   - Serve locally: `supabase functions serve transilien-next --env-file supabase/.env`.

2. **Web client (`web/`)**
   - Open `web/index.html` or serve `web/` with any static HTTP server.
   - Deploy directly from `web/` on Netlify (no build command required).

3. **Watch app (`watch/`)**
   - Install the Garmin Connect IQ SDK (and download `fr165m` and `vivoactive5` via SDK Manager).
   - Generate a developer signing key (`.der`) outside the repository.
   - Add a launcher icon drawable before compiling/sideloading `.prg` builds to the watches.
