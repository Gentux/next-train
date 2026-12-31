# SPEC.md — `next-train` (Garmin Line R App)

A lightweight Garmin Connect IQ watch app (plus a minimal mobile web view) to display the **next two departures** for **Transilien Line R** at a glance, with zero clutter.

## 1. Goal & Context

* **Need:** Quickly check the next two departure times (in remaining minutes + actual clock time) on specific routes with irregular schedules (e.g., `07:22`, `07:35`, `07:18`).
* **Target Clients:**
  * **Primary:** Garmin Forerunner 165 Music (`fr165m`) and vívoactive 5 (`vivoactive5`).
  * **Secondary:** Smartphone web browser (static mobile web page / minimal PWA).
* **Hardware Constraints (Watch):**
  * No standalone cellular connection: HTTP requests are relayed over Bluetooth via the Garmin Connect phone app.
  * Limited RAM: the watch must only receive a tiny, pre-filtered, pre-computed JSON payload.

## 2. Technical Architecture

```
[Garmin Watch (Monkey C)]      [Mobile Web App (HTML/CSS/JS on Netlify)]
          │  HTTPS via BLE                   │  HTTPS + CORS
          └──────────────┬───────────────────┘
                         ▼
        [Supabase Edge Function (Deno / TypeScript)]
                         │  HTTPS + PRIM API key stored as a secret
                         ▼
        [PRIM Île-de-France Mobilités API (stop-monitoring)]
```

### Components

1. **Backend — Supabase Edge Function (`transilien-next`):**
   * Stores the PRIM API key in Supabase *Secrets* (`PRIM_API_KEY`).
   * Queries the PRIM API (`stop-monitoring`) for the configured stations.
   * Filters passages for the target line and computes remaining minutes, formatted actual departure time, and platform (when available).
   * Returns an ultra-light JSON payload (list of cards).
   * **CORS Support:** Includes `Access-Control-Allow-Origin` headers and handles `OPTIONS` preflight requests so the static web client can query the endpoint directly from a browser.

2. **Phone Configuration (`settings.xml`):**
   * Handled natively by Garmin Connect (no companion mobile app to build).
   * Allows setting the Edge Function URL (and optionally a simple auth token).

3. **Frontend — Garmin Connect IQ App (Monkey C):**
   * Performs a `Communications.makeWebRequest` call.
   * Caches the last valid response to avoid displaying an empty screen during brief Bluetooth drops.
   * Displays cards with simple navigation (physical buttons or touch swipes).

4. **Frontend — Web Client (`web/` on Netlify):**
   * Zero-build static page (`index.html`, vanilla HTML/CSS/JS) deployed on Netlify directly from the repository.
   * Consumes the exact same Supabase Edge Function endpoint and JSON contract.
   * Optional minimal `manifest.json` + icon so it can be pinned to a smartphone home screen like a native app (PWA).
   * Useful early on to visually validate the backend JSON contract before compiling Monkey C code.

## 3. JSON Data Contract (Extensible v1+)

From v1, the Edge Function response uses a generic structure of "stops" and "cards" to avoid breaking the watch or web rendering code in future versions.

```json
{
  "updated_at": "2026-12-28T07:05:00Z",
  "stops": [
    {
      "id": "bourron",
      "name": "Bourron",
      "lat": 48.3422,
      "lon": 2.7106,
      "cards": [
        {
          "title": "Bourron → Paris GdL",
          "line": "R",
          "color": "#FF82B4",
          "next": [18, 78],
          "time": "07:22",
          "platform": "V.A"
        },
        {
          "title": "Bourron → South",
          "line": "R",
          "color": "#FF82B4",
          "next": [12, 42],
          "time": "07:16",
          "platform": null
        }
      ]
    },
    {
      "id": "gdl",
      "name": "Gare de Lyon",
      "lat": 48.8448,
      "lon": 2.3735,
      "cards": [
        {
          "title": "GDL → South",
          "line": "R",
          "color": "#FF82B4",
          "next": [7, 37],
          "time": "07:11",
          "platform": "K"
        }
      ]
    }
  ]
}
```

