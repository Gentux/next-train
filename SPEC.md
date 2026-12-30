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

## 3. JSON Data Contract (Extensible v1 → v3)

From v1, the Edge Function response uses a generic structure of "stops" and "cards" to avoid breaking the watch or web rendering code in v2/v3.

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
          "color": "#E473A7",
          "next": [18, 78],
          "time": "07:22",
          "platform": "V.A"
        },
        {
          "title": "Bourron → South",
          "line": "R",
          "color": "#E473A7",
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
          "color": "#E473A7",
          "next": [7, 37],
          "time": "07:11",
          "platform": "K"
        }
      ]
    }
  ]
}
```

* **`color`:** Official line hex color (e.g., `#E473A7` pink/magenta for Line R) used for the line badge/accent on both watch and web screens.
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

## 6. Out of Scope (v1)

* No dedicated Android / iOS native companion mobile app.
* No frontend build step or heavy JS framework for the `web/` page.
* No dynamic station search on the watch.
* No advanced traffic disruption message handling.
* No Connect IQ Store publishing required (USB `.prg` sideloading is sufficient for personal use).