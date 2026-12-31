export interface PostgrestClient {
  baseUrl: string;
  headers: Record<string, string>;
  request(pathAndQuery: string, init?: RequestInit & { timeoutMs?: number }): Promise<Response>;
}

export function createPostgrestClient(
  supabaseUrl: string,
  serviceRoleKey: string,
  table: string,
  defaultTimeoutMs = 5_000,
  fetchImpl: typeof fetch = fetch,
): PostgrestClient {
  const baseUrl = `${supabaseUrl.replace(/\/$/, "")}/rest/v1/${table}`;
  const headers: Record<string, string> = {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    "Content-Type": "application/json",
  };

  return {
    baseUrl,
    headers,
    request(pathAndQuery: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
      const { timeoutMs = defaultTimeoutMs, headers: extraHeaders, ...rest } = init;
      return fetchImpl(`${baseUrl}${pathAndQuery}`, {
        ...rest,
        headers: {
          ...headers,
          ...(extraHeaders ?? {}),
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    },
  };
}