* **`color`:** Official line hex color (e.g., `#FF82B4` pink/magenta for Line R) used for the line badge/accent on both watch and web screens.
* **`time`:** Formatted real departure clock time (`HH:MM`) for the next train.
* **`platform`:** Platform/track label from PRIM `ArrivalPlatformName` when provided, or `null` otherwise.

## 4. UX & Screen Layouts

### Watch Layout (Garmin Connect IQ)

Optimized for round 390×390 px AMOLED Garmin displays (Forerunner 165 Music `fr165m` and vívoactive 5 `vivoactive5`):

```
      ┌─────────────────┐
     ╱  [R]  Bourron     ╲       ← small / top (line badge in official color + station)
    │     → Paris GdL     │      ← extra small (direction indicator)
    │                     │
    │       12 min        │      ← LARGE (primary info: next departure)
    │     07:22 • V.A     │      ← medium (real time + optional platform)
     ╲                   ╱
      ╲    next: 72m    ╱        ← small / bottom (following departure)
       └───────────────┘
```

* **Line color accent:** A small colored badge or dot using the `color` field next to the station name (e.g., pink/magenta for Line R) for instant visual recognition.
* **Conditional platform:**
  * If `platform` is non-null: `07:22 • V.A`
  * If `platform` is `null`: `07:22` (centered cleanly, no orphan separator).
* **Following departure:** Compact format `next: 72m` to fit comfortably within the bottom curve of the round screen.

#### Watch Navigation (`BehaviorDelegate`)

* Touch swipe is the primary navigation mode on both watches (vívoactive 5 has fewer physical buttons); physical Up/Down buttons are also supported on Forerunner 165 Music.
* **Swipe right / left:** switch direction / secondary line at the same station (`cards`).
* **Swipe down / up (or Down / Up buttons):** switch station (`stops`).

### Mobile Web Layout (`web/index.html`)

* Vertical stack of cards grouped by station, displaying the exact same data (official line color badge, next departure in minutes, real clock time, optional platform, and following departure).
* Manual refresh button plus optional automatic refresh (e.g., every 30–60 s while visible).
* Minimalist dark theme for fast legibility outdoors or early in the morning.

## 5. Functional Roadmap

### v1 — MVP (Hardcoded)

* **Scope:** Line R only, two hardcoded stations (`Bourron-Marlotte-Grez` and `Paris Gare de Lyon`).
* **Goal:** Validate the full pipeline (`PRIM → Supabase → Garmin & Web`) and have a daily-usable tool.
* **Deliverables:**
  * Working Supabase Edge Function with CORS enabled, testable via `curl`.
  * Minimal static web page in `web/` deployed on Netlify.
  * Connect IQ app displaying cards with line color badge, remaining minutes, clock time, optional platform, and left/right (direction) + up/down (station) navigation.
  * Basic network error handling with cached last-known values.

### v2 — GPS Detection

* **Scope:** One-shot GPS lookup at app launch (`Position.getInfo()` on watch, optional Geolocation API on web).
* **Logic:** Distance calculation (Haversine) between current position and station coordinates (`lat`, `lon`).
* **Behavior:**
  * Automatically displays the nearest station first.
  * Keeps manual scrolling to the other stations.
  * *Immediate fallback* to the last known position or default station if GPS fix takes too long (e.g., underground / covered station).

### v3 — Contextual Secondary Lines (e.g., Bus in Melun)

* **Scope:** Conditional secondary stops and lines (e.g., buses in Melun).
* **Logic:** Clients optionally send `?lat=...&lon=...` to the Edge Function (or filter server-side) so secondary cards are only included when the user is in the relevant area.
* **Behavior:** Bus cards do not clutter the screen during regular Bourron ↔ Gare de Lyon commutes.

### v4 — Immutable User Profiles, Configurable Stops & Cold-Start UX

