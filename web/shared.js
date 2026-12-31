// Shared configuration and lightweight helpers for the zero-build web client.
// Only public Supabase publishable key is stored here (never service_role or PRIM_API_KEY).
window.NextTrainShared = (() => {
  const FUNCTIONS_BASE = "https://epxoxcwmmijclusuwsvz.supabase.co/functions/v1";
  const API_TOKEN = "sb_publishable_xKW8GV5v8G2zMDA7olTZQQ_ZppnxOkV";
  const PROFILE_CODE_REGEX = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;

  const MAX_STOPS = 8;
  const MAX_LABEL_LENGTH = 60;
  const MAX_STOP_NAME_LENGTH = 48;
  const MIN_RADIUS_M = 100;
  const MAX_RADIUS_M = 50_000;
  const REQUEST_TIMEOUT_MS = 10_000;

  function normalizeProfileCode(raw) {
    if (typeof raw !== "string") return "";
    const cleaned = raw.trim().toUpperCase();
    return PROFILE_CODE_REGEX.test(cleaned) ? cleaned : "";
  }

  function apiHeaders(extra = {}) {
    return {
      Authorization: `Bearer ${API_TOKEN}`,
      apikey: API_TOKEN,
      ...extra,
    };
  }

  function createRequestSignal(timeoutMs = REQUEST_TIMEOUT_MS, externalSignal = null) {
    const controller = new AbortController();
    let didTimeout = false;
    const timer = setTimeout(() => {
      didTimeout = true;
      controller.abort(new DOMException("Request timed out", "TimeoutError"));
    }, timeoutMs);

    const onExternalAbort = () => {
      controller.abort(externalSignal.reason);
    };

    if (externalSignal) {
      if (externalSignal.aborted) {
        onExternalAbort();
      } else {
        externalSignal.addEventListener("abort", onExternalAbort, { once: true });
      }
    }

    return {
      signal: controller.signal,
      didTimeout: () => didTimeout,
      cleanup() {
        clearTimeout(timer);
        if (externalSignal) {
          externalSignal.removeEventListener("abort", onExternalAbort);
        }
      },
    };
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
    const { signal: externalSignal, ...fetchOptions } = options;
    const managed = createRequestSignal(timeoutMs, externalSignal || null);
    try {
      return await fetch(url, { ...fetchOptions, signal: managed.signal });
    } catch (error) {
      if (managed.didTimeout()) {
        throw new Error("Request timed out");
      }
      throw error;
    } finally {
      managed.cleanup();
    }
  }

  return {
    FUNCTIONS_BASE,
    API_TOKEN,
    PROFILE_CODE_REGEX,
    MAX_STOPS,
    MAX_LABEL_LENGTH,
    MAX_STOP_NAME_LENGTH,
    MIN_RADIUS_M,
    MAX_RADIUS_M,
    REQUEST_TIMEOUT_MS,
    normalizeProfileCode,
    apiHeaders,
    fetchWithTimeout,
  };
})();
