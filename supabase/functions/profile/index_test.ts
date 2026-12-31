import {
  generateProfileCode,
  normalizeProfileCode,
  PROFILE_CODE_REGEX,
  ProfileConflictError,
  type ProfileInput,
  type ProfileRecord,
  type ProfileStore,
  validateProfileInput,
} from "../_shared/profiles.ts";
import { assertEquals } from "../_shared/test_utils.ts";
import { handleProfileRequest } from "./index.ts";

function makeMemoryStore(initial: ProfileRecord[] = []): ProfileStore {
  const rows = new Map<string, ProfileRecord>(initial.map((r) => [r.code, r]));
  return {
    getByCode(code: string): Promise<ProfileRecord | null> {
      return Promise.resolve(rows.get(code) ?? null);
    },
    insert(code: string, input: ProfileInput): Promise<ProfileRecord> {
      if (rows.has(code)) {
        return Promise.reject(new ProfileConflictError(code));
      }
      const record: ProfileRecord = {
        code,
        label: input.label,
        stops: input.stops,
        created_at: "2026-12-30T16:00:00.000Z",
      };
      rows.set(code, record);
      return Promise.resolve(record);
    },
  };
}

const SAMPLE_STOP = {
  id: "bourron-r",
  name: "Bourron",
  monitoring_ref: "STIF:StopArea:SP:47124:",
  line_ref: "STIF:Line::C01731:",
  line: "R",
  color: "#ff82b4",
  lat: 48.3324,
  lon: 2.6919,
  priority: "primary" as const,
};

Deno.test("profile code helpers normalize and generate valid unambiguous codes", () => {
  assertEquals(normalizeProfileCode(" k7m2p9 "), "K7M2P9", "lowercase trimmed");
  assertEquals(normalizeProfileCode("000000"), null, "ambiguous zero rejected");
  assertEquals(normalizeProfileCode("ABCDE"), null, "too short rejected");
  for (let i = 0; i < 20; i++) {
    const code = generateProfileCode();
    if (!PROFILE_CODE_REGEX.test(code)) {
      throw new Error(`Invalid generated code: ${code}`);
    }
  }
});

Deno.test("validateProfileInput normalizes colors and rejects invalid payloads", () => {
  const ok = validateProfileInput({
    label: "  Daily commute  ",
    stops: [SAMPLE_STOP],
  });
  assertEquals(ok.ok, true, "valid input");
  if (ok.ok) {
    assertEquals(ok.value.label, "Daily commute", "trimmed label");
    assertEquals(ok.value.stops[0].color, "#FF82B4", "uppercased hex color");
  }

  assertEquals(validateProfileInput({ stops: [] }).ok, false, "empty stops");
  assertEquals(
    validateProfileInput({ stops: Array(9).fill(SAMPLE_STOP) }).ok,
    false,
    "too many stops",
  );
  assertEquals(
    validateProfileInput({ stops: [{ ...SAMPLE_STOP, monitoring_ref: "IDFM:47124" }] }).ok,
    false,
    "non-STIF monitoring_ref rejected",
  );
  assertEquals(
    validateProfileInput({ stops: [{ ...SAMPLE_STOP, color: "pink" }] }).ok,
    false,
    "invalid hex color rejected",
  );
  assertEquals(
    validateProfileInput({
      stops: [{ ...SAMPLE_STOP, priority: "optional", radius_m: 10 }],
    }).ok,
    false,
    "radius too small rejected",
  );
});

Deno.test("POST /profile always creates a new immutable code and retries collisions", async () => {
  const store = makeMemoryStore([
    {
      code: "K7M2P9",
      label: "Existing",
      stops: [{ ...SAMPLE_STOP, color: "#FF82B4" }],
      created_at: "2026-12-30T15:00:00.000Z",
    },
  ]);

  const codes = ["K7M2P9", "W3N8R4"];
  let idx = 0;

  const postRes = await handleProfileRequest(
    new Request("https://example.com/profile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: "K7M2P9", // ignored: profiles are immutable
        label: "Updated",
        stops: [{ ...SAMPLE_STOP, priority: "optional", radius_m: 5000 }],
      }),
    }),
    store,
    () => codes[idx++] ?? "Z9Y8X7",
  );

  assertEquals(postRes.status, 201, "created status");
  const created = await postRes.json() as ProfileRecord;
  assertEquals(created.code, "W3N8R4", "retried past collision to new code");
  assertEquals(created.stops[0].radius_m, 5000, "radius preserved for optional stop");

  const originalRes = await handleProfileRequest(
    new Request("https://example.com/profile?code=k7m2p9"),
    store,
  );
  assertEquals(originalRes.status, 200, "original remains intact");
  const original = await originalRes.json() as ProfileRecord;
  assertEquals(original.label, "Existing", "original not overwritten");

  const missingRes = await handleProfileRequest(
    new Request("https://example.com/profile?code=ABCDEF"),
    store,
  );
  assertEquals(missingRes.status, 404, "missing profile returns 404");

  const badCodeRes = await handleProfileRequest(
    new Request("https://example.com/profile?code=bad!"),
    store,
  );
  assertEquals(badCodeRes.status, 400, "invalid code returns 400");
  assertEquals(badCodeRes.headers.get("Cache-Control"), "no-store", "no-store header");

  const optionsRes = await handleProfileRequest(
    new Request("https://example.com/profile", { method: "OPTIONS" }),
    store,
  );
  assertEquals(optionsRes.status, 204, "OPTIONS returns 204");

  const deleteRes = await handleProfileRequest(
    new Request("https://example.com/profile", { method: "DELETE" }),
    store,
  );
  assertEquals(deleteRes.status, 405, "unsupported method returns 405");
});