* **Scope:**
  * Replace hardcoded Line R stations with user-configurable primary and optional stops across any IDFM line (Transilien, RER, tram, bus, etc.).
  * Provide a dedicated stop/line search endpoint for the web configurator.
  * Eliminate stale persisted departure display on app launch (both watch and web), and handle in-session network drops safely.
* **Profile Storage (Supabase Postgres):**
  * Single table: `profiles (code text primary key, label text, stops jsonb not null, created_at timestamptz default now())`.
  * **Immutable profiles (commit-like):** Profiles are never modified in place. Saving edits in `web/config.html` always generates a **new** 6-character unambiguous uppercase code (e.g., `K7M2P9`, excluding ambiguous characters such as `0`, `O`, `1`, `I`, `L`). This keeps shared links and watch configs predictable and avoids overwrite conflicts or edit tokens.
  * RLS enabled with no anonymous policies; all reads and writes go through Edge Functions using `SUPABASE_SERVICE_ROLE_KEY`.
  * Each entry in `stops` specifies: `id`, `name`, `monitoring_ref`, `line_ref`, `line`, `color`, `lat`, `lon`, `priority` (`"primary"` | `"optional"`), and optional `radius_m` for GPS-triggered optional stops.
  * Hard server-side validation caps (e.g., max 8–10 stops per profile, string lengths, valid hex `color`, valid `STIF:` refs, bounded coordinates and `radius_m`).
  * **No stop merging in v4:** Each entry in `stops` maps to its own stop entry in the response, even if two entries share the same physical station (e.g., two different lines at Gare de Lyon). Merging is deferred to v5.
* **Backend Endpoints (Supabase Edge Functions, `verify_jwt = true`, CORS enabled):**
  * `GET /transilien-next?profile=<code>&lat=...&lon=...&show_optional=false`
    * When `?profile=` is omitted or empty, **falls back to the existing hardcoded default** (Bourron-Marlotte-Grez, Gare de Lyon, and contextual Melun bus 34).
    * When `?profile=<code>` is provided, loads stops from Postgres (`400` on invalid code format, `404` if unknown).
    * Always includes `primary` stops; includes `optional` stops only when `show_optional=true` or within `radius_m` (when `lat`/`lon` are provided).
    * Uses a generic card builder that **groups departures by `DestinationName`** (sorted by soonest departure), **caps cards per stop** (e.g., 4–6 soonest destinations) to keep the BLE watch payload compact on busy hubs, and uses the `"<stop.name> → <destination>"` title format (relied upon by the watch to extract direction).
    * Uses per-stop fault isolation so one slow/failing PRIM call does not fail the entire response.
    * Sorts returned `stops` by Haversine distance when `lat`/`lon` are provided.
    * Returns the existing compact `stops -> cards` JSON contract.
  * `GET /search?q=<query>`
    * Proxies the public **IDFM Open Data API** server-side to search stops and serving lines (returns compact matches with `name`, `monitoring_ref`, `lat`, `lon`, and available lines: `line_ref`, `line`, `color`).
    * Maps IDFM Open Data identifiers (`IDFM:...`) to PRIM `stop-monitoring` `STIF:` refs (`STIF:StopArea:SP:<id>:`, `STIF:Line::<code>:`, and `STIF:StopPoint:Q:<id>:` where required for specific bus stops). This mapping must be verified live against PRIM `stop-monitoring` across rail (Transilien, RER/Metro) and bus stops before finalizing `/search`.
    * Avoids consuming PRIM rate limits and keeps upstream payloads compact for the client.
  * `GET /profile?code=<code>`
    * Returns raw profile configuration (`code`, `label`, `stops`, `created_at`) for `web/config.html`.
  * `POST /profile`
    * Validates the submitted configuration, generates a fresh unique 6-character code, inserts a new immutable row, and returns `{ code, label, stops, created_at }`.
