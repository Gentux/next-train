import { parseCoordinates } from "../_shared/geo.ts";
import type { ProfileRecord, ProfileStore } from "../_shared/profiles.ts";
import {
  makeStopCacheKey,
  STOP_CACHE_TTL_MS,
  type StopCacheEntry,
  type StopCacheStore,
} from "../_shared/stop_cache.ts";
import { assertEquals } from "../_shared/test_utils.ts";
import { buildGenericStopCards, MAX_CARDS_PER_STOP, selectProfileStops } from "./cards.ts";
import {
  BOURRON_STOP_REF,
  GDL_STOP_REF,
  isNearMelun,
  LINE_34_COLOR,
  LINE_34_REF,
  LINE_R_REF,
  MELUN_LAT,
  MELUN_LON,
  MELUN_STOP_REF,
  MONTARGIS_DEST_REF,
} from "./default_stops.ts";
import { handleTransilienNextRequest } from "./index.ts";
import {
  classifyPrimError,
  extractDepartures,
  fetchStopMonitoring,
  normalizePlatform,
  PRIM_INVALID_PAYLOAD_MESSAGE,
  PRIM_RATE_LIMIT_MESSAGE,
  PRIM_TIMEOUT_MESSAGE,
  PrimApiError,
  type PrimStopMonitoringPayload,
} from "./prim.ts";

function makeVisit(params: {
  line?: string;
  dirRef?: string;
  destRef: string;
  destName: string;
  expectedDep?: string;
  aimedDep?: string;
  platform?: string;
  status?: string;
}) {
  return {
    MonitoredVehicleJourney: {
      LineRef: { value: params.line ?? LINE_R_REF },
      DirectionRef: params.dirRef ? { value: params.dirRef } : undefined,
      DestinationRef: { value: params.destRef },
      DestinationName: [{ value: params.destName }],
      MonitoredCall: {
        ExpectedDepartureTime: params.expectedDep,
        AimedDepartureTime: params.aimedDep,
        DepartureStatus: params.status ?? "onTime",
        ArrivalPlatformName: params.platform ? { value: params.platform } : undefined,
      },
    },
  };
}

Deno.test("normalizePlatform maps empty and unknown to null", () => {
  assertEquals(normalizePlatform("1"), "1", "numeric platform");
  assertEquals(normalizePlatform(" V.A "), "V.A", "trimmed platform");
  assertEquals(normalizePlatform("unknown"), null, "unknown lowercase");
  assertEquals(normalizePlatform("UNKNOWN"), null, "unknown uppercase");
  assertEquals(normalizePlatform(""), null, "empty string");
  assertEquals(normalizePlatform(undefined), null, "undefined");
});

Deno.test("parseCoordinates and isNearMelun handle valid, missing, and out-of-range values", () => {
  assertEquals(
    parseCoordinates(new URL("https://example.com/fn")),
    null,
    "missing params",
  );
  assertEquals(
    parseCoordinates(new URL("https://example.com/fn?lat=abc&lon=2.6")),
    null,
    "non-numeric lat",
  );
  assertEquals(
    parseCoordinates(new URL("https://example.com/fn?lat=99&lon=2.6")),
    null,
    "out-of-range lat",
  );
  assertEquals(
    parseCoordinates(new URL("https://example.com/fn?lat=%20&lon=%20")),
    null,
    "whitespace-only coords rejected",
  );

  const atMelun = parseCoordinates(
    new URL(`https://example.com/fn?lat=${MELUN_LAT}&lon=${MELUN_LON}`),
  );
  assertEquals(atMelun, { lat: MELUN_LAT, lon: MELUN_LON }, "valid melun coords");
  assertEquals(isNearMelun(atMelun!), true, "inside 5km");
  assertEquals(isNearMelun({ lat: 48.3422, lon: 2.7106 }), false, "bourron outside 5km");
  assertEquals(isNearMelun({ lat: 48.8448, lon: 2.3735 }), false, "gdl outside 5km");
});

