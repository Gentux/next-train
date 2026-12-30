import {
  buildGenericStopCards,
  buildNextTrainResponse,
  extractDepartures,
  GDL_STOP_REF,
  handleTransilienNextRequest,
  isNearMelun,
  LINE_34_COLOR,
  LINE_34_REF,
  LINE_R_REF,
  MAX_CARDS_PER_STOP,
  MELUN_LAT,
  MELUN_LON,
  MONTARGIS_DEST_REF,
  normalizePlatform,
  parseCoordinates,
  type PrimStopMonitoringPayload,
  selectProfileStops,
} from "./index.ts";
import type { ProfileRecord, ProfileStore } from "../_shared/profiles.ts";

function assertEquals<T>(actual: T, expected: T, label: string): void {
  const actualJson = JSON.stringify(actual);
  const expectedJson = JSON.stringify(expected);
  if (actualJson !== expectedJson) {
    throw new Error(`${label}\n  expected: ${expectedJson}\n  actual:   ${actualJson}`);
  }
}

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

  const atMelun = parseCoordinates(
    new URL(`https://example.com/fn?lat=${MELUN_LAT}&lon=${MELUN_LON}`),
  );
  assertEquals(atMelun, { lat: MELUN_LAT, lon: MELUN_LON }, "valid melun coords");
  assertEquals(isNearMelun(atMelun!), true, "inside 5km");
  assertEquals(isNearMelun({ lat: 48.3422, lon: 2.7106 }), false, "bourron outside 5km");
  assertEquals(isNearMelun({ lat: 48.8448, lon: 2.3735 }), false, "gdl outside 5km");
});

Deno.test("buildNextTrainResponse filters arrivals, cancelled trains, and past trains", () => {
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

  const result = buildNextTrainResponse(bourronPayload, gdlPayload, now);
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

Deno.test("buildNextTrainResponse includes Melun bus 34 departures only when payload provided", () => {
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

  const result = buildNextTrainResponse(empty, empty, now, melunPayload);
  assertEquals(result.stops.length, 3, "includes melun stop");
  assertEquals(result.stops[2].id, "melun", "melun id");
  assertEquals(result.stops[2].cards, [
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
  const body = await res.json() as { stops: Array<{ id: string; cards: Array<{ title: string }> }> };
  assertEquals(body.stops.length, 2, "failed stop omitted");
  assertEquals(body.stops[0].id, "near-optional", "nearest stop sorted first");
  assertEquals(body.stops[0].cards[0].title, "Melun → Place Verdun", "generic title format");
  assertEquals(body.stops[1].id, "far-primary", "farther stop second");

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
