import {
  createSupabaseProfileStore,
  ProfileConflictError,
  type ProfileRecord,
} from "./profiles.ts";
import { assertEquals } from "./test_utils.ts";

const SAMPLE_INPUT = {
  label: "Daily",
  stops: [
    {
      id: "bourron-r",
      name: "Bourron",
      monitoring_ref: "STIF:StopArea:SP:47124:",
      line_ref: "STIF:Line::C01731:",
      line: "R",
      color: "#FF82B4",
      lat: 48.3324,
      lon: 2.6919,
      priority: "primary" as const,
    },
  ],
};

const SAMPLE_RECORD: ProfileRecord = {
  code: "K7M2P9",
  label: "Daily",
  stops: SAMPLE_INPUT.stops,
  created_at: "2026-12-30T16:00:00.000Z",
};

Deno.test("createSupabaseProfileStore handles GET found, missing, and errors", async () => {
  const store = createSupabaseProfileStore(
    "https://example.supabase.co/",
    "service-role-key",
    (input) => {
      const url = String(input);
      if (url.includes("K7M2P9")) {
        return Promise.resolve(
          new Response(JSON.stringify([SAMPLE_RECORD]), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      if (url.includes("W3N8R4")) {
        return Promise.resolve(
          new Response(JSON.stringify([]), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      if (url.includes("BADARR")) {
        return Promise.resolve(
          new Response(JSON.stringify({ not: "array" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      return Promise.resolve(new Response("error", { status: 500 }));
    },
  );

  assertEquals(await store.getByCode("K7M2P9"), SAMPLE_RECORD, "found profile");
  assertEquals(await store.getByCode("W3N8R4"), null, "missing profile");

  let badArrayFailed = false;
  try {
    await store.getByCode("BADARR");
  } catch (err) {
    badArrayFailed = err instanceof Error && err.message.includes("non-array");
  }
  assertEquals(badArrayFailed, true, "non-array GET throws");

  let httpFailed = false;
  try {
    await store.getByCode("ERR500");
  } catch (err) {
    httpFailed = err instanceof Error && err.message.includes("HTTP 500");
  }
  assertEquals(httpFailed, true, "HTTP 500 GET throws");
});

Deno.test("createSupabaseProfileStore handles POST success, 409/23505 collisions, and 500", async () => {
  const store = createSupabaseProfileStore(
    "https://example.supabase.co",
    "service-role-key",
    (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { code: string };
      if (body.code === "K7M2P9") {
        return Promise.resolve(
          new Response(JSON.stringify([SAMPLE_RECORD]), {
            status: 201,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      if (body.code === "DUP409") {
        return Promise.resolve(new Response("conflict", { status: 409 }));
      }
      if (body.code === "DUP235") {
        return Promise.resolve(new Response('{"code":"23505"}', { status: 400 }));
      }
      return Promise.resolve(new Response("boom", { status: 500 }));
    },
  );

  assertEquals(await store.insert("K7M2P9", SAMPLE_INPUT), SAMPLE_RECORD, "created profile");

  let conflict409 = false;
  try {
    await store.insert("DUP409", SAMPLE_INPUT);
  } catch (err) {
    conflict409 = err instanceof ProfileConflictError;
  }
  assertEquals(conflict409, true, "409 maps to ProfileConflictError");

  let conflict23505 = false;
  try {
    await store.insert("DUP235", SAMPLE_INPUT);
  } catch (err) {
    conflict23505 = err instanceof ProfileConflictError;
  }
  assertEquals(conflict23505, true, "23505 maps to ProfileConflictError");

  let serverError = false;
  try {
    await store.insert("ERR500", SAMPLE_INPUT);
  } catch (err) {
    serverError = err instanceof Error && err.message.includes("HTTP 500");
  }
  assertEquals(serverError, true, "HTTP 500 POST throws");
});
