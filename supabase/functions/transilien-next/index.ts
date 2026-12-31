// Supabase Edge Function: transilien-next
// Queries the PRIM API (stop-monitoring) with server-side caching and returns a compact v1-v5 JSON payload.
// Contract source of truth: SPEC.md

import { type Coordinates, haversineKm, parseCoordinates } from "../_shared/geo.ts";
import { jsonResponse, optionsResponse } from "../_shared/http.ts";
import {
  createSupabaseProfileStore,
  normalizeProfileCode,
  type ProfileStopConfig,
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

export { type Coordinates, haversineKm, parseCoordinates };

export type PrimErrorCode = "PRIM_RATE_LIMIT" | "PRIM_UPSTREAM_ERROR";

export interface StopError {
  message: string;
  code: PrimErrorCode;
}

export class PrimApiError extends Error {
  readonly status: 429 | 502;
  readonly code: PrimErrorCode;

  constructor(status: 429 | 502, code: PrimErrorCode, message: string) {
    super(message);
    this.name = "PrimApiError";
    this.status = status;
    this.code = code;
  }
}

export interface DepartureCard {
  title: string;
  line: string;
  color: string;
  next: number[];
  time: string;
  platform: string | null;
}

export interface StopSchedule {
  id: string;
  name: string;
  lat: number;
  lon: number;
  cards: DepartureCard[];
  error?: StopError;
}

export interface NextTrainResponse {
  updated_at: string;
  stops: StopSchedule[];
}

export interface PrimStopMonitoringPayload {
  Siri?: {
    ServiceDelivery?: {
      StopMonitoringDelivery?: Array<{
        MonitoredStopVisit?: Array<{
          MonitoredVehicleJourney?: {
            LineRef?: { value?: string };
            DirectionRef?: { value?: string };
            DestinationRef?: { value?: string };
            DestinationName?: Array<{ value?: string }>;
            MonitoredCall?: {
              AimedDepartureTime?: string;
              ExpectedDepartureTime?: string;
              DepartureStatus?: string;
              ArrivalPlatformName?: { value?: string };
            };
          };
        }>;
      }>;
    };
  };
}

interface ParsedDeparture {
  depDate: Date;
  dirRef: string;
  destRef: string;
  destName: string;
  platform: string | null;
}

export const PRIM_ENDPOINT =
  "https://prim.iledefrance-mobilites.fr/marketplace/stop-monitoring";
export const PRIM_TIMEOUT_MS = 5_500;
export const PRIM_MAX_CONCURRENCY = 2;
export const MAX_CARDS_PER_STOP = 6;

export const PRIM_RATE_LIMIT_MESSAGE =
  "Failed to fetch: request limit reached on PRIM API";
export const PRIM_TIMEOUT_MESSAGE =
  "Failed to fetch: PRIM API request timed out";
export const PRIM_INVALID_PAYLOAD_MESSAGE =
  "Failed to fetch: PRIM API returned an invalid response";
export const PRIM_REQUEST_FAILED_MESSAGE =
  "Failed to fetch: PRIM API request failed";

export const LINE_R_REF = "STIF:Line::C01731:";
export const LINE_R_CODE = "R";
export const LINE_R_COLOR = "#FF82B4";

export const LINE_34_REF = "STIF:Line::C00815:";
export const LINE_34_CODE = "34";
export const LINE_34_COLOR = "#3C91DC";

export const BOURRON_STOP_REF = "STIF:StopArea:SP:47124:";
export const GDL_STOP_REF = "STIF:StopArea:SP:470195:";
export const MONTARGIS_DEST_REF = "STIF:StopArea:SP:411482:";

export const MELUN_STOP_REF = "STIF:StopArea:SP:426229:";
export const MELUN_LAT = 48.5262;
export const MELUN_LON = 2.6558;
export const MELUN_RADIUS_KM = 5;
const CHATEAU_LANDON_DEST_REF = "STIF:StopPoint:Q:34048:";

const PARIS_TIME_FORMATTER = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function isNearMelun(coords: Coordinates): boolean {
  return haversineKm(coords.lat, coords.lon, MELUN_LAT, MELUN_LON) <= MELUN_RADIUS_KM;
}

export function normalizePlatform(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === "unknown") {
    return null;
  }
  return trimmed;
}

export function formatParisTime(date: Date): string {
  return PARIS_TIME_FORMATTER.format(date);
}

export function computeRemainingMinutes(departure: Date, now: Date): number {
  return Math.max(0, Math.floor((departure.getTime() - now.getTime()) / 60_000));
}

