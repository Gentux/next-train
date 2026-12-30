import { jsonResponse, optionsResponse } from "../_shared/http.ts";
import {
  createSupabaseProfileStore,
  generateProfileCode,
  normalizeProfileCode,
  ProfileConflictError,
  type ProfileStore,
  validateProfileInput,
} from "../_shared/profiles.ts";

const MAX_INSERT_ATTEMPTS = 5;

export async function handleProfileRequest(
  req: Request,
  store: ProfileStore,
  codeGenerator: () => string = generateProfileCode,
): Promise<Response> {
  if (req.method === "OPTIONS") {
    return optionsResponse();
  }

  if (req.method === "GET") {
    const rawCode = new URL(req.url).searchParams.get("code");
    const code = normalizeProfileCode(rawCode);
    if (!code) {
      return jsonResponse({ error: "Invalid profile code" }, 400);
    }

    try {
      const profile = await store.getByCode(code);
      if (!profile) {
        return jsonResponse({ error: "Profile not found" }, 404);
      }
      return jsonResponse(profile);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Database error";
      console.error("profile GET error:", message);
      return jsonResponse({ error: "Failed to load profile" }, 502);
    }
  }

  if (req.method === "POST") {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400);
    }

    const validated = validateProfileInput(body);
    if (!validated.ok) {
      return jsonResponse({ error: validated.error }, 400);
    }

    for (let attempt = 0; attempt < MAX_INSERT_ATTEMPTS; attempt++) {
      const code = codeGenerator();
      try {
        const created = await store.insert(code, validated.value);
        return jsonResponse(created, 201);
      } catch (error) {
        if (error instanceof ProfileConflictError) {
          continue;
        }
        const message = error instanceof Error ? error.message : "Database error";
        console.error("profile POST error:", message);
        return jsonResponse({ error: "Failed to save profile" }, 502);
      }
    }

    return jsonResponse({ error: "Could not generate a unique profile code" }, 503);
  }

  return jsonResponse({ error: "Method not allowed" }, 405);
}

if (import.meta.main) {
  Deno.serve(async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") {
      return optionsResponse();
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse({ error: "Supabase database credentials are not configured" }, 500);
    }

    const store = createSupabaseProfileStore(supabaseUrl, serviceRoleKey);
    return await handleProfileRequest(req, store);
  });
}
