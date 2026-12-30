import {
  buildNextTrainResponse,
  GDL_STOP_REF,
  isNearMelun,
  LINE_34_COLOR,
  LINE_34_REF,
  LINE_R_REF,
  MELUN_LAT,
  MELUN_LON,
  MONTARGIS_DEST_REF,
  normalizePlatform,
  parseCoordinates,
  type PrimStopMonitoringPayload,
} from "./index.ts";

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