Deno.test("default route filters arrivals, cancelled trains, and past trains", async () => {
  const now = new Date("2026-12-30T10:30:00.000Z");

  const bourronPayload: PrimStopMonitoringPayload = {
    Siri: {
      ServiceDelivery: {
        StopMonitoringDelivery: [
          {
            MonitoredStopVisit: [
              makeVisit({
                dirRef: "Retour",
                destRef: GDL_STOP_REF,
                destName: "Paris Gare de Lyon",
                expectedDep: "2026-12-30T10:29:00.000Z", // past -> ignored
                platform: "2",
              }),
              makeVisit({
                dirRef: "Retour",
                destRef: GDL_STOP_REF,
                destName: "Paris Gare de Lyon",
                expectedDep: "2026-12-30T10:42:00.000Z", // +12m -> 11:42 CET
                platform: "2",
              }),
              makeVisit({
                dirRef: "Retour",
                destRef: GDL_STOP_REF,
                destName: "Paris Gare de Lyon",
                expectedDep: "2026-12-30T11:41:00.000Z", // +71m
                status: "cancelled", // cancelled -> ignored
              }),
              makeVisit({
                dirRef: "Retour",
                destRef: GDL_STOP_REF,
                destName: "Paris Gare de Lyon",
                expectedDep: "2026-12-30T12:41:00.000Z", // +131m
                platform: "2",
              }),
              makeVisit({
                dirRef: "Aller",
                destRef: MONTARGIS_DEST_REF,
                destName: "Montargis",
                expectedDep: "2026-12-30T11:16:30.000Z", // +46m -> 12:16 CET
                platform: "unknown",
              }),
            ],
          },
        ],
      },
    },
  };

  const gdlPayload: PrimStopMonitoringPayload = {
    Siri: {
      ServiceDelivery: {
        StopMonitoringDelivery: [
          {
            MonitoredStopVisit: [
              makeVisit({
                dirRef: "Retour",
                destRef: GDL_STOP_REF,
                destName: "Paris Gare de Lyon",
                expectedDep: "",
                platform: "unknown",
              }),
              makeVisit({
                dirRef: "Aller",
                destRef: "STIF:StopArea:SP:47910:",
                destName: "Montereau",
                expectedDep: "2026-12-30T10:46:00.000Z", // +16m -> 11:46 CET
                platform: "N",
              }),
              makeVisit({
                dirRef: "Aller",
                destRef: MONTARGIS_DEST_REF,
                destName: "Montargis",
                expectedDep: "2026-12-30T11:16:00.000Z", // +46m -> 12:16 CET
                platform: "unknown",
              }),
            ],
          },
        ],
      },
    },
  };

  const res = await handleTransilienNextRequest(
    new Request("https://example.com/transilien-next"),
    {
      primApiKey: "test-key",
      now: () => now,
      fetchStop: (stopRef) =>
        Promise.resolve(stopRef === BOURRON_STOP_REF ? bourronPayload : gdlPayload),
    },
  );
  assertEquals(res.status, 200, "default route returns 200");
  assertEquals(res.headers.get("Cache-Control"), "no-store", "no-store header");
  const result = await res.json() as {
    updated_at: string;
    stops: Array<{ id: string; cards: unknown[] }>;
  };
  assertEquals(result.updated_at, "2026-12-30T10:30:00.000Z", "updated_at");
  assertEquals(result.stops.length, 2, "two stops without melun");

  assertEquals(result.stops[0].cards[0], {
    title: "Bourron → Paris GdL",
    line: "R",
    color: "#FF82B4",
    next: [12, 131],
    time: "11:42",
    platform: "2",
  }, "bourron to paris");

  assertEquals(result.stops[0].cards[1], {
    title: "Bourron → Montargis",
    line: "R",
    color: "#FF82B4",
    next: [46],
    time: "12:16",
    platform: null,
  }, "bourron to montargis");

  assertEquals(result.stops[1].cards[0], {
    title: "GDL → Montargis",
    line: "R",
    color: "#FF82B4",
    next: [46],
    time: "12:16",
    platform: null,
  }, "gdl to montargis");

  assertEquals(result.stops[1].cards[1], {
    title: "GDL → Montereau",
    line: "R",
    color: "#FF82B4",
    next: [16],
    time: "11:46",
    platform: "N",
  }, "gdl to montereau");
});