export function extractDepartures(
  payload: PrimStopMonitoringPayload,
  now: Date,
  lineRef: string = LINE_R_REF,
): ParsedDeparture[] {
  const visits = payload.Siri?.ServiceDelivery?.StopMonitoringDelivery?.[0]
    ?.MonitoredStopVisit ?? [];

  const departures: ParsedDeparture[] = [];

  for (const visit of visits) {
    const journey = visit.MonitoredVehicleJourney;
    if (!journey || journey.LineRef?.value !== lineRef) {
      continue;
    }

    const call = journey.MonitoredCall;
    if (!call) {
      continue;
    }

    if (call.DepartureStatus?.toLowerCase() === "cancelled") {
      continue;
    }

    const rawTime = call.ExpectedDepartureTime || call.AimedDepartureTime;
    if (!rawTime) {
      continue;
    }

    const depDate = new Date(rawTime);
    if (Number.isNaN(depDate.getTime()) || depDate.getTime() < now.getTime()) {
      continue;
    }

    departures.push({
      depDate,
      dirRef: journey.DirectionRef?.value ?? "",
      destRef: journey.DestinationRef?.value ?? "",
      destName: journey.DestinationName?.[0]?.value?.trim() ?? "",
      platform: normalizePlatform(call.ArrivalPlatformName?.value),
    });
  }

  departures.sort((a, b) => a.depDate.getTime() - b.depDate.getTime());
  return departures;
}

function buildCard(
  title: string,
  departures: ParsedDeparture[],
  now: Date,
  line: string = LINE_R_CODE,
  color: string = LINE_R_COLOR,
): DepartureCard {
  const top = departures.slice(0, 2);
  const first = top[0];
  return {
    title,
    line,
    color,
    next: top.map((d) => computeRemainingMinutes(d.depDate, now)),
    time: first ? formatParisTime(first.depDate) : "",
    platform: first ? first.platform : null,
  };
}

export function buildGenericStopCards(
  stopName: string,
  departures: ParsedDeparture[],
  now: Date,
  line: string,
  color: string,
  maxCards: number = MAX_CARDS_PER_STOP,
): DepartureCard[] {
  if (departures.length === 0) {
    return [buildCard(`${stopName} → No departures`, [], now, line, color)];
  }

  const groups = new Map<string, ParsedDeparture[]>();
  for (const dep of departures) {
    const label = dep.destName || "Other";
    const group = groups.get(label) ?? [];
    group.push(dep);
    groups.set(label, group);
  }

  const sortedGroups = [...groups.entries()]
    .sort(([, a], [, b]) => a[0].depDate.getTime() - b[0].depDate.getTime())
    .slice(0, maxCards);

  return sortedGroups.map(([destName, deps]) =>
    buildCard(`${stopName} → ${destName}`, deps, now, line, color)
  );
}

export function selectProfileStops(
  stops: ProfileStopConfig[],
  coords: Coordinates | null,
  showOptional: boolean,
): ProfileStopConfig[] {
  return stops.filter((stop) => {
    if (stop.priority === "primary") {
      return true;
    }
    if (showOptional) {
      return true;
    }
    if (coords !== null && typeof stop.radius_m === "number") {
      return haversineKm(coords.lat, coords.lon, stop.lat, stop.lon) * 1000 <= stop.radius_m;
    }
    return false;
  });
}

export function sortStopsByDistance<T extends { lat: number; lon: number }>(
  stops: T[],
  coords: Coordinates | null,
): T[] {
  if (!coords || stops.length <= 1) {
    return stops;
  }
  return [...stops].sort(
    (a, b) =>
      haversineKm(coords.lat, coords.lon, a.lat, a.lon) -
      haversineKm(coords.lat, coords.lon, b.lat, b.lon),
  );
}

function isMontargis(departure: ParsedDeparture): boolean {
  return departure.destRef === MONTARGIS_DEST_REF ||
    departure.destName.toLowerCase().includes("montargis");
}

function buildBourronCards(
  departures: ParsedDeparture[],
  now: Date,
): DepartureCard[] {
  const toParis = departures.filter(
    (d) => d.dirRef === "Retour" || d.destRef === GDL_STOP_REF,
  );
  const toMontargis = departures.filter(
    (d) => d.dirRef === "Aller" && d.destRef !== GDL_STOP_REF,
  );

  return [
    buildCard("Bourron → Paris GdL", toParis, now),
    buildCard("Bourron → Montargis", toMontargis, now),
  ];
}

