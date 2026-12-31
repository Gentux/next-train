export interface CachedDeparture {
  depDate: string; // ISO-8601 string
  dirRef: string;
  destRef: string;
  destName: string;
  platform: string | null;
}

export interface StopCacheEntry {
  cache_key: string;
  departures: CachedDeparture[];
  fetched_at: string; // ISO-8601 timestamptz string
}

export interface StopCacheStore {
  getMany(keys: string[]): Promise<Map<string, StopCacheEntry>>;
  upsert(entry: StopCacheEntry): Promise<void>;
}

export const STOP_CACHE_TTL_SECONDS = 300;
export const STOP_CACHE_TTL_MS = STOP_CACHE_TTL_SECONDS * 1_000;
const CACHE_TIMEOUT_MS = 3_000;
const MAX_FUTURE_SKEW_MS = 60_000;

export function makeStopCacheKey(monitoringRef: string, lineRef: string): string {
  return `${monitoringRef}|${lineRef}`;
}

export function isValidCachedDeparture(raw: unknown): raw is CachedDeparture {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return false;
  }
  const d = raw as Record<string, unknown>;
  if (typeof d.depDate !== "string" || Number.isNaN(new Date(d.depDate).getTime())) {
    return false;
  }
  if (
    typeof d.dirRef !== "string" ||
    typeof d.destRef !== "string" ||
    typeof d.destName !== "string"
  ) {
    return false;
  }
  if (d.platform !== null && typeof d.platform !== "string") {
    return false;
  }
  return true;
}

export function isCacheEntryFresh(
  entry: StopCacheEntry | undefined | null,
  now: Date,
  ttlMs: number = STOP_CACHE_TTL_MS,
): entry is StopCacheEntry {
  if (!entry || typeof entry.cache_key !== "string" || typeof entry.fetched_at !== "string") {
    return false;
  }
  if (!Array.isArray(entry.departures) || !entry.departures.every(isValidCachedDeparture)) {
    return false;
  }
  const fetchedMs = new Date(entry.fetched_at).getTime();
  if (!Number.isFinite(fetchedMs)) {
    return false;
  }
  const ageMs = now.getTime() - fetchedMs;
  if (ageMs < -MAX_FUTURE_SKEW_MS) {
    return false;
  }
  return ageMs <= ttlMs;
}

export function encodePostgrestInList(values: string[]): string {
  const quoted = values.map((value) =>
    `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
  );
  return `(${quoted.join(",")})`;
}

export function createSupabaseStopCacheStore(
  supabaseUrl: string,
  serviceRoleKey: string,
  fetchImpl: typeof fetch = fetch,
): StopCacheStore {
  const baseUrl = `${supabaseUrl.replace(/\/$/, "")}/rest/v1/stop_cache`;
  const headers: Record<string, string> = {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    "Content-Type": "application/json",
  };

  return {
    async getMany(keys: string[]): Promise<Map<string, StopCacheEntry>> {
      const result = new Map<string, StopCacheEntry>();
      const uniqueKeys = [...new Set(keys)];
      if (uniqueKeys.length === 0) {
        return result;
      }

      const inFilter = encodeURIComponent(encodePostgrestInList(uniqueKeys));
      const url = `${baseUrl}?cache_key=in.${inFilter}&select=cache_key,departures,fetched_at`;
      const response = await fetchImpl(url, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(CACHE_TIMEOUT_MS),
      });

      if (!response.ok) {
        throw new Error(`Supabase GET stop_cache HTTP ${response.status}`);
      }

      const rows = await response.json();
      if (!Array.isArray(rows)) {
        throw new Error("Supabase GET stop_cache returned non-array payload");
      }

      for (const row of rows) {
        if (row && typeof row === "object" && typeof row.cache_key === "string") {
          result.set(row.cache_key, row as StopCacheEntry);
        }
      }
      return result;
    },

    async upsert(entry: StopCacheEntry): Promise<void> {
      const url = `${baseUrl}?on_conflict=cache_key`;
      const response = await fetchImpl(url, {
        method: "POST",
        headers: {
          ...headers,
          Prefer: "resolution=merge-duplicates,return=minimal",
        },
        body: JSON.stringify(entry),
        signal: AbortSignal.timeout(CACHE_TIMEOUT_MS),
      });

      if (!response.ok) {
        throw new Error(`Supabase POST stop_cache HTTP ${response.status}`);
      }
    },
  };
}