Deno.test("default route includes Melun bus 34 departures when near Melun", async () => {
  const now = new Date("2026-12-30T13:20:00.000Z"); // 14:20 CET
  const empty: PrimStopMonitoringPayload = {};

  const melunPayload: PrimStopMonitoringPayload = {
    Siri: {
      ServiceDelivery: {
        StopMonitoringDelivery: [
          {
            MonitoredStopVisit: [
              // Inbound arrival at Melun terminus -> ignored
              makeVisit({
                line: LINE_34_REF,
                destRef: "STIF:StopPoint:Q:33753:",
                destName: "Rue de l'Industr",
                expectedDep: "",
              }),
              // Delayed outbound departure (+01:00 offset)
              makeVisit({
                line: LINE_34_REF,
                destRef: "STIF:StopPoint:Q:34048:",
                destName: "Place Verdun",
                expectedDep: "2026-12-30T14:32:30.000+01:00", // +12m
                status: "delayed",
              }),
              makeVisit({
                line: LINE_34_REF,
                destRef: "STIF:StopPoint:Q:34048:",
                destName: "Place Verdun",
                expectedDep: "2026-12-30T15:00:00.000+01:00", // +40m
                status: "onTime",
              }),
              // Wrong line (e.g., RER D) -> ignored
              makeVisit({
                line: "STIF:Line::C01728:",
                destRef: "STIF:StopArea:SP:470195:",
                destName: "Paris Gare de Lyon",
                expectedDep: "2026-12-30T14:25:00.000+01:00",
              }),
            ],
          },
        ],
      },
    },
  };

  const res = await handleTransilienNextRequest(
    new Request(`https://example.com/transilien-next?lat=${MELUN_LAT}&lon=${MELUN_LON}`),
    {
      primApiKey: "test-key",
      now: () => now,
      fetchStop: (stopRef) =>
        Promise.resolve(stopRef === MELUN_STOP_REF ? melunPayload : empty),
    },
  );
  assertEquals(res.status, 200, "returns 200 near melun");
  const result = await res.json() as { stops: Array<{ id: string; cards: unknown[] }> };
  assertEquals(result.stops.length, 3, "includes melun stop");
  assertEquals(result.stops[0].id, "melun", "melun sorted nearest first");
  assertEquals(result.stops[0].cards, [
    {
      title: "Melun → Château-Landon",
      line: "34",
      color: LINE_34_COLOR,
      next: [12, 40],
      time: "14:32",
      platform: null,
    },
  ], "melun bus 34 departures only");
});

Deno.test("buildGenericStopCards groups by DestinationName, sorts soonest, and caps cards", () => {
  const now = new Date("2026-12-30T10:00:00.000Z");
  const visits = [];
  for (let i = 0; i < 8; i++) {
    visits.push(makeVisit({
      line: "STIF:Line::C01728:",
      destRef: `STIF:StopArea:SP:${i}:`,
      destName: `Dest ${i}`,
      expectedDep: new Date(now.getTime() + (8 - i) * 60_000).toISOString(),
    }));
  }
  const departures = extractDepartures(
    { Siri: { ServiceDelivery: { StopMonitoringDelivery: [{ MonitoredStopVisit: visits }] } } },
    now,
    "STIF:Line::C01728:",
  );
  const cards = buildGenericStopCards("Gare de Lyon", departures, now, "D", "#00643C");
  assertEquals(cards.length, MAX_CARDS_PER_STOP, "capped at MAX_CARDS_PER_STOP");
  assertEquals(cards[0].title, "Gare de Lyon → Dest 7", "soonest destination first");
  assertEquals(cards[0].next, [1], "remaining minutes computed");
});

