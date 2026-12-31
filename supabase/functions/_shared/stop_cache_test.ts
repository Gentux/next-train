import {
  createSupabaseStopCacheStore,
  encodePostgrestInList,
  isCacheEntryFresh,
  makeStopCacheKey,
  STOP_CACHE_TTL_MS,
  type StopCacheEntry,
} from "./stop_cache.ts";
import { assertEquals } from "./test_utils.ts";

Deno.test("makeStopCacheKey joins monitoring_ref and line_ref with pipe", () => {
  assertEquals(
    makeStopCacheKey("STIF:StopArea:SP:47124:", "STIF:Line::C01731:"),
    "STIF:StopArea:SP:47124:|STIF:Line::C01731:",
    "cache key format",
  );
});

Deno.test("isCacheEntryFresh enforces 300s TTL and validates structure", () => {
  const now = new Date("2026-12-31T10:05:00.000Z");
  const validEntry: StopCacheEntry = {
    cache_key: "STIF:StopArea:SP:47124:|STIF:Line::C01731:",
    fetched_at: new Date(now.getTime() - STOP_CACHE_TTL_MS).toISOString(), // exactly 300s ago
    departures: [
      {
        depDate: "2026-12-31T10:15:00.000Z",
        dirRef: "Retour",
        destRef: "STIF:StopArea:SP:470195:",
        destName: "Paris Gare de Lyon",
        platform: "2",
      },
    ],
  };

  assertEquals(isCacheEntryFresh(validEntry, now), true, "fresh at exact 300s boundary");
  assertEquals(
    isCacheEntryFresh(
      { ...validEntry, fetched_at: new Date(now.getTime() - STOP_CACHE_TTL_MS - 1).toISOString() },
      now,
    ),
    false,
    "expired past 300s",
  );
  assertEquals(
    isCacheEntryFresh({ ...validEntry, departures: [] }, now),
    true,
    "empty departure array is valid and cacheable",
  );
  assertEquals(
    isCacheEntryFresh({ ...validEntry, fetched_at: "not-a-date" }, now),
    false,
    "invalid fetched_at is a miss",
  );
  assertEquals(
    isCacheEntryFresh(
      {
        ...validEntry,
        departures: [{ ...validEntry.departures[0], depDate: "invalid-iso" }],
      },
      now,
    ),
    false,
    "malformed departure depDate is a miss",
  );
  assertEquals(
    isCacheEntryFresh(
      {
        ...validEntry,
        departures: [{ ...validEntry.departures[0], platform: 123 as unknown as null }],
      },
      now,
    ),
    false,
    "non-string/null platform is a miss",
  );
  assertEquals(
    isCacheEntryFresh(
      { ...validEntry, fetched_at: new Date(now.getTime() + 120_000).toISOString() },
      now,
    ),
    false,
    "far-future fetched_at is a miss",
  );
});

Deno.test("encodePostgrestInList quotes and escapes keys safely", () => {
  assertEquals(
    encodePostgrestInList([
      "STIF:StopArea:SP:47124:|STIF:Line::C01731:",
      'weird"key\\value',
    ]),
    '("STIF:StopArea:SP:47124:|STIF:Line::C01731:","weird\\"key\\\\value")',
    "quoted in list",
  );
});

Deno.test("createSupabaseStopCacheStore encodes getMany and upsert requests", async () => {
  const calls: Array<{ url: string; method: string; headers: Headers; body?: string }> = [];
  const sampleEntry: StopCacheEntry = {
    cache_key: "STIF:StopArea:SP:47124:|STIF:Line::C01731:",
    fetched_at: "2026-12-31T10:00:00.000Z",
    departures: [],
  };

  const store = createSupabaseStopCacheStore(
    "https://example.supabase.co/",
    "service-role-key",
    (input, init) => {
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        headers: new Headers(init?.headers),
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      if ((init?.method ?? "GET") === "GET") {
        return Promise.resolve(
          new Response(JSON.stringify([sampleEntry]), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 201 }));
    },
  );

  // Empty keys short-circuits without fetch.
  const emptyMap = await store.getMany([]);
  assertEquals(emptyMap.size, 0, "empty getMany returns empty map");
  assertEquals(calls.length, 0, "no fetch for empty keys");

  const loaded = await store.getMany([sampleEntry.cache_key, sampleEntry.cache_key]);
  assertEquals(loaded.size, 1, "deduped key loaded");
  assertEquals(loaded.get(sampleEntry.cache_key), sampleEntry, "entry returned");
  assertEquals(
    calls[0].url,
    `https://example.supabase.co/rest/v1/stop_cache?cache_key=in.${encodeURIComponent(`("${sampleEntry.cache_key}")`)}&select=cache_key,departures,fetched_at`,
    "getMany URL",
  );
  assertEquals(calls[0].headers.get("apikey"), "service-role-key", "apikey header");

  await store.upsert(sampleEntry);
  assertEquals(
    calls[1].url,
    "https://example.supabase.co/rest/v1/stop_cache?on_conflict=cache_key",
    "upsert URL",
  );
  assertEquals(calls[1].method, "POST", "upsert method");
  assertEquals(
    calls[1].headers.get("Prefer"),
    "resolution=merge-duplicates,return=minimal",
    "upsert Prefer header",
  );
  assertEquals(JSON.parse(calls[1].body!), sampleEntry, "upsert body");
});

Deno.test("createSupabaseStopCacheStore rejects non-array GET and HTTP errors", async () => {
  const nonArrayStore = createSupabaseStopCacheStore(
    "https://example.supabase.co",
    "service-role-key",
    () =>
      Promise.resolve(
        new Response(JSON.stringify({ invalid: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
  );

  let nonArrayFailed = false;
  try {
    await nonArrayStore.getMany(["k1"]);
  } catch (err) {
    nonArrayFailed = err instanceof Error && err.message.includes("non-array");
  }
  assertEquals(nonArrayFailed, true, "non-array payload throws");

  const errorStore = createSupabaseStopCacheStore(
    "https://example.supabase.co",
    "service-role-key",
    () => Promise.resolve(new Response("down", { status: 500 })),
  );

  let getFailed = false;
  try {
    await errorStore.getMany(["k1"]);
  } catch (err) {
    getFailed = err instanceof Error && err.message.includes("HTTP 500");
  }
  assertEquals(getFailed, true, "GET 500 throws");

  let upsertFailed = false;
  try {
    await errorStore.upsert({
      cache_key: "k1",
      fetched_at: "2026-12-31T10:00:00.000Z",
      departures: [],
    });
  } catch (err) {
    upsertFailed = err instanceof Error && err.message.includes("HTTP 500");
  }
  assertEquals(upsertFailed, true, "upsert 500 throws");
});
