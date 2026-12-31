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

export interface ParsedDeparture {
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

export const PRIM_RATE_LIMIT_MESSAGE =
  "Failed to fetch: request limit reached on PRIM API";
export const PRIM_TIMEOUT_MESSAGE =
  "Failed to fetch: PRIM API request timed out";
export const PRIM_INVALID_PAYLOAD_MESSAGE =
  "Failed to fetch: PRIM API returned an invalid response";
export const PRIM_REQUEST_FAILED_MESSAGE =
  "Failed to fetch: PRIM API request failed";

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

export function extractDepartures(
  payload: PrimStopMonitoringPayload,
  now: Date,
  lineRef: string,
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

export async function fetchStopMonitoring(
  stopRef: string,
  lineRef: string,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PrimStopMonitoringPayload> {
  const url = `${PRIM_ENDPOINT}?MonitoringRef=${encodeURIComponent(stopRef)}&LineRef=${
    encodeURIComponent(lineRef)
  }`;
  let response: Response;
  try {
    response = await fetchImpl(url, {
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