Deno.test("selectProfileStops and handleTransilienNextRequest support profile filtering, GPS sort, and fault isolation", async () => {
  const now = new Date("2026-12-30T10:00:00.000Z");
  const profile: ProfileRecord = {
    code: "K7M2P9",
    label: "Test",
    created_at: "2026-12-30T09:00:00.000Z",
    stops: [
      {
        id: "far-primary",
        name: "Gare de Lyon",
        monitoring_ref: GDL_STOP_REF,
        line_ref: LINE_R_REF,
        line: "R",
        color: "#FF82B4",
        lat: 48.8448,
        lon: 2.3735,
        priority: "primary",
      },
      {
        id: "near-optional",
        name: "Melun",
        monitoring_ref: "STIF:StopArea:SP:426229:",
        line_ref: LINE_34_REF,
        line: "34",
        color: LINE_34_COLOR,
        lat: MELUN_LAT,
        lon: MELUN_LON,
        priority: "optional",
        radius_m: 5000,
      },
      {
        id: "toggle-only-optional",
        name: "Broken Stop",
        monitoring_ref: "STIF:StopArea:SP:999999:",
        line_ref: LINE_R_REF,
        line: "R",
        color: "#FF82B4",
        lat: 48.9,
        lon: 2.5,
        priority: "optional",
      },
    ],
  };

  assertEquals(selectProfileStops(profile.stops, null, false).length, 1, "primary only without coords");
  assertEquals(
    selectProfileStops(profile.stops, { lat: MELUN_LAT, lon: MELUN_LON }, false).length,
    2,
    "includes optional inside radius_m",
  );
  assertEquals(
    selectProfileStops(profile.stops, null, true).length,
    3,
    "show_optional includes all optional stops",
  );

  const store: ProfileStore = {
    getByCode: (code) => Promise.resolve(code === "K7M2P9" ? profile : null),
    insert: () => Promise.reject(new Error("not used")),
  };

  const res = await handleTransilienNextRequest(
    new Request(
      `https://example.com/transilien-next?profile=k7m2p9&lat=${MELUN_LAT}&lon=${MELUN_LON}&show_optional=true`,
    ),
    {
      primApiKey: "test-key",
      profileStore: store,
      now: () => now,
      fetchStop: (stopRef, lineRef) => {
        if (stopRef === "STIF:StopArea:SP:999999:") {
          return Promise.reject(new Error("PRIM 500"));
        }
        return Promise.resolve({
          Siri: {
            ServiceDelivery: {
              StopMonitoringDelivery: [{
                MonitoredStopVisit: [
                  makeVisit({
                    line: lineRef,
                    destRef: "STIF:StopArea:SP:1:",
                    destName: stopRef === GDL_STOP_REF ? "Montargis" : "Place Verdun",
                    expectedDep: "2026-12-30T10:15:00.000Z",
                  }),
                ],
              }],
            },
          },
        });
      },
    },
  );

  assertEquals(res.status, 200, "partial stop failure still returns 200");
  const body = await res.json() as {
    stops: Array<{
      id: string;
      cards: Array<{ title: string }>;
      error?: { message: string; code: string };
    }>;
  };
  assertEquals(body.stops.length, 3, "failed stop kept with error object");
  assertEquals(body.stops[0].id, "near-optional", "nearest stop sorted first");
  assertEquals(body.stops[0].cards[0].title, "Melun → Place Verdun", "generic title format");
  assertEquals(body.stops[0].error, undefined, "successful stop has no error");
  assertEquals(body.stops[1].id, "far-primary", "farther stop second");
  assertEquals(body.stops[2].id, "toggle-only-optional", "failed stop kept in sorted list");
  assertEquals(body.stops[2].cards, [], "failed stop has empty cards");
  assertEquals(body.stops[2].error?.code, "PRIM_UPSTREAM_ERROR", "failed stop error code");

  const badRes = await handleTransilienNextRequest(
    new Request("https://example.com/transilien-next?profile=invalid!"),
    { primApiKey: "test-key", profileStore: store, now: () => now },
  );
  assertEquals(badRes.status, 400, "invalid profile code returns 400");

  const notFoundRes = await handleTransilienNextRequest(
    new Request("https://example.com/transilien-next?profile=W3N8R4"),
    { primApiKey: "test-key", profileStore: store, now: () => now },
  );
  assertEquals(notFoundRes.status, 404, "unknown profile returns 404");
});

function makeMemoryCache(initial: StopCacheEntry[] = []): {
  store: StopCacheStore;
  entries: Map<string, StopCacheEntry>;
  upserts: StopCacheEntry[];
} {
  const entries = new Map<string, StopCacheEntry>();
  const upserts: StopCacheEntry[] = [];
  for (const entry of initial) {
    entries.set(entry.cache_key, entry);
  }
  return {
    entries,
    upserts,
    store: {
      getMany(keys) {
        const out = new Map<string, StopCacheEntry>();
        for (const key of keys) {
          const entry = entries.get(key);
          if (entry) {
            out.set(key, entry);
          }
        }
        return Promise.resolve(out);
      },
      upsert(entry) {
        entries.set(entry.cache_key, entry);
        upserts.push(entry);
        return Promise.resolve();
      },
    },
  };
}

