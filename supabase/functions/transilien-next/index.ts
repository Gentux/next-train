// Supabase Edge Function: transilien-next
// Queries the PRIM API (stop-monitoring) with server-side caching and returns a compact v1-v5 JSON payload.
// Contract source of truth: SPEC.md

import { type Coordinates, parseCoordinates } from "../_shared/geo.ts";
import { jsonResponse, optionsResponse } from "../_shared/http.ts";
import {
  createSupabaseProfileStore,
  normalizeProfileCode,
  type ProfileStore,
} from "../_shared/profiles.ts";
import {
  type CachedDeparture,
  createSupabaseStopCacheStore,
  isCacheEntryFresh,
  makeStopCacheKey,
  type StopCacheEntry,
  type StopCacheStore,
} from "../_shared/stop_cache.ts";
import {
  buildGenericStopCards,
  selectProfileStops,
  sortStopsByDistance,
  type StopResolutionTarget,
  type StopSchedule,
} from "./cards.ts";
import { buildDefaultTargets } from "./default_stops.ts";
import {
  classifyPrimError,
  extractDepartures,
  fetchStopMonitoring,
  type ParsedDeparture,
  PRIM_MAX_CONCURRENCY,
  PRIM_REQUEST_FAILED_MESSAGE,
  PrimApiError,
} from "./prim.ts";

function toCachedDepartures(departures: ParsedDeparture[]): CachedDeparture[] {
  return departures.map((dep) => ({
    depDate: dep.depDate.toISOString(),
    dirRef: dep.dirRef,
    destRef: dep.destRef,
    destName: dep.destName,
    platform: dep.platform,
  }));
}

function fromCachedDepartures(cached: CachedDeparture[], now: Date): ParsedDeparture[] {
  const nowMs = now.getTime();
  const departures: ParsedDeparture[] = [];

  for (const item of cached) {
    const depDate = new Date(item.depDate);
    if (Number.isNaN(depDate.getTime()) || depDate.getTime() < nowMs) {
      continue;
    }
    departures.push({
      depDate,
      dirRef: item.dirRef,
      destRef: item.destRef,
      destName: item.destName,
      platform: item.platform,
    });
  }

  departures.sort((a, b) => a.depDate.getTime() - b.depDate.getTime());
  return departures;
}

