// Supabase Edge Function: transilien-next
// Queries the PRIM API (stop-monitoring) and returns a compact v1-v3 JSON payload.
// Contract source of truth: SPEC.md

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

export interface Coordinates {
  lat: number;
  lon: number;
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

const EARTH_RADIUS_KM = 6371;

const PARIS_TIME_FORMATTER = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const rLat1 = toRadians(lat1);
  const rLat2 = toRadians(lat2);
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const a = Math.min(
    1,
    sinLat * sinLat + Math.cos(rLat1) * Math.cos(rLat2) * sinLon * sinLon,
  );
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function parseCoordinates(url: URL): Coordinates | null {
  const rawLat = url.searchParams.get("lat");
  const rawLon = url.searchParams.get("lon");
  if (!rawLat || !rawLon) {
    return null;
  }
  const lat = Number(rawLat);
  const lon = Number(rawLon);
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180
  ) {
    return null;
  }
  return { lat, lon };
}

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
    signal: AbortSignal.timeout(8_000),
  });

  if (!response.ok) {
    throw new Error(`PRIM HTTP ${response.status} for ${stopRef}`);
  }

  return await response.json() as PrimStopMonitoringPayload;
}

if (import.meta.main) {
  Deno.serve(async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (req.method !== "GET") {
      return jsonResponse({ error: "Method not allowed" }, 405);
    }

    const primApiKey = Deno.env.get("PRIM_API_KEY");
    if (!primApiKey) {
      return jsonResponse({ error: "PRIM_API_KEY is not configured" }, 500);
    }

    const coords = parseCoordinates(new URL(req.url));
    const includeMelun = coords !== null && isNearMelun(coords);

    try {
      const melunPromise = includeMelun
        ? fetchStopMonitoring(MELUN_STOP_REF, LINE_34_REF, primApiKey).catch((error) => {
          const message = error instanceof Error ? error.message : "Melun PRIM error";
          console.warn("transilien-next secondary stop error:", message);
          return null;
        })
        : Promise.resolve(null);

      const [bourronPayload, gdlPayload, melunPayload] = await Promise.all([
        fetchStopMonitoring(BOURRON_STOP_REF, LINE_R_REF, primApiKey),
        fetchStopMonitoring(GDL_STOP_REF, LINE_R_REF, primApiKey),
        melunPromise,
      ]);

      return jsonResponse(
        buildNextTrainResponse(bourronPayload, gdlPayload, new Date(), melunPayload),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "Upstream PRIM error";
      console.error("transilien-next error:", message);
      return jsonResponse({ error: "Failed to fetch departures" }, 502);
    }
  });
}
