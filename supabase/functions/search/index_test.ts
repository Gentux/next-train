import { assertEquals } from "../_shared/test_utils.ts";
import {
  escapeOdsqlString,
  handleSearchRequest,
  idfmLineIdToStifRef,
  parseStopId,
  searchStops,
} from "./index.ts";

Deno.test("IDFM identifier helpers convert to STIF refs and escape ODSQL safely", () => {
  assertEquals(
    idfmLineIdToStifRef("IDFM:C01731"),
    { lineId: "C01731", lineRef: "STIF:Line::C01731:" },
    "line ref conversion",
  );
  assertEquals(
    parseStopId("IDFM:monomodalStopPlace:47124"),
    { kind: "stop_area", id: "47124" },
    "monomodalStopPlace parsed as stop_area",
  );
  assertEquals(
    parseStopId("IDFM:33753"),
    { kind: "stop_point", id: "33753" },
    "numeric ID parsed as stop_point",
  );
  assertEquals(
    escapeOdsqlString('Gare "de" \\ Lyon'),
    'Gare \\"de\\" \\\\ Lyon',
    "ODSQL escaping",
  );
});

Deno.test("searchStops resolves StopPoint to StopArea, attaches official colors, and merges platforms", async () => {
  const mockFetch: typeof fetch = (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

    if (url.includes("/arrets-lignes/records")) {
      return Promise.resolve(
        new Response(JSON.stringify({
          results: [
            {
              id: "IDFM:C00815",
              stop_id: "IDFM:33753",
              stop_name: "Place de L'Ermitage-Melun",
              nom_commune: "Melun",
              shortname: "34",
              mode: "Bus",
              pointgeo: { lat: 48.5262, lon: 2.6558 },
            },
            {
              id: "IDFM:C01371",
              stop_id: "IDFM:463197",
              stop_name: "Gare de Lyon",
              nom_commune: "Paris",
              shortname: "1",
              mode: "Metro",
              pointgeo: { lat: 48.8458, lon: 2.3736 },
            },
            {
              id: "IDFM:C01371",
              stop_id: "IDFM:22083",
              stop_name: "Gare de Lyon",
              nom_commune: "Paris",
              shortname: "1",
              mode: "Metro",
              pointgeo: { lat: 48.8458, lon: 2.3736 },
            },
            {
              id: "IDFM:C01731",
              stop_id: "IDFM:monomodalStopPlace:470195",
              stop_name: "Gare de Lyon",
              nom_commune: "Paris",
              shortname: "R",
              mode: "LocalTrain",
              pointgeo: { lat: 48.8434, lon: 2.3764 },
            },
          ],
        })),
      );
    }

    if (url.includes("/arrets/records")) {
      return Promise.resolve(
        new Response(JSON.stringify({
          results: [
            { arrid: "33753", zdaid: "426229" },
            { arrid: "463197", zdaid: "43153" },
            { arrid: "22083", zdaid: "43153" },
          ],
        })),
      );
    }

    if (url.includes("/referentiel-des-lignes/records")) {
      return Promise.resolve(
        new Response(JSON.stringify({
          results: [
            { id_line: "C00815", colourweb_hexa: "3c91dc" },
            { id_line: "C01371", colourweb_hexa: "ffbe00" },
            { id_line: "C01731", colourweb_hexa: "ff82b4" },
          ],
        })),
      );
    }

    return Promise.resolve(new Response("not found", { status: 404 }));
  };

  const results = await searchStops("Gare de Lyon", mockFetch);
  assertEquals(results.length, 3, "three grouped stops");
  assertEquals(results[0].monitoring_ref, "STIF:StopArea:SP:470195:", "rail stop first");
  assertEquals(results[0].lines[0].color, "#FF82B4", "line R color");
  assertEquals(results[1].monitoring_ref, "STIF:StopArea:SP:43153:", "metro stop second");
  assertEquals(results[1].lines.length, 1, "duplicate Metro 1 platforms merged");
  assertEquals(results[1].lines[0].color, "#FFBE00", "line 1 color");
  assertEquals(results[2].monitoring_ref, "STIF:StopArea:SP:426229:", "bus stop resolved to zdaid");
  assertEquals(results[2].lines[0].color, "#3C91DC", "bus 34 color");
});

Deno.test("handleSearchRequest validates query length, method, CORS, and upstream errors", async () => {
  const res = await handleSearchRequest(new Request("https://example.com/search?q=a"));
  assertEquals(res.status, 400, "short query rejected");

  const tooLong = "x".repeat(81);
  const longRes = await handleSearchRequest(new Request(`https://example.com/search?q=${tooLong}`));
  assertEquals(longRes.status, 400, "overlong query rejected");

  const optionsRes = await handleSearchRequest(
    new Request("https://example.com/search", { method: "OPTIONS" }),
  );
  assertEquals(optionsRes.status, 204, "OPTIONS returns 204");

  const postRes = await handleSearchRequest(
    new Request("https://example.com/search?q=melun", { method: "POST" }),
  );
  assertEquals(postRes.status, 405, "POST rejected with 405");

  const failRes = await handleSearchRequest(
    new Request("https://example.com/search?q=melun"),
    () => Promise.resolve(new Response("upstream down", { status: 503 })),
  );
  assertEquals(failRes.status, 502, "upstream failure returns 502");
  assertEquals(failRes.headers.get("Cache-Control"), "no-store", "no-store header");
});

Deno.test("searchStops degrades gracefully when arrets or line color lookups fail", async () => {
  const mockFetch: typeof fetch = (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/arrets-lignes/records")) {
      return Promise.resolve(
        new Response(JSON.stringify({
          results: [
            {
              id: "IDFM:C00815",
              stop_id: "IDFM:33753",
              stop_name: "Ermitage",
              nom_commune: "Melun",
              shortname: "34",
              mode: "Bus",
              pointgeo: { lat: 48.5262, lon: 2.6558 },
            },
          ],
        })),
      );
    }
    return Promise.resolve(new Response("down", { status: 500 }));
  };

  const results = await searchStops("Ermitage", mockFetch);
  assertEquals(results.length, 1, "still returns stop result");
  assertEquals(results[0].monitoring_ref, "STIF:StopPoint:Q:33753:", "falls back to StopPoint ref");
  assertEquals(results[0].lines[0].color, "#8A94A6", "falls back to default line color");
});