* **Web Configuration (`web/config.html`):**
  * Zero-build vanilla HTML/CSS/JS page allowing users to load an existing profile by code (`?code=<code>`), search/add stops & lines via `GET /search`, mark each as `primary` or `optional` (with optional GPS `radius_m`), reorder/delete entries, and save as a **new immutable profile** via `POST /profile`.
  * Displays the newly generated 6-character code with copy action and direct link (`index.html?profile=<code>`).
* **Web Viewer (`web/index.html` / `web/app.js`):**
  * Reads `?profile=<code>` (and optional `?show_optional=true`) from URL params; links to `config.html`.
  * **PWA persistence:** Because `web/manifest.json` uses `"start_url": "."`, home-screen PWAs may drop URL query parameters on launch. Persist only the active `profile` code (and `show_optional` toggle) in `localStorage` — **never** departure data — and fall back to it when `?profile=` is absent from the URL (URL query params still take precedence).
* **Watch Configuration (`settings.xml`):**
  * Expose a `Profile code` string setting and an optional `Show optional stops` boolean toggle managed natively via Garmin Connect once published to the Connect IQ Store, keeping `LocalConfig.mc` as fallback for USB-sideloaded `.prg` builds.
  * Truncate overly long stop names and destination labels on the 390×390 round display so arbitrary IDFM names do not clip.
* **Startup & Offline Freshness UX (Watch & Web):**
  * **Cold start:** Never display previously persisted departure data on launch. Immediately show a `"Fetching data..."` loading state. (Persisting non-departure state — such as last known GPS coordinates, and on web the active profile code / `show_optional` flag — is allowed.)
  * **In-session refresh failure** (when live data was already fetched during the current open session):
    * Record the local fetch timestamp (`fetched_at`) when a fetch succeeds (e.g., `Time.now().value()` on watch, `Date.now()` on web) rather than parsing ISO-8601 on the watch.
    * If data age **≤ 10 minutes** (initial threshold — to be reassessed after real-world usage): keep displaying the in-memory departures, recompute remaining minutes locally by subtracting elapsed whole minutes, drop departures that have already passed, and clearly indicate staleness/offline status (e.g., `"Offline • 3m ago"`).
    * If data age **> 10 minutes**: discard the stale departures and show an explicit offline/error state.


### v5 — Reliability: PRIM Caching & Error Handling

* **Status:** Scope finalized.
* **Focus:** Protect PRIM quota via transparent server-side caching, and return explicit upstream error responses (globally and per stop) for watch and web clients.
* **Priority — Transparent server-side PRIM cache (`stop_cache`):**
  * **Storage:** Supabase Postgres table `stop_cache (cache_key text primary key, departures jsonb not null, fetched_at timestamptz not null)`, with RLS enabled and `service_role`-only access (same pattern as `profiles`). Upsert in place on refresh; no cleanup/purge cron is required for v5.
  * **Cache key:** Per resolved `(monitoring_ref, line_ref)` pair (`"<monitoring_ref>|<line_ref>"`). Applies to both `?profile=` requests and the hardcoded default route.
  * **Stored payload (minimal):** Store only the parsed departures required to build cards (`depDate` as ISO-8601 string, `dirRef`, `destRef`, `destName`, `platform`) — **never** the raw PRIM JSON payload.
  * **TTL:** **5 minutes (300 s)** initial value (may be reassessed after real-world usage). Entries older than 300 s are treated as a cache miss.
  * **Server-side recomputation & client transparency:**
    * On every request (cache hit or miss), the Edge Function filters out departures with `depDate < now` and recomputes `next` remaining minutes against the server's `now`.
    * The success JSON contract is unchanged for caching: `updated_at` stays the response timestamp (`now.toISOString()`), and clients have no visibility into cache hits vs. live PRIM calls.
    * Existing v4 client behaviors remain unchanged: cold start shows `"Fetching data..."` until the Edge Function responds, and in-session offline drops keep the local 10-minute TTL.
  * **No stale-if-error fallback:** If a cache entry is missing or expired and the upstream PRIM call fails, the Edge Function must **not** serve expired cached departures. It fails explicitly so the user gets an accurate error state.
  * **Bounded concurrency for uncached upstream fetches:** Cap concurrent upstream PRIM requests to **2** per Edge Function invocation (replacing unconstrained `Promise.all` / `Promise.allSettled` bursts). Cache hits never trigger upstream requests or consume a concurrency slot.