function makePayload(visits: ReturnType<typeof makeVisit>[]): PrimStopMonitoringPayload {
  return {
    Siri: {
      ServiceDelivery: {
        StopMonitoringDelivery: [{ MonitoredStopVisit: visits }],
      },
    },
  };
}

Deno.test("classifyPrimError maps timeout, syntax, and PrimApiError accurately", () => {
  const rateLimit = new PrimApiError(429, "PRIM_RATE_LIMIT", PRIM_RATE_LIMIT_MESSAGE);
  assertEquals(classifyPrimError(rateLimit), rateLimit, "preserves PrimApiError");

  const timeoutErr = new DOMException("timed out", "TimeoutError");
  const classifiedTimeout = classifyPrimError(timeoutErr);
  assertEquals(classifiedTimeout.status, 502, "timeout status 502");
  assertEquals(classifiedTimeout.code, "PRIM_UPSTREAM_ERROR", "timeout code");
  assertEquals(classifiedTimeout.message, PRIM_TIMEOUT_MESSAGE, "timeout message");

  const syntaxErr = new SyntaxError("Unexpected token");
  const classifiedSyntax = classifyPrimError(syntaxErr);
  assertEquals(classifiedSyntax.status, 502, "syntax status 502");
  assertEquals(classifiedSyntax.message, PRIM_INVALID_PAYLOAD_MESSAGE, "syntax message");
});

Deno.test("stop_cache hit skips PRIM fetch and recomputes remaining minutes against server now", async () => {
  const fetchedAt = new Date("2026-12-31T10:00:00.000Z");
  const now = new Date("2026-12-31T10:03:00.000Z"); // +180s (fresh within 300s TTL)
  const bourronKey = makeStopCacheKey(BOURRON_STOP_REF, LINE_R_REF);
  const gdlKey = makeStopCacheKey(GDL_STOP_REF, LINE_R_REF);

  const cache = makeMemoryCache([
    {
      cache_key: bourronKey,
      fetched_at: fetchedAt.toISOString(),
      departures: [
        {
          depDate: "2026-12-31T10:02:00.000Z", // passed before now -> dropped
          dirRef: "Retour",
          destRef: GDL_STOP_REF,
          destName: "Paris Gare de Lyon",
          platform: "1",
        },
        {
          depDate: "2026-12-31T10:15:00.000Z", // +12m
          dirRef: "Retour",
          destRef: GDL_STOP_REF,
          destName: "Paris Gare de Lyon",
          platform: "2",
        },
        {
          depDate: "2026-12-31T10:45:00.000Z", // +42m
          dirRef: "Retour",
          destRef: GDL_STOP_REF,
          destName: "Paris Gare de Lyon",
          platform: "2",
        },
      ],
    },
    {
      cache_key: gdlKey,
      fetched_at: fetchedAt.toISOString(),
      departures: [],
    },
  ]);

  let fetchCalls = 0;
  const res = await handleTransilienNextRequest(
    new Request("https://example.com/transilien-next"),
    {
      primApiKey: "test-key",
      cacheStore: cache.store,
      now: () => now,
      fetchStop: () => {
        fetchCalls++;
        return Promise.reject(new Error("should not call PRIM on cache hit"));
      },
    },
  );

  assertEquals(fetchCalls, 0, "zero PRIM calls on fresh cache hit");
  assertEquals(res.status, 200, "returns 200");
  const body = await res.json() as {
    updated_at: string;
    stops: Array<{ id: string; cards: Array<{ next: number[]; time: string; platform: string | null }> }>;
  };
  assertEquals(body.updated_at, now.toISOString(), "updated_at stays response timestamp");
  assertEquals(body.stops[0].cards[0].next, [12, 42], "past departure dropped and minutes recomputed");
  assertEquals(body.stops[0].cards[0].time, "11:15", "first valid departure clock time CET");
  assertEquals(body.stops[0].cards[0].platform, "2", "platform from first remaining departure");
});

