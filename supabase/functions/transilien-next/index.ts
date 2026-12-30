// Supabase Edge Function: transilien-next
// Queries the PRIM API (stop-monitoring) and returns a compact v1 JSON payload.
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

export const BOURRON_STOP_REF = "STIF:StopArea:SP:47124:";
export const GDL_STOP_REF = "STIF:StopArea:SP:470195:";
export const MONTARGIS_DEST_REF = "STIF:StopArea:SP:411482:";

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
): ParsedDeparture[] {
  const visits = payload.Siri?.ServiceDelivery?.StopMonitoringDelivery?.[0]
    ?.MonitoredStopVisit ?? [];

  const departures: ParsedDeparture[] = [];

  for (const visit of visits) {
    const journey = visit.MonitoredVehicleJourney;
    if (!journey || journey.LineRef?.value !== LINE_R_REF) {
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
): DepartureCard {
  const top = departures.slice(0, 2);
  const first = top[0];
  return {
    title,
    line: LINE_R_CODE,
    color: LINE_R_COLOR,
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

export function buildNextTrainResponse(
  bourronPayload: PrimStopMonitoringPayload,
  gdlPayload: PrimStopMonitoringPayload,
  now: Date = new Date(),
): NextTrainResponse {
  const bourronDepartures = extractDepartures(bourronPayload, now);
  const gdlDepartures = extractDepartures(gdlPayload, now);

  return {
    updated_at: now.toISOString(),
    stops: [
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
    ],
  };
}

async function fetchStopMonitoring(
  stopRef: string,
  apiKey: string,
): Promise<PrimStopMonitoringPayload> {
  const url = `${PRIM_ENDPOINT}?MonitoringRef=${encodeURIComponent(stopRef)}&LineRef=${
    encodeURIComponent(LINE_R_REF)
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

    try {
      const [bourronPayload, gdlPayload] = await Promise.all([
        fetchStopMonitoring(BOURRON_STOP_REF, primApiKey),
        fetchStopMonitoring(GDL_STOP_REF, primApiKey),
      ]);

      return jsonResponse(buildNextTrainResponse(bourronPayload, gdlPayload));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Upstream PRIM error";
      console.error("transilien-next error:", message);
      return jsonResponse({ error: "Failed to fetch departures" }, 502);
    }
  });
}