function buildGdlCards(
  departures: ParsedDeparture[],
  now: Date,
): DepartureCard[] {
  const outbound = departures.filter(
    (d) => d.dirRef !== "Retour" && d.destRef !== GDL_STOP_REF,
  );

  const toMontargis = outbound.filter(isMontargis);
  const otherGroups = new Map<string, ParsedDeparture[]>();

  for (const dep of outbound) {
    if (isMontargis(dep)) {
      continue;
    }
    const label = dep.destName || "Other";
    const group = otherGroups.get(label) ?? [];
    group.push(dep);
    otherGroups.set(label, group);
  }

  // Keep GDL → Montargis first; include other Line R branches sorted by next departure.
  const sortedOthers = [...otherGroups.entries()].sort(
    ([, a], [, b]) => a[0].depDate.getTime() - b[0].depDate.getTime(),
  );

  return [
    buildCard("GDL → Montargis", toMontargis, now),
    ...sortedOthers.map(([label, deps]) => buildCard(`GDL → ${label}`, deps, now)),
  ];
}

function melunDestinationLabel(dep: ParsedDeparture): string {
  if (
    dep.destRef === CHATEAU_LANDON_DEST_REF ||
    dep.destName.toLowerCase().includes("verdun")
  ) {
    return "Château-Landon";
  }
  return dep.destName || "South";
}

function buildMelunCards(
  departures: ParsedDeparture[],
  now: Date,
): DepartureCard[] {
  if (departures.length === 0) {
    return [buildCard("Melun → Château-Landon", [], now, LINE_34_CODE, LINE_34_COLOR)];
  }

  const groups = new Map<string, ParsedDeparture[]>();
  for (const dep of departures) {
    const label = melunDestinationLabel(dep);
    const group = groups.get(label) ?? [];
    group.push(dep);
    groups.set(label, group);
  }

  const sortedGroups = [...groups.entries()].sort(
    ([, a], [, b]) => a[0].depDate.getTime() - b[0].depDate.getTime(),
  );

  return sortedGroups.map(([label, deps]) =>
    buildCard(`Melun → ${label}`, deps, now, LINE_34_CODE, LINE_34_COLOR)
  );
}

export function buildNextTrainResponse(
  bourronPayload: PrimStopMonitoringPayload,
  gdlPayload: PrimStopMonitoringPayload,
  now: Date = new Date(),
  melunPayload?: PrimStopMonitoringPayload | null,
): NextTrainResponse {
  const bourronDepartures = extractDepartures(bourronPayload, now, LINE_R_REF);
  const gdlDepartures = extractDepartures(gdlPayload, now, LINE_R_REF);

  const stops: StopSchedule[] = [
    {
      id: "bourron",
      name: "Bourron",
      lat: 48.3422,
      lon: 2.7106,
      cards: buildBourronCards(bourronDepartures, now),
    },
    {
      id: "gdl",
      name: "Gare de Lyon",
      lat: 48.8448,
      lon: 2.3735,
      cards: buildGdlCards(gdlDepartures, now),
    },
  ];

  if (melunPayload) {
    const melunDepartures = extractDepartures(melunPayload, now, LINE_34_REF);
    stops.push({
      id: "melun",
      name: "Melun",
      lat: MELUN_LAT,
      lon: MELUN_LON,
      cards: buildMelunCards(melunDepartures, now),
    });
  }

  return {
    updated_at: now.toISOString(),
    stops,
  };
}

export function isValidPrimPayload(payload: unknown): payload is PrimStopMonitoringPayload {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return false;
  }
  const siri = (payload as PrimStopMonitoringPayload).Siri;
  return Array.isArray(siri?.ServiceDelivery?.StopMonitoringDelivery);
}

export function classifyPrimError(error: unknown): PrimApiError {
  if (error instanceof PrimApiError) {
    return error;
  }
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return new PrimApiError(502, "PRIM_UPSTREAM_ERROR", PRIM_TIMEOUT_MESSAGE);
  }
  if (error instanceof SyntaxError) {
    return new PrimApiError(502, "PRIM_UPSTREAM_ERROR", PRIM_INVALID_PAYLOAD_MESSAGE);
  }
  return new PrimApiError(502, "PRIM_UPSTREAM_ERROR", PRIM_REQUEST_FAILED_MESSAGE);
}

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

async function fetchStopMonitoring(
  stopRef: string,
  lineRef: string,
  apiKey: string,
): Promise<PrimStopMonitoringPayload> {
  const url = `${PRIM_ENDPOINT}?MonitoringRef=${encodeURIComponent(stopRef)}&LineRef=${
    encodeURIComponent(lineRef)
  }`;
  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        apikey: apiKey,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(PRIM_TIMEOUT_MS),
    });
  } catch (error) {
    throw classifyPrimError(error);
  }

  if (response.status === 429) {
    throw new PrimApiError(429, "PRIM_RATE_LIMIT", PRIM_RATE_LIMIT_MESSAGE);
  }

  if (!response.ok) {
    throw new PrimApiError(
      502,
      "PRIM_UPSTREAM_ERROR",
      `Failed to fetch: PRIM API returned HTTP ${response.status}`,
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw classifyPrimError(error);
  }

  if (!isValidPrimPayload(payload)) {
    throw new PrimApiError(502, "PRIM_UPSTREAM_ERROR", PRIM_INVALID_PAYLOAD_MESSAGE);
  }

  return payload;
}