Deno.test("cache miss upserts minimal departures including empty arrays and rejects stale-if-error", async () => {
  const now = new Date("2026-12-31T10:10:00.000Z");
  const bourronKey = makeStopCacheKey(BOURRON_STOP_REF, LINE_R_REF);
  const gdlKey = makeStopCacheKey(GDL_STOP_REF, LINE_R_REF);

  // Bourron entry is expired (>300s) and upstream fails with 429 -> must NOT serve expired data.
  const cache = makeMemoryCache([
    {
      cache_key: bourronKey,
      fetched_at: new Date(now.getTime() - STOP_CACHE_TTL_MS - 1_000).toISOString(),
      departures: [
        {
          depDate: "2026-12-31T10:25:00.000Z",
          dirRef: "Retour",
          destRef: GDL_STOP_REF,
          destName: "Paris Gare de Lyon",
          platform: "2",
        },
      ],
    },
  ]);

  const res = await handleTransilienNextRequest(
    new Request("https://example.com/transilien-next"),
    {
      primApiKey: "test-key",
      cacheStore: cache.store,
      now: () => now,
      fetchStop: (stopRef) => {
        if (stopRef === BOURRON_STOP_REF) {
          return Promise.reject(new PrimApiError(429, "PRIM_RATE_LIMIT", PRIM_RATE_LIMIT_MESSAGE));
        }
        return Promise.resolve(makePayload([]));
      },
    },
  );

  assertEquals(res.status, 200, "partial failure on default route returns 200");
  const body = await res.json() as {
    stops: Array<{ id: string; cards: unknown[]; error?: { message: string; code: string } }>;
  };
  assertEquals(body.stops[0].id, "bourron", "bourron kept");
  assertEquals(body.stops[0].cards, [], "no stale departures served");
  assertEquals(
    body.stops[0].error,
    { message: PRIM_RATE_LIMIT_MESSAGE, code: "PRIM_RATE_LIMIT" },
    "explicit rate limit error",
  );
  assertEquals(body.stops[1].id, "gdl", "gdl succeeded");
  assertEquals(body.stops[1].error, undefined, "no error on gdl");

  // Only GDL (succeeded) was upserted, with minimal empty departures array.
  assertEquals(cache.upserts.length, 1, "only successful stop upserted");
  assertEquals(cache.upserts[0].cache_key, gdlKey, "gdl key upserted");
  assertEquals(cache.upserts[0].departures, [], "empty departures cached");
  assertEquals(cache.upserts[0].fetched_at, now.toISOString(), "fetched_at stored");
});

Deno.test("total failure returns 429 precedence over 502 on both default and profile routes", async () => {
  const now = new Date("2026-12-31T10:10:00.000Z");

  const defaultRes = await handleTransilienNextRequest(
    new Request("https://example.com/transilien-next?show_optional=true"),
    {
      primApiKey: "test-key",
      now: () => now,
      fetchStop: (stopRef) => {
        if (stopRef === MELUN_STOP_REF) {
          return Promise.reject(new PrimApiError(429, "PRIM_RATE_LIMIT", PRIM_RATE_LIMIT_MESSAGE));
        }
        return Promise.reject(
          new PrimApiError(502, "PRIM_UPSTREAM_ERROR", "Failed to fetch: PRIM API returned HTTP 503"),
        );
      },
    },
  );
  assertEquals(defaultRes.status, 429, "429 takes precedence over 502");
  assertEquals(
    await defaultRes.json(),
    { error: PRIM_RATE_LIMIT_MESSAGE, code: "PRIM_RATE_LIMIT" },
    "total failure body",
  );

  const profile: ProfileRecord = {
    code: "K7M2P9",
    label: "Err",
    created_at: "2026-12-30T09:00:00.000Z",
    stops: [
      {
        id: "s1",
        name: "Stop 1",
        monitoring_ref: BOURRON_STOP_REF,
        line_ref: LINE_R_REF,
        line: "R",
        color: "#FF82B4",
        lat: 48.34,
        lon: 2.71,
        priority: "primary",
      },
    ],
  };
  const store: ProfileStore = {
    getByCode: () => Promise.resolve(profile),
    insert: () => Promise.reject(new Error("not used")),
  };
  const profileRes = await handleTransilienNextRequest(
    new Request("https://example.com/transilien-next?profile=K7M2P9"),
    {
      primApiKey: "test-key",
      profileStore: store,
      now: () => now,
      fetchStop: () =>
        Promise.reject(
          new PrimApiError(502, "PRIM_UPSTREAM_ERROR", "Failed to fetch: PRIM API returned HTTP 500"),
        ),
    },
  );
  assertEquals(profileRes.status, 502, "all 502 returns 502");
  assertEquals(
    await profileRes.json(),
    { error: "Failed to fetch: PRIM API returned HTTP 500", code: "PRIM_UPSTREAM_ERROR" },
    "profile total failure body",
  );
});

