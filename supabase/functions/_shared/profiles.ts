export type StopPriority = "primary" | "optional";

export interface ProfileStopConfig {
  id: string;
  name: string;
  monitoring_ref: string;
  line_ref: string;
  line: string;
  color: string;
  lat: number;
  lon: number;
  priority: StopPriority;
  radius_m?: number | null;
}

export interface ProfileRecord {
  code: string;
  label: string | null;
  stops: ProfileStopConfig[];
  created_at: string;
}

export interface ProfileInput {
  label: string | null;
  stops: ProfileStopConfig[];
}

export interface ProfileStore {
  getByCode(code: string): Promise<ProfileRecord | null>;
  insert(code: string, input: ProfileInput): Promise<ProfileRecord>;
}

export class ProfileConflictError extends Error {
  constructor(code: string) {
    super(`Profile code collision: ${code}`);
    this.name = "ProfileConflictError";
  }
}

// Excludes visually ambiguous characters (0, O, 1, I, L).
export const PROFILE_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const PROFILE_CODE_LENGTH = 6;
export const PROFILE_CODE_REGEX = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;

export const MAX_PROFILE_STOPS = 8;
export const MAX_LABEL_LENGTH = 60;
export const MAX_STOP_NAME_LENGTH = 48;
export const MAX_STOP_ID_LENGTH = 48;
export const MAX_LINE_CODE_LENGTH = 10;
export const MIN_RADIUS_M = 100;
export const MAX_RADIUS_M = 50_000;

const STIF_MONITORING_REF_REGEX = /^STIF:(StopArea:SP|StopPoint:Q):[A-Za-z0-9_-]+:$/;
const STIF_LINE_REF_REGEX = /^STIF:Line::[A-Za-z0-9_-]+:$/;
const HEX_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/;
const STOP_ID_REGEX = /^[a-zA-Z0-9_-]+$/;

export function normalizeProfileCode(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const normalized = raw.trim().toUpperCase();
  if (!PROFILE_CODE_REGEX.test(normalized)) {
    return null;
  }
  return normalized;
}

