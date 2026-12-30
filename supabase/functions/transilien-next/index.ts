// Supabase Edge Function: transilien-next
// Queries the PRIM API (stop-monitoring) and returns a compact v1-v4 JSON payload.
// Contract source of truth: SPEC.md

import { type Coordinates, haversineKm, parseCoordinates } from "../_shared/geo.ts";
import { jsonResponse, optionsResponse } from "../_shared/http.ts";
import {
  createSupabaseProfileStore,
  normalizeProfileCode,
  type ProfileStopConfig,
  type ProfileStore,
} from "../_shared/profiles.ts";

export { type Coordinates, haversineKm, parseCoordinates };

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
export const MAX_CARDS_PER_STOP = 6;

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

async function fetchStopMonitoring(
  stopRef: string,
  lineRef: string,
  apiKey: string,
): Promise<PrimStopMonitoringPayload> {
  const url = `${PRIM_ENDPOINT}?MonitoringRef=${encodeURIComponent(stopRef)}&LineRef=${
    encodeURIComponent(lineRef)
  }`;
  const response = await fetch(url, {
    headers: {
      apikey: apiKey,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(PRIM_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`PRIM HTTP ${response.status} for ${stopRef}`);
  }

  return await response.json() as PrimStopMonitoringPayload;
}

export interface TransilienNextDeps {
  primApiKey?: string;
  profileStore?: ProfileStore | null;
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

    const settled = await Promise.allSettled(
      eligible.map(async (stop): Promise<StopSchedule> => {
        const payload = await fetchStop(stop.monitoring_ref, stop.line_ref, primApiKey);
        const departures = extractDepartures(payload, now, stop.line_ref);
        return {
          id: stop.id,
          name: stop.name,
          lat: stop.lat,
          lon: stop.lon,
          cards: buildGenericStopCards(stop.name, departures, now, stop.line, stop.color),
        };
      }),
    );

    const stops: StopSchedule[] = [];
    for (let i = 0; i < settled.length; i++) {
      const result = settled[i];
      if (result.status === "fulfilled") {
        stops.push(result.value);
      } else {
        const reason = result.reason instanceof Error ? result.reason.message : "PRIM error";
        console.warn(`transilien-next stop ${eligible[i].id} error:`, reason);
      }
    }

    if (stops.length === 0) {
      return jsonResponse({ error: "Failed to fetch departures" }, 502);
    }

    return jsonResponse({
      updated_at: now.toISOString(),
      stops: sortStopsByDistance(stops, coords),
    });
  }

  // Hardcoded default fallback when ?profile= is omitted.
  const includeMelun = showOptional || (coords !== null && isNearMelun(coords));

  try {
    const melunPromise = includeMelun
      ? fetchStop(MELUN_STOP_REF, LINE_34_REF, primApiKey).catch((error) => {
        const message = error instanceof Error ? error.message : "Melun PRIM error";
        console.warn("transilien-next secondary stop error:", message);
        return null;
      })
      : Promise.resolve(null);

    const [bourronPayload, gdlPayload, melunPayload] = await Promise.all([
      fetchStop(BOURRON_STOP_REF, LINE_R_REF, primApiKey),
      fetchStop(GDL_STOP_REF, LINE_R_REF, primApiKey),
      melunPromise,
    ]);

    const response = buildNextTrainResponse(bourronPayload, gdlPayload, now, melunPayload);
    return jsonResponse({
      ...response,
      stops: sortStopsByDistance(response.stops, coords),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Upstream PRIM error";
    console.error("transilien-next error:", message);
    return jsonResponse({ error: "Failed to fetch departures" }, 502);
  }
}

if (import.meta.main) {
  Deno.serve(async (req: Request): Promise<Response> => {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const profileStore = supabaseUrl && serviceRoleKey
      ? createSupabaseProfileStore(supabaseUrl, serviceRoleKey)
      : null;

    return await handleTransilienNextRequest(req, {
      primApiKey: Deno.env.get("PRIM_API_KEY"),
      profileStore,
    });
  });
}