* **Bonus (same theme) — Structured upstream error handling (Watch & Web):**
  * Replace generic `502 "Failed to fetch"` responses with explicit HTTP status codes and structured error codes for upstream PRIM failures. Existing non-PRIM errors (`400`, `404`, `500`) remain unchanged.
    * **`429 Too Many Requests`** when PRIM returns `429`:
      * Code: `PRIM_RATE_LIMIT`
      * Message: `"Failed to fetch: request limit reached on PRIM API"`
    * **`502 Bad Gateway`** for other upstream failures (HTTP `401`/`403`/`5xx`, timeouts, malformed payloads):
      * Code: `PRIM_UPSTREAM_ERROR`
      * Message: `"Failed to fetch: PRIM API returned HTTP <status>"` (or a concise equivalent for timeouts/malformed payloads)
  * **Partial failure (HTTP `200`):** Applies uniformly to both `?profile=` mode and the default route (`Bourron`, `Gare de Lyon`, `Melun`). When at least one stop succeeds (or is served from valid cache), return HTTP `200` with successful stops containing their `cards`, and each failed stop kept in `stops[]` with `cards: []` and an optional `error` object:
    ```json
    {
      "id": "melun",
      "name": "Melun",
      "lat": 48.5262,
      "lon": 2.6558,
      "cards": [],
      "error": {
        "message": "Failed to fetch: request limit reached on PRIM API",
        "code": "PRIM_RATE_LIMIT"
      }
    }
    ```
  * **Total failure (HTTP `429` or `502`):** When every requested stop fails, return:
    ```json
    {
      "error": "Failed to fetch: request limit reached on PRIM API",
      "code": "PRIM_RATE_LIMIT"
    }
    ```
    HTTP `429` (`PRIM_RATE_LIMIT`) takes precedence over `502` (`PRIM_UPSTREAM_ERROR`) when at least one failed stop hit a rate limit.
  * **Web client:** Keep the existing 45 s auto-refresh. Surface `error` globally on total failure, or display `stop.error.message` beneath the affected stop heading on partial failure.
  * **Watch client:** Map `code` to compact labels suited to the 390×390 display (e.g., `PRIM_RATE_LIMIT` → `"Rate limit PRIM"`, `PRIM_UPSTREAM_ERROR` → `"PRIM error"`), falling back to `responseCode` when Connect IQ does not parse the error body as a `Dictionary`. On partial failure, display the stop header and compact error label while preserving swipe navigation to other stops.

### Backlog — Future Features & Polish (Unscheduled)

* **Status:** Unscheduled candidate items to be prioritized into v6+ once v5 is stabilized.
* **Group multiple lines by physical stop:** Merge entries sharing the same station into a single stop view with cross-line cards, without overflowing the 390×390 watch display.
* **Optional direction filtering / custom card labels:** Allow users to filter a stop/line entry to specific destination(s) or override the displayed title (similar to v1's focused cards).
* **Default profile migration:** Replace the hardcoded fallback in `transilien-next` with a seeded default profile in Postgres once v4 is stable *(depends on direction filtering / custom card labels to preserve current default card behavior)*.
* **Lightweight delay / cancellation / disruption status:** Surface optional delay minutes, cancelled state, or short traffic alerts from PRIM when available.
* **Watch quick-access & polish:** Explore a Connect IQ `GlanceView`, stop-level pagination indicator alongside card dots, and remaining truncation edge cases (basic stop-name and direction truncation is already in place from v4).



## 6. Out of Scope (v1)

* No dedicated Android / iOS native companion mobile app.
* No frontend build step or heavy JS framework for the `web/` page.
* No dynamic station search on the watch.
* No advanced traffic disruption message handling.
* No Connect IQ Store publishing required (USB `.prg` sideloading is sufficient for personal use).
