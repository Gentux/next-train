import { jsonResponse, optionsResponse } from "../_shared/http.ts";

export interface SearchLineResult {
  line_ref: string;
  line: string;
  color: string;
  mode: string;
}

export interface SearchStopResult {
  name: string;
  town: string;
  monitoring_ref: string;
  lat: number;
  lon: number;
  mode: string;
  lines: SearchLineResult[];
}

interface ArretsLignesRecord {
  id?: string;
  stop_id?: string;
  stop_name?: string;
  nom_commune?: string;
  shortname?: string;
  route_long_name?: string;
  mode?: string;
  pointgeo?: { lat?: number; lon?: number };
  stop_lat?: string | number;
  stop_lon?: string | number;
}

interface ArretsRecord {
  arrid?: string;
  zdaid?: string;
}

interface LineRefRecord {
  id_line?: string;
  colourweb_hexa?: string;
}

const IDFM_OPEN_DATA_BASE = "https://data.iledefrance-mobilites.fr/api/explore/v2.1/catalog/datasets";
const DEFAULT_LINE_COLOR = "#8A94A6";
const MIN_QUERY_LENGTH = 2;
const MAX_QUERY_LENGTH = 80;
const MAX_STOP_RESULTS = 15;
const MAX_LINES_PER_STOP = 12;

export function escapeOdsqlString(raw: string): string {
  return raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"').trim();
}

export function idfmLineIdToStifRef(raw: string | undefined): { lineId: string; lineRef: string } | null {
  if (!raw) {
    return null;
  }
  const match = raw.match(/^(?:IDFM:)?(C[0-9A-Za-z]+)$/);
  if (!match) {
    return null;
  }
  const lineId = match[1];
  return { lineId, lineRef: `STIF:Line::${lineId}:` };
}

export function parseStopId(raw: string | undefined):
  | { kind: "stop_area"; id: string }
  | { kind: "stop_point"; id: string }
  | null {
  if (!raw) {
    return null;
  }
  const stopPlaceMatch = raw.match(/^IDFM:monomodalStopPlace:([A-Za-z0-9_-]+)$/);
  if (stopPlaceMatch) {
    return { kind: "stop_area", id: stopPlaceMatch[1] };
  }
  const stopPointMatch = raw.match(/^IDFM:([0-9]+)$/);
  if (stopPointMatch) {
    return { kind: "stop_point", id: stopPointMatch[1] };
  }
  return null;
}