export async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  if (items.length === 0) {
    return [];
  }
  const results = new Array<PromiseSettledResult<R>>(items.length);
  const workerCount = Math.min(Math.max(1, limit), items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      try {
        results[idx] = { status: "fulfilled", value: await worker(items[idx]) };
      } catch (reason) {
        results[idx] = { status: "rejected", reason };
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

type ResolvedTargetResult =
  | { ok: true; departures: ParsedDeparture[] }
  | { ok: false; error: PrimApiError };

interface ResolutionSummary {
  resolvedByKey: Map<string, ResolvedTargetResult>;
  cacheHits: number;
  cacheMisses: number;
  upstreamErrors: number;
}

async function resolveDeparturesByKey(
  targets: StopResolutionTarget[],
  deps: {
    primApiKey: string;
    cacheStore?: StopCacheStore | null;
    fetchStop: typeof fetchStopMonitoring;
    now: Date;
  },
): Promise<ResolutionSummary> {
  const uniquePairs = new Map<string, { monitoringRef: string; lineRef: string }>();
  for (const target of targets) {
    const cacheKey = makeStopCacheKey(target.monitoring_ref, target.line_ref);
    if (!uniquePairs.has(cacheKey)) {
      uniquePairs.set(cacheKey, {
        monitoringRef: target.monitoring_ref,
        lineRef: target.line_ref,
      });
    }
  }

  const keys = [...uniquePairs.keys()];
  const resolvedByKey = new Map<string, ResolvedTargetResult>();

  // Best-effort batch lookup from server-side stop_cache.
  let cachedEntries = new Map<string, StopCacheEntry>();
  if (deps.cacheStore && keys.length > 0) {
    try {
      cachedEntries = await deps.cacheStore.getMany(keys);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Cache read error";
      console.warn(JSON.stringify({ event: "stop_cache_read_error", message }));
    }
  }

  let cacheHits = 0;
  const misses: Array<{ key: string; monitoringRef: string; lineRef: string }> = [];
  for (const [key, pair] of uniquePairs.entries()) {
    const entry = cachedEntries.get(key);
    if (isCacheEntryFresh(entry, deps.now)) {
      cacheHits++;
      resolvedByKey.set(key, {
        ok: true,
        departures: fromCachedDepartures(entry.departures, deps.now),
      });
    } else {
      misses.push({ key, ...pair });
    }
  }

  let upstreamErrors = 0;

  // Only cache misses hit PRIM and consume concurrency slots (max 2).
  if (misses.length > 0) {
    const settled = await runWithConcurrency(
      misses,
      PRIM_MAX_CONCURRENCY,
      async (miss) => {
        const payload = await deps.fetchStop(
          miss.monitoringRef,
          miss.lineRef,
          deps.primApiKey,
        );
        const departures = extractDepartures(payload, deps.now, miss.lineRef);
        if (deps.cacheStore) {
          try {
            await deps.cacheStore.upsert({
              cache_key: miss.key,
              departures: toCachedDepartures(departures),
              fetched_at: deps.now.toISOString(),
            });
          } catch (error) {
            const message = error instanceof Error ? error.message : "Cache write error";
            console.warn(
              JSON.stringify({ event: "stop_cache_upsert_error", key: miss.key, message }),
            );
          }
        }
        return departures;
      },
    );

    for (let i = 0; i < misses.length; i++) {
      const result = settled[i];
      const miss = misses[i];
      if (result.status === "fulfilled") {
        resolvedByKey.set(miss.key, { ok: true, departures: result.value });
      } else {
        upstreamErrors++;
        const primError = classifyPrimError(result.reason);
        console.warn(
          JSON.stringify({
            event: "prim_upstream_error",
            key: miss.key,
            code: primError.code,
            status: primError.status,
            message: result.reason instanceof Error ? result.reason.message : primError.message,
          }),
        );
        resolvedByKey.set(miss.key, { ok: false, error: primError });
      }
    }
  }

  return {
    resolvedByKey,
    cacheHits,
    cacheMisses: misses.length,
    upstreamErrors,
  };
}

function buildStopsResponse(
  targets: StopResolutionTarget[],
  resolvedByKey: Map<string, ResolvedTargetResult>,
  coords: Coordinates | null,
  now: Date,
): Response {
  const stops: StopSchedule[] = [];
  let succeededCount = 0;
  let primaryError: PrimApiError | null = null;

  for (const target of targets) {
    const cacheKey = makeStopCacheKey(target.monitoring_ref, target.line_ref);
    const result = resolvedByKey.get(cacheKey);
    if (result && result.ok) {
      succeededCount++;
      stops.push({
        id: target.id,
        name: target.name,
        lat: target.lat,
        lon: target.lon,
        cards: target.buildCards(result.departures, now),
      });
      continue;
    }

    const primError = result && !result.ok
      ? result.error
      : new PrimApiError(502, "PRIM_UPSTREAM_ERROR", PRIM_REQUEST_FAILED_MESSAGE);
    if (!primaryError || (primError.status === 429 && primaryError.status !== 429)) {
      primaryError = primError;
    }
    stops.push({
      id: target.id,
      name: target.name,
      lat: target.lat,
      lon: target.lon,
      cards: [],
      error: {
        message: primError.message,
        code: primError.code,
      },
    });
  }

  if (succeededCount === 0) {
    const err = primaryError ??
      new PrimApiError(502, "PRIM_UPSTREAM_ERROR", PRIM_REQUEST_FAILED_MESSAGE);
    return jsonResponse({ error: err.message, code: err.code }, err.status);
  }

  return jsonResponse({
    updated_at: now.toISOString(),
    stops: sortStopsByDistance(stops, coords),
  });
}

export interface TransilienNextDeps {
  primApiKey?: string;
  profileStore?: ProfileStore | null;
  cacheStore?: StopCacheStore | null;
  fetchStop?: typeof fetchStopMonitoring;
  now?: () => Date;
}

function parseShowOptional(url: URL): boolean {
  const raw = url.searchParams.get("show_optional")?.trim().toLowerCase();
  return raw === "true" || raw === "1";
}

export async function handleTransilienNextRequest(
  req: Request,
  deps: TransilienNextDeps = {},
): Promise<Response> {
  if (req.method === "OPTIONS") {
    return optionsResponse();
  }

  if (req.method !== "GET") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const primApiKey = deps.primApiKey;
  if (!primApiKey) {
    return jsonResponse({ error: "PRIM_API_KEY is not configured" }, 500);
  }

  const startedAtMs = Date.now();
  const url = new URL(req.url);
  const coords = parseCoordinates(url);
  const showOptional = parseShowOptional(url);
  const rawProfile = url.searchParams.get("profile")?.trim() ?? "";
  const fetchStop = deps.fetchStop ?? fetchStopMonitoring;
  const now = (deps.now ?? (() => new Date()))();
  const mode = rawProfile.length > 0 ? "profile" : "default";

  let targets: StopResolutionTarget[];

  if (rawProfile.length > 0) {
    const profileCode = normalizeProfileCode(rawProfile);
    if (!profileCode) {
      return jsonResponse({ error: "Invalid profile code" }, 400);
    }

    const store = deps.profileStore;
    if (!store) {
      return jsonResponse({ error: "Profile storage is not configured" }, 500);
    }

    let profile;
    try {
      profile = await store.getByCode(profileCode);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Database error";
      console.error(JSON.stringify({ event: "profile_lookup_error", message }));
      return jsonResponse({ error: "Failed to load profile" }, 502);
    }

    if (!profile) {
      return jsonResponse({ error: "Profile not found" }, 404);
    }

    const eligible = selectProfileStops(profile.stops, coords, showOptional);
    if (eligible.length === 0) {
      return jsonResponse({ updated_at: now.toISOString(), stops: [] });
    }

    targets = eligible.map((stop) => ({
      id: stop.id,
      name: stop.name,
      lat: stop.lat,
      lon: stop.lon,
      monitoring_ref: stop.monitoring_ref,
      line_ref: stop.line_ref,
      buildCards: (departures, currentNow) =>
        buildGenericStopCards(stop.name, departures, currentNow, stop.line, stop.color),
    }));
  } else {
    targets = buildDefaultTargets(coords, showOptional);
  }

  const summary = await resolveDeparturesByKey(targets, {
    primApiKey,
    cacheStore: deps.cacheStore,
    fetchStop,
    now,
  });

  const response = buildStopsResponse(targets, summary.resolvedByKey, coords, now);
  console.info(
    JSON.stringify({
      event: "transilien_next_request",
      mode,
      status: response.status,
      stops: targets.length,
      cache_hits: summary.cacheHits,
      cache_misses: summary.cacheMisses,
      upstream_errors: summary.upstreamErrors,
      duration_ms: Date.now() - startedAtMs,
    }),
  );

  return response;
}

if (import.meta.main) {
  Deno.serve(async (req: Request): Promise<Response> => {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const profileStore = supabaseUrl && serviceRoleKey
      ? createSupabaseProfileStore(supabaseUrl, serviceRoleKey)
      : null;
    const cacheStore = supabaseUrl && serviceRoleKey
      ? createSupabaseStopCacheStore(supabaseUrl, serviceRoleKey)
      : null;

    return await handleTransilienNextRequest(req, {
      primApiKey: Deno.env.get("PRIM_API_KEY"),
      profileStore,
      cacheStore,
    });
  });
}