export function generateProfileCode(): string {
  const bytes = new Uint8Array(PROFILE_CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let code = "";
  for (let i = 0; i < PROFILE_CODE_LENGTH; i++) {
    code += PROFILE_CODE_ALPHABET[bytes[i] % PROFILE_CODE_ALPHABET.length];
  }
  return code;
}

export function validateProfileInput(
  raw: unknown,
): { ok: true; value: ProfileInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }

  const record = raw as Record<string, unknown>;
  let label: string | null = null;
  if (record.label !== undefined && record.label !== null) {
    if (typeof record.label !== "string") {
      return { ok: false, error: "label must be a string" };
    }
    const trimmed = record.label.trim();
    if (trimmed.length > MAX_LABEL_LENGTH) {
      return { ok: false, error: `label must be at most ${MAX_LABEL_LENGTH} characters` };
    }
    label = trimmed.length > 0 ? trimmed : null;
  }

  if (!Array.isArray(record.stops)) {
    return { ok: false, error: "stops must be an array" };
  }
  if (record.stops.length === 0 || record.stops.length > MAX_PROFILE_STOPS) {
    return { ok: false, error: `stops must contain between 1 and ${MAX_PROFILE_STOPS} items` };
  }

  const stops: ProfileStopConfig[] = [];
  for (let i = 0; i < record.stops.length; i++) {
    const item = record.stops[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: `stops[${i}] must be an object` };
    }
    const s = item as Record<string, unknown>;

    const id = typeof s.id === "string" ? s.id.trim() : "";
    if (!id || id.length > MAX_STOP_ID_LENGTH || !STOP_ID_REGEX.test(id)) {
      return { ok: false, error: `stops[${i}].id is invalid` };
    }

    const name = typeof s.name === "string" ? s.name.trim() : "";
    if (!name || name.length > MAX_STOP_NAME_LENGTH) {
      return { ok: false, error: `stops[${i}].name must be 1-${MAX_STOP_NAME_LENGTH} characters` };
    }

    const monitoringRef = typeof s.monitoring_ref === "string" ? s.monitoring_ref.trim() : "";
    if (!STIF_MONITORING_REF_REGEX.test(monitoringRef)) {
      return { ok: false, error: `stops[${i}].monitoring_ref must be a valid STIF stop reference` };
    }

    const lineRef = typeof s.line_ref === "string" ? s.line_ref.trim() : "";
    if (!STIF_LINE_REF_REGEX.test(lineRef)) {
      return { ok: false, error: `stops[${i}].line_ref must be a valid STIF line reference` };
    }

    const line = typeof s.line === "string" ? s.line.trim() : "";
    if (!line || line.length > MAX_LINE_CODE_LENGTH) {
      return { ok: false, error: `stops[${i}].line must be 1-${MAX_LINE_CODE_LENGTH} characters` };
    }

    const rawColor = typeof s.color === "string" ? s.color.trim() : "";
    if (!HEX_COLOR_REGEX.test(rawColor)) {
      return { ok: false, error: `stops[${i}].color must be a #RRGGBB hex color` };
    }
    const color = rawColor.toUpperCase();

    const lat = Number(s.lat);
    const lon = Number(s.lon);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      lat < -90 ||
      lat > 90 ||
      lon < -180 ||
      lon > 180
    ) {
      return { ok: false, error: `stops[${i}] coordinates are invalid` };
    }

    const priority = s.priority;
    if (priority !== "primary" && priority !== "optional") {
      return { ok: false, error: `stops[${i}].priority must be "primary" or "optional"` };
    }

    let radiusM: number | null = null;
    if (s.radius_m !== undefined && s.radius_m !== null && s.radius_m !== "") {
      const parsed = Number(s.radius_m);
      if (!Number.isFinite(parsed) || parsed < MIN_RADIUS_M || parsed > MAX_RADIUS_M) {
        return {
          ok: false,
          error: `stops[${i}].radius_m must be between ${MIN_RADIUS_M} and ${MAX_RADIUS_M}`,
        };
      }
      radiusM = Math.round(parsed);
    }

    stops.push({
      id,
      name,
      monitoring_ref: monitoringRef,
      line_ref: lineRef,
      line,
      color,
      lat,
      lon,
      priority,
      ...(priority === "optional" && radiusM !== null ? { radius_m: radiusM } : {}),
    });
  }

  return { ok: true, value: { label, stops } };
}

export function createSupabaseProfileStore(
  supabaseUrl: string,
  serviceRoleKey: string,
): ProfileStore {
  const baseUrl = `${supabaseUrl.replace(/\/$/, "")}/rest/v1/profiles`;
  const headers: Record<string, string> = {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    "Content-Type": "application/json",
  };

  return {
    async getByCode(code: string): Promise<ProfileRecord | null> {
      const url = `${baseUrl}?code=eq.${encodeURIComponent(code)}&select=code,label,stops,created_at&limit=1`;
      const response = await fetch(url, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(5_000),
      });

      if (!response.ok) {
        throw new Error(`Supabase GET profiles HTTP ${response.status}`);
      }

      const rows = await response.json() as ProfileRecord[];
      return rows.length > 0 ? rows[0] : null;
    },

    async insert(code: string, input: ProfileInput): Promise<ProfileRecord> {
      const response = await fetch(baseUrl, {
        method: "POST",
        headers: {
          ...headers,
          Prefer: "return=representation",
        },
        body: JSON.stringify({
          code,
          label: input.label,
          stops: input.stops,
        }),
        signal: AbortSignal.timeout(5_000),
      });

      if (response.status === 409) {
        throw new ProfileConflictError(code);
      }

      if (!response.ok) {
        const body = await response.text().catch(() => "");
        if (body.includes("23505")) {
          throw new ProfileConflictError(code);
        }
        throw new Error(`Supabase POST profiles HTTP ${response.status}`);
      }

      const rows = await response.json() as ProfileRecord[];
      if (rows.length === 0) {
        throw new Error("Supabase POST profiles returned empty representation");
      }
      return rows[0];
    },
  };
}