function normalizeHexColor(raw: string | undefined): string {
  if (!raw) {
    return DEFAULT_LINE_COLOR;
  }
  const cleaned = raw.trim().replace(/^#/, "");
  if (/^[0-9A-Fa-f]{6}$/.test(cleaned)) {
    return `#${cleaned.toUpperCase()}`;
  }
  return DEFAULT_LINE_COLOR;
}

function normalizeCoord(raw: unknown): number | null {
  const num = Number(raw);
  return Number.isFinite(num) ? num : null;
}

function buildOrClause(field: string, values: string[]): string {
  return values.map((v) => `${field}="${escapeOdsqlString(v)}"`).join(" OR ");
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

async function fetchDatasetRecords<T>(
  dataset: string,
  params: Record<string, string>,
  fetchFn: typeof fetch,
): Promise<T[]> {
  const url = new URL(`${IDFM_OPEN_DATA_BASE}/${dataset}/records`);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  const response = await fetchFn(url.toString(), {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(6_000),
  });
  if (!response.ok) {
    throw new Error(`IDFM Open Data ${dataset} HTTP ${response.status}`);
  }
  const payload = await response.json() as { results?: T[] };
  return Array.isArray(payload.results) ? payload.results : [];
}

function modeRank(mode: string): number {
  switch (mode) {
    case "LocalTrain":
    case "RapidTransit":
      return 0;
    case "Metro":
      return 1;
    case "Tramway":
      return 2;
    default:
      return 3;
  }
}

export async function searchStops(
  rawQuery: string,
  fetchFn: typeof fetch = fetch,
): Promise<SearchStopResult[]> {
  const query = rawQuery.trim();
  const escaped = escapeOdsqlString(query);
  const arretsLignes = await fetchDatasetRecords<ArretsLignesRecord>(
    "arrets-lignes",
    {
      where: `search(stop_name,"${escaped}") OR search(nom_commune,"${escaped}")`,
      limit: "80",
    },
    fetchFn,
  );

  if (arretsLignes.length === 0) {
    return [];
  }

  const stopPointIds = new Set<string>();
  const lineIds = new Set<string>();

  for (const rec of arretsLignes) {
    const parsedStop = parseStopId(rec.stop_id);
    if (parsedStop?.kind === "stop_point") {
      stopPointIds.add(parsedStop.id);
    }
    const parsedLine = idfmLineIdToStifRef(rec.id);
    if (parsedLine) {
      lineIds.add(parsedLine.lineId);
    }
  }

  const arrToZda = new Map<string, string>();
  const lineColors = new Map<string, string>();

  const arrChunks = chunk([...stopPointIds], 35);
  const lineChunks = chunk([...lineIds], 35);

  await Promise.all([
    ...arrChunks.map(async (ids) => {
      try {
        const records = await fetchDatasetRecords<ArretsRecord>(
          "arrets",
          {
            where: buildOrClause("arrid", ids),
            select: "arrid,zdaid",
            limit: "100",
          },
          fetchFn,
        );
        for (const r of records) {
          if (r.arrid && r.zdaid) {
            arrToZda.set(r.arrid, r.zdaid);
          }
        }
      } catch (error) {
        console.warn("search arrets lookup failed:", error instanceof Error ? error.message : error);
      }
    }),
    ...lineChunks.map(async (ids) => {
      try {
        const records = await fetchDatasetRecords<LineRefRecord>(
          "referentiel-des-lignes",
          {
            where: buildOrClause("id_line", ids),
            select: "id_line,colourweb_hexa",
            limit: "100",
          },
          fetchFn,
        );
        for (const r of records) {
          if (r.id_line) {
            lineColors.set(r.id_line, normalizeHexColor(r.colourweb_hexa));
          }
        }
      } catch (error) {
        console.warn("search line color lookup failed:", error instanceof Error ? error.message : error);
      }
    }),
  ]);

  const grouped = new Map<string, { stop: SearchStopResult; lineSet: Set<string> }>();

  for (const rec of arretsLignes) {
    const parsedStop = parseStopId(rec.stop_id);
    const parsedLine = idfmLineIdToStifRef(rec.id);
    const stopName = rec.stop_name?.trim();
    const lat = normalizeCoord(rec.pointgeo?.lat ?? rec.stop_lat);
    const lon = normalizeCoord(rec.pointgeo?.lon ?? rec.stop_lon);

    if (!parsedStop || !parsedLine || !stopName || lat === null || lon === null) {
      continue;
    }

    let monitoringRef: string;
    if (parsedStop.kind === "stop_area") {
      monitoringRef = `STIF:StopArea:SP:${parsedStop.id}:`;
    } else {
      const zdaid = arrToZda.get(parsedStop.id);
      monitoringRef = zdaid
        ? `STIF:StopArea:SP:${zdaid}:`
        : `STIF:StopPoint:Q:${parsedStop.id}:`;
    }

    const mode = rec.mode?.trim() || "Bus";
    const lineLabel = (rec.shortname?.trim() || rec.route_long_name?.trim() || "?").slice(0, 10);
    const color = lineColors.get(parsedLine.lineId) ?? DEFAULT_LINE_COLOR;
    const town = rec.nom_commune?.trim() ?? "";
    const groupKey = `${monitoringRef}|${stopName.toLowerCase()}`;

    let entry = grouped.get(groupKey);
    if (!entry) {
      entry = {
        stop: {
          name: stopName,
          town,
          monitoring_ref: monitoringRef,
          lat,
          lon,
          mode,
          lines: [],
        },
        lineSet: new Set<string>(),
      };
      grouped.set(groupKey, entry);
    }

    if (modeRank(mode) < modeRank(entry.stop.mode)) {
      entry.stop.mode = mode;
    }

    if (!entry.lineSet.has(parsedLine.lineRef) && entry.stop.lines.length < MAX_LINES_PER_STOP) {
      entry.lineSet.add(parsedLine.lineRef);
      entry.stop.lines.push({
        line_ref: parsedLine.lineRef,
        line: lineLabel,
        color,
        mode,
      });
    }
  }

  const lowerQuery = query.toLowerCase();
  const results = [...grouped.values()].map(({ stop }) => {
    stop.lines.sort((a, b) => {
      const modeDiff = modeRank(a.mode) - modeRank(b.mode);
      if (modeDiff !== 0) return modeDiff;
      return a.line.localeCompare(b.line, "fr", { numeric: true });
    });
    return stop;
  });

  results.sort((a, b) => {
    const aExact = a.name.toLowerCase() === lowerQuery ? 0 : a.name.toLowerCase().startsWith(lowerQuery) ? 1 : 2;
    const bExact = b.name.toLowerCase() === lowerQuery ? 0 : b.name.toLowerCase().startsWith(lowerQuery) ? 1 : 2;
    if (aExact !== bExact) return aExact - bExact;

    const modeDiff = modeRank(a.mode) - modeRank(b.mode);
    if (modeDiff !== 0) return modeDiff;

    const lineCountDiff = b.lines.length - a.lines.length;
    if (lineCountDiff !== 0) return lineCountDiff;

    return a.name.localeCompare(b.name, "fr");
  });

  return results.slice(0, MAX_STOP_RESULTS);
}

export async function handleSearchRequest(
  req: Request,
  fetchFn: typeof fetch = fetch,
): Promise<Response> {
  if (req.method === "OPTIONS") {
    return optionsResponse();
  }

  if (req.method !== "GET") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const rawQuery = new URL(req.url).searchParams.get("q") ?? "";
  const query = rawQuery.trim();
  if (query.length < MIN_QUERY_LENGTH || query.length > MAX_QUERY_LENGTH) {
    return jsonResponse(
      { error: `Query parameter q must be between ${MIN_QUERY_LENGTH} and ${MAX_QUERY_LENGTH} characters` },
      400,
    );
  }

  try {
    const stops = await searchStops(query, fetchFn);
    return jsonResponse({ stops });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Open Data error";
    console.error("search error:", message);
    return jsonResponse({ error: "Failed to search stops" }, 502);
  }
}

if (import.meta.main) {
  Deno.serve(async (req: Request): Promise<Response> => {
    return await handleSearchRequest(req);
  });
}