Deno.test("uncached upstream fetches respect max concurrency of 2 and deduplicate identical pairs", async () => {
  const now = new Date("2026-12-31T10:10:00.000Z");
  const profile: ProfileRecord = {
    code: "K7M2P9",
    label: "Many",
    created_at: "2026-12-30T09:00:00.000Z",
    stops: [
      {
        id: "cached",
        name: "Cached",
        monitoring_ref: "STIF:StopArea:SP:100:",
        line_ref: LINE_R_REF,
        line: "R",
        color: "#FF82B4",
        lat: 48.1,
        lon: 2.1,
        priority: "primary",
      },
      {
        id: "miss1",
        name: "Miss 1",
        monitoring_ref: "STIF:StopArea:SP:101:",
        line_ref: LINE_R_REF,
        line: "R",
        color: "#FF82B4",
        lat: 48.2,
        lon: 2.2,
        priority: "primary",
      },
      {
        id: "miss1-dup",
        name: "Miss 1 Dup",
        monitoring_ref: "STIF:StopArea:SP:101:",
        line_ref: LINE_R_REF,
        line: "R",
        color: "#FF82B4",
        lat: 48.2,
        lon: 2.2,
        priority: "primary",
      },
      {
        id: "miss2",
        name: "Miss 2",
        monitoring_ref: "STIF:StopArea:SP:102:",
        line_ref: LINE_R_REF,
        line: "R",
        color: "#FF82B4",
        lat: 48.3,
        lon: 2.3,
        priority: "primary",
      },
      {
        id: "miss3",
        name: "Miss 3",
        monitoring_ref: "STIF:StopArea:SP:103:",
        line_ref: LINE_R_REF,
        line: "R",
        color: "#FF82B4",
        lat: 48.4,
        lon: 2.4,
        priority: "primary",
      },
      {
        id: "miss4",
        name: "Miss 4",
        monitoring_ref: "STIF:StopArea:SP:104:",
        line_ref: LINE_R_REF,
        line: "R",
        color: "#FF82B4",
        lat: 48.5,
        lon: 2.5,
        priority: "primary",
      },
    ],
  };

  const cache = makeMemoryCache([
    {
      cache_key: makeStopCacheKey("STIF:StopArea:SP:100:", LINE_R_REF),
      fetched_at: now.toISOString(),
      departures: [],
    },
  ]);

  let inFlight = 0;
  let maxInFlight = 0;
  const fetchedRefs: string[] = [];

  const res = await handleTransilienNextRequest(
    new Request("https://example.com/transilien-next?profile=K7M2P9"),
    {
      primApiKey: "test-key",
      profileStore: {
        getByCode: () => Promise.resolve(profile),
        insert: () => Promise.reject(new Error("not used")),
      },
      cacheStore: cache.store,
      now: () => now,
      fetchStop: async (stopRef) => {
        inFlight++;
        if (inFlight > maxInFlight) {
          maxInFlight = inFlight;
        }
        fetchedRefs.push(stopRef);
        await new Promise((resolve) => setTimeout(resolve, 10));
        inFlight--;
        return makePayload([]);
      },
    },
  );

  assertEquals(res.status, 200, "all stops resolved");
  assertEquals(maxInFlight <= 2, true, `expected maxInFlight <= 2, got ${maxInFlight}`);
  assertEquals(fetchedRefs.length, 4, "cached skipped and duplicate pair deduplicated");
});