interface StopResolutionTarget {
  id: string;
  name: string;
  lat: number;
  lon: number;
  monitoring_ref: string;
  line_ref: string;
  buildCards: (departures: ParsedDeparture[], now: Date) => DepartureCard[];
}

type ResolvedTargetResult =
  | { ok: true; departures: ParsedDeparture[] }
  | { ok: false; error: PrimApiError };

async function resolveDeparturesByKey(
  targets: StopResolutionTarget[],
  deps: {
    primApiKey: string;
    cacheStore?: StopCacheStore | null;
    fetchStop: typeof fetchStopMonitoring;
    now: Date;
  },
): Promise<Map<string, ResolvedTargetResult>> {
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
  const resolved = new Map<string, ResolvedTargetResult>();

  // Best-effort batch lookup from server-side stop_cache.
  let cachedEntries = new Map<string, StopCacheEntry>();
  if (deps.cacheStore && keys.length > 0) {
    try {
      cachedEntries = await deps.cacheStore.getMany(keys);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Cache read error";
      console.warn("transilien-next stop_cache read error:", message);
    }
  }

  const misses: Array<{ key: string; monitoringRef: string; lineRef: string }> = [];
  for (const [key, pair] of uniquePairs.entries()) {
    const entry = cachedEntries.get(key);
    if (isCacheEntryFresh(entry, deps.now)) {
      resolved.set(key, {
        ok: true,
        departures: fromCachedDepartures(entry.departures, deps.now),
      });
    } else {
      misses.push({ key, ...pair });
    }
  }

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
        if (!isValidPrimPayload(payload)) {
          throw new PrimApiError(502, "PRIM_UPSTREAM_ERROR", PRIM_INVALID_PAYLOAD_MESSAGE);
        }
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
            console.warn(`transilien-next stop_cache upsert error for ${miss.key}:`, message);
          }
        }
        return departures;
      },
    );

    for (let i = 0; i < misses.length; i++) {
      const result = settled[i];
      const miss = misses[i];
      if (result.status === "fulfilled") {
        resolved.set(miss.key, { ok: true, departures: result.value });
      } else {
        const primError = classifyPrimError(result.reason);
        console.warn(
          `transilien-next upstream error for ${miss.key} (${primError.code}):`,
          result.reason instanceof Error ? result.reason.message : primError.message,
        );
        resolved.set(miss.key, { ok: false, error: primError });
      }
    }
  }

  return resolved;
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

  const url = new URL(req.url);
  const coords = parseCoordinates(url);
  const showOptional = parseShowOptional(url);
  const rawProfile = url.searchParams.get("profile")?.trim() ?? "";
  const fetchStop = deps.fetchStop ?? fetchStopMonitoring;
  const now = (deps.now ?? (() => new Date()))();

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
      console.error("transilien-next profile lookup error:", message);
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
    // Hardcoded default fallback when ?profile= is omitted.
    const includeMelun = showOptional || (coords !== null && isNearMelun(coords));
    targets = [
      {
        id: "bourron",
        name: "Bourron",
        lat: 48.3422,
        lon: 2.7106,
        monitoring_ref: BOURRON_STOP_REF,
        line_ref: LINE_R_REF,
        buildCards: (departures, currentNow) => buildBourronCards(departures, currentNow),
      },
      {
        id: "gdl",
        name: "Gare de Lyon",
        lat: 48.8448,
        lon: 2.3735,
        monitoring_ref: GDL_STOP_REF,
        line_ref: LINE_R_REF,
        buildCards: (departures, currentNow) => buildGdlCards(departures, currentNow),
      },
    ];
    if (includeMelun) {
      targets.push({
        id: "melun",
        name: "Melun",
        lat: MELUN_LAT,
        lon: MELUN_LON,
        monitoring_ref: MELUN_STOP_REF,
        line_ref: LINE_34_REF,
        buildCards: (departures, currentNow) => buildMelunCards(departures, currentNow),
      });
    }
  }

  const resolvedByKey = await resolveDeparturesByKey(targets, {
    primApiKey,
    cacheStore: deps.cacheStore,
    fetchStop,
    now,
  });

  return buildStopsResponse(targets, resolvedByKey, coords, now);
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
