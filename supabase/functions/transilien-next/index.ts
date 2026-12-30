// Supabase Edge Function: transilien-next
// Queries the PRIM API (stop-monitoring) and returns a compact v1 JSON payload.
// Contract source of truth: SPEC.md

export interface DepartureCard {
  title: string;
  line: string;
  color: string;
  next: number[];
  time: string;
  platform: string | null;
}

export interface StopSchedule {
  id: string;
  name: string;
  lat: number;
  lon: number;
  cards: DepartureCard[];
}

export interface NextTrainResponse {
  updated_at: string;
  stops: StopSchedule[];
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

Deno.serve((req: Request): Response => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (req.method !== "GET") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const primApiKey = Deno.env.get("PRIM_API_KEY");
  if (!primApiKey) {
    return jsonResponse({ error: "PRIM_API_KEY is not configured" }, 500);
  }

  // TODO(v1): Call PRIM stop-monitoring for Bourron-Marlotte-Grez and Paris Gare de Lyon,
  // filter Line R departures, and build a NextTrainResponse payload.
  return jsonResponse({ error: "Not implemented yet" }, 501);
});