Deno.test("cache read/write failures degrade gracefully without breaking live response", async () => {
  const now = new Date("2026-12-31T10:10:00.000Z");
  const failingCache: StopCacheStore = {
    getMany: () => Promise.reject(new Error("DB read down")),
    upsert: () => Promise.reject(new Error("DB write down")),
  };

  const res = await handleTransilienNextRequest(
    new Request("https://example.com/transilien-next"),
    {
      primApiKey: "test-key",
      cacheStore: failingCache,
      now: () => now,
      fetchStop: () => Promise.resolve(makePayload([])),
    },
  );
  assertEquals(res.status, 200, "still returns live response despite cache failure");
});

Deno.test("fetchStopMonitoring classifies 429, 5xx, timeout, invalid JSON, and bad SIRI payload", async () => {
  const valid = await fetchStopMonitoring(
    BOURRON_STOP_REF,
    LINE_R_REF,
    "key",
    () => Promise.resolve(new Response(JSON.stringify(makePayload([])), { status: 200 })),
  );
  assertEquals(valid, makePayload([]), "valid payload returned");

  const cases: Array<{
    name: string;
    fetchImpl: typeof fetch;
    expectedStatus: 429 | 502;
    expectedCode: string;
    expectedMessage: string;
  }> = [
    {
      name: "429 rate limit",
      fetchImpl: () => Promise.resolve(new Response("slow down", { status: 429 })),
      expectedStatus: 429,
      expectedCode: "PRIM_RATE_LIMIT",
      expectedMessage: PRIM_RATE_LIMIT_MESSAGE,
    },
    {
      name: "503 upstream",
      fetchImpl: () => Promise.resolve(new Response("unavailable", { status: 503 })),
      expectedStatus: 502,
      expectedCode: "PRIM_UPSTREAM_ERROR",
      expectedMessage: "Failed to fetch: PRIM API returned HTTP 503",
    },
    {
      name: "timeout",
      fetchImpl: () => Promise.reject(new DOMException("timed out", "TimeoutError")),
      expectedStatus: 502,
      expectedCode: "PRIM_UPSTREAM_ERROR",
      expectedMessage: PRIM_TIMEOUT_MESSAGE,
    },
    {
      name: "invalid json",
      fetchImpl: () => Promise.resolve(new Response("{not-json", { status: 200 })),
      expectedStatus: 502,
      expectedCode: "PRIM_UPSTREAM_ERROR",
      expectedMessage: PRIM_INVALID_PAYLOAD_MESSAGE,
    },
    {
      name: "invalid siri structure",
      fetchImpl: () => Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 })),
      expectedStatus: 502,
      expectedCode: "PRIM_UPSTREAM_ERROR",
      expectedMessage: PRIM_INVALID_PAYLOAD_MESSAGE,
    },
  ];

  for (const tc of cases) {
    let caught: PrimApiError | null = null;
    try {
      await fetchStopMonitoring(BOURRON_STOP_REF, LINE_R_REF, "key", tc.fetchImpl);
    } catch (err) {
      if (err instanceof PrimApiError) {
        caught = err;
      }
    }
    assertEquals(caught?.status, tc.expectedStatus, `${tc.name} status`);
    assertEquals(caught?.code, tc.expectedCode, `${tc.name} code`);
    assertEquals(caught?.message, tc.expectedMessage, `${tc.name} message`);
  }
});

Deno.test("handleTransilienNextRequest enforces HTTP methods, CORS, missing API key, and DB errors", async () => {
  const optionsRes = await handleTransilienNextRequest(
    new Request("https://example.com/transilien-next", { method: "OPTIONS" }),
  );
  assertEquals(optionsRes.status, 204, "OPTIONS returns 204");

  const postRes = await handleTransilienNextRequest(
    new Request("https://example.com/transilien-next", { method: "POST" }),
  );
  assertEquals(postRes.status, 405, "POST returns 405");

  const noKeyRes = await handleTransilienNextRequest(
    new Request("https://example.com/transilien-next"),
  );
  assertEquals(noKeyRes.status, 500, "missing PRIM_API_KEY returns 500");

  const dbFailStore: ProfileStore = {
    getByCode: () => Promise.reject(new Error("DB offline")),
    insert: () => Promise.reject(new Error("not used")),
  };
  const dbFailRes = await handleTransilienNextRequest(
    new Request("https://example.com/transilien-next?profile=K7M2P9"),
    { primApiKey: "test-key", profileStore: dbFailStore },
  );
  assertEquals(dbFailRes.status, 502, "profile lookup failure returns 502");
});
