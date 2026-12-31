// Deployed Supabase Edge Function base URL and public publishable key
// (safe for browser clients; never use service_role or PRIM_API_KEY here).
const FUNCTIONS_BASE = "https://epxoxcwmmijclusuwsvz.supabase.co/functions/v1";
const API_URL = `${FUNCTIONS_BASE}/transilien-next`;
const API_TOKEN = "sb_publishable_xKW8GV5v8G2zMDA7olTZQQ_ZppnxOkV";

// Legacy departure cache key removed in v4 (cleaned up on startup).
const LEGACY_CACHE_KEY = "next-train:last-payload";
// Non-departure state persisted for PWA launches where start_url drops query params.
const POSITION_CACHE_KEY = "next-train:last-position";
const PROFILE_CODE_KEY = "next-train:profile-code";
const SHOW_OPTIONAL_KEY = "next-train:show-optional";

const AUTO_REFRESH_MS = 45_000;
const STALE_TTL_MS = 10 * 60_000;
const REFETCH_DISTANCE_KM = 1;
const EARTH_RADIUS_KM = 6371;
const PROFILE_CODE_REGEX = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;

const statusEl = document.getElementById("status");
const stopsEl = document.getElementById("stops");
const refreshBtn = document.getElementById("refresh-btn");
const configLink = document.getElementById("config-link");
const optionalToggle = document.getElementById("optional-toggle");
const profilePillEl = document.getElementById("profile-pill");

let isFetching = false;
let hasFetched = false;
let lastFetchedPosition = null;
let lastData = null;
let lastSuccessMs = null;
let lastErrorMessage = null;
let lastPosition = loadPosition();

function safeStorageGet(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

function safeStorageRemove(key) {
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore storage errors.
  }
}

function normalizeProfileCode(raw) {
  if (typeof raw !== "string") return "";
  const cleaned = raw.trim().toUpperCase();
  return PROFILE_CODE_REGEX.test(cleaned) ? cleaned : "";
}

function resolveInitialPreferences() {
  const params = new URLSearchParams(window.location.search);

  let profileCode = "";
  if (params.has("profile")) {
    const rawProfile = params.get("profile") || "";
    if (rawProfile.trim() === "") {
      safeStorageRemove(PROFILE_CODE_KEY);
    } else {
      const normalized = normalizeProfileCode(rawProfile);
      if (normalized) {
        profileCode = normalized;
        safeStorageSet(PROFILE_CODE_KEY, normalized);
      } else {
        profileCode = rawProfile.trim().toUpperCase();
      }
    }
  } else {
    profileCode = normalizeProfileCode(safeStorageGet(PROFILE_CODE_KEY) || "");
  }

  let showOptional = false;
  if (params.has("show_optional")) {
    const rawOpt = (params.get("show_optional") || "").trim().toLowerCase();
    showOptional = rawOpt === "true" || rawOpt === "1";
    safeStorageSet(SHOW_OPTIONAL_KEY, showOptional ? "1" : "0");
  } else {
    showOptional = safeStorageGet(SHOW_OPTIONAL_KEY) === "1";
  }

  return { profileCode, showOptional };
}

let { profileCode: activeProfileCode, showOptional: activeShowOptional } =
  resolveInitialPreferences();

function updateHeaderLinks() {
  if (activeProfileCode && PROFILE_CODE_REGEX.test(activeProfileCode)) {
    configLink.href = `config.html?code=${encodeURIComponent(activeProfileCode)}`;
    profilePillEl.textContent = `Profile: ${activeProfileCode}`;
    profilePillEl.hidden = false;
  } else {
    configLink.href = "config.html";
    profilePillEl.textContent = "";
    profilePillEl.hidden = true;
  }
  optionalToggle.checked = activeShowOptional;
}

function setStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.classList.toggle("is-error", isError);
}

function formatUpdatedAt(isoString) {
  if (!isoString) return "";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function loadPosition() {
  try {
    const raw = safeStorageGet(POSITION_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed.lat === "number" &&
      typeof parsed.lon === "number"
    ) {
      return { lat: parsed.lat, lon: parsed.lon };
    }
    return null;
  } catch {
    return null;
  }
}

function savePosition(position) {
  safeStorageSet(POSITION_CACHE_KEY, JSON.stringify(position));
}

function toRadians(deg) {
  return (deg * Math.PI) / 180;
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const rLat1 = toRadians(lat1);
  const rLat2 = toRadians(lat2);
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const a = Math.min(
    1,
    sinLat * sinLat + Math.cos(rLat1) * Math.cos(rLat2) * sinLon * sinLon,
  );
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function sortStopsByDistance(stops, position) {
  if (!position || !Array.isArray(stops) || stops.length <= 1) {
    return stops || [];
  }
  return [...stops].sort((a, b) => {
    const distA =
      typeof a.lat === "number" && typeof a.lon === "number"
        ? haversineKm(position.lat, position.lon, a.lat, a.lon)
        : Number.POSITIVE_INFINITY;
    const distB =
      typeof b.lat === "number" && typeof b.lon === "number"
        ? haversineKm(position.lat, position.lon, b.lat, b.lon)
        : Number.POSITIVE_INFINITY;
    return distA - distB;
  });
}

function computeElapsedMinutes() {
  if (lastSuccessMs === null) return 0;
  return Math.max(0, Math.floor((Date.now() - lastSuccessMs) / 60_000));
}

function adjustCardForElapsed(card, elapsedMin) {
  const rawNext = Array.isArray(card.next) ? card.next : [];
  if (elapsedMin <= 0) {
    return {
      ...card,
      next: rawNext,
    };
  }

  const remaining = rawNext
    .map((m) => m - elapsedMin)
    .filter((m) => m >= 0);

  const firstDropped = rawNext.length > 0 && rawNext[0] - elapsedMin < 0;
  return {
    ...card,
    next: remaining,
    time: firstDropped ? "" : card.time,
    platform: firstDropped ? null : card.platform,
  };
}

function renderCard(card, elapsedMin) {
  const adjusted = adjustCardForElapsed(card, elapsedMin);
  const article = document.createElement("article");
  article.className = "card";

  const header = document.createElement("div");
  header.className = "card-header";

  const badge = document.createElement("span");
  badge.className = "line-badge";
  badge.style.setProperty("--line-color", adjusted.color || "#FF82B4");
  badge.textContent = adjusted.line;

  const title = document.createElement("span");
  title.textContent = adjusted.title;

  header.append(badge, title);

  const minutes = document.createElement("div");
  minutes.className = "card-minutes";
  minutes.textContent = adjusted.next.length > 0 ? `${adjusted.next[0]} min` : "—";

  const meta = document.createElement("div");
  meta.className = "card-meta";

  const timeAndPlatform = document.createElement("span");
  const displayTime = adjusted.time || "—";
  timeAndPlatform.textContent = adjusted.platform
    ? `${displayTime} • ${adjusted.platform}`
    : displayTime;

  const following = document.createElement("span");
  following.textContent = adjusted.next.length > 1 ? `next: ${adjusted.next[1]}m` : "";

  meta.append(timeAndPlatform, following);
  article.append(header, minutes, meta);
  return article;
}

function renderStops(data, elapsedMin = 0) {
  stopsEl.replaceChildren();

  const orderedStops = sortStopsByDistance(data.stops || [], lastPosition);
  if (orderedStops.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "No stops to display.";
    stopsEl.append(empty);
    return;
  }

  for (const stop of orderedStops) {
    const section = document.createElement("section");

    const heading = document.createElement("h2");
    heading.className = "stop-title";
    heading.textContent = stop.name;

    section.append(heading);

    if (
      stop.error &&
      typeof stop.error.message === "string" &&
      stop.error.message.trim().length > 0
    ) {
      const stopErrorEl = document.createElement("p");
      stopErrorEl.className = "stop-error";
      stopErrorEl.textContent = stop.error.message;
      section.append(stopErrorEl);
    }

    const cards = Array.isArray(stop.cards) ? stop.cards : [];
    if (cards.length > 0) {
      const list = document.createElement("div");
      list.className = "card-list";
      for (const card of cards) {
        list.append(renderCard(card, elapsedMin));
      }
      section.append(list);
    }

    stopsEl.append(section);
  }
}

function clearRenderedData() {
  lastData = null;
  lastSuccessMs = null;
  stopsEl.replaceChildren();
}

function isInSessionDataFresh() {
  return (
    lastData !== null &&
    lastSuccessMs !== null &&
    Date.now() - lastSuccessMs <= STALE_TTL_MS
  );
}

function updateStaleView() {
  if (!lastErrorMessage) return;
  if (isInSessionDataFresh()) {
    const elapsedMin = computeElapsedMinutes();
    renderStops(lastData, elapsedMin);
    const ageLabel = elapsedMin === 0 ? "<1m ago" : `${elapsedMin}m ago`;
    setStatus(`Offline • ${ageLabel} (${lastErrorMessage})`, true);
  } else {
    clearRenderedData();
    setStatus(`Offline — failed to load departures (${lastErrorMessage}).`, true);
  }
}

function buildRequestUrl(baseUrl, position) {
  const url = new URL(baseUrl);
  if (activeProfileCode) {
    url.searchParams.set("profile", activeProfileCode);
  }
  if (activeShowOptional) {
    url.searchParams.set("show_optional", "true");
  }
  if (position) {
    url.searchParams.set("lat", position.lat.toFixed(5));
    url.searchParams.set("lon", position.lon.toFixed(5));
  }
  return url.toString();
}

function shouldRefetchForPosition(nextPos) {
  if (!hasFetched) return false;
  if (!lastFetchedPosition) return true;
  return (
    haversineKm(
      lastFetchedPosition.lat,
      lastFetchedPosition.lon,
      nextPos.lat,
      nextPos.lon,
    ) >= REFETCH_DISTANCE_KM
  );
}

function requestLocation() {
  if (!navigator.geolocation) return;

  navigator.geolocation.getCurrentPosition(
    (geo) => {
      const nextPos = {
        lat: geo.coords.latitude,
        lon: geo.coords.longitude,
      };
      const prevFirstId =
        lastData && Array.isArray(lastData.stops)
          ? sortStopsByDistance(lastData.stops, lastPosition)[0]?.id
          : null;

      lastPosition = nextPos;
      savePosition(nextPos);

      if (shouldRefetchForPosition(nextPos)) {
        fetchDepartures();
        return;
      }

      if (lastData && Array.isArray(lastData.stops)) {
        const nextFirstId = sortStopsByDistance(lastData.stops, lastPosition)[0]?.id;
        if (nextFirstId !== prevFirstId) {
          renderStops(lastData, lastErrorMessage ? computeElapsedMinutes() : 0);
        }
      }
    },
    () => {
      // Silent fallback to cached position or server order.
    },
    {
      enableHighAccuracy: false,
      timeout: 5_000,
      maximumAge: 5 * 60_000,
    },
  );
}

async function fetchDepartures() {
  if (isFetching) return;
  if (!API_URL || !API_TOKEN) {
    setStatus("Edge Function endpoint not configured yet.", true);
    return;
  }

  const reqPosition = lastPosition;
  const requestUrl = buildRequestUrl(API_URL, reqPosition);
  hasFetched = true;
  lastFetchedPosition = reqPosition;

  isFetching = true;
  refreshBtn.disabled = true;
  if (!lastData) {
    setStatus("Fetching data...");
  }

  try {
    const response = await fetch(requestUrl, {
      headers: {
        Authorization: `Bearer ${API_TOKEN}`,
        apikey: API_TOKEN,
      },
    });
    if (!response.ok) {
      let detail = `HTTP ${response.status}`;
      if (response.status === 404) {
        detail = `Profile ${activeProfileCode || ""} not found`.trim();
      } else {
        try {
          const errBody = await response.json();
          if (errBody && typeof errBody.error === "string" && errBody.error.trim().length > 0) {
            detail = errBody.error.trim();
          }
        } catch {
          // Keep HTTP status fallback when error body is not JSON.
        }
      }
      throw new Error(detail);
    }

    const data = await response.json();
    lastData = data;
    lastSuccessMs = Date.now();
    lastErrorMessage = null;
    renderStops(data, 0);

    const updatedAt = formatUpdatedAt(data.updated_at);
    setStatus(updatedAt ? `Updated at ${updatedAt}` : "Updated");
  } catch (error) {
    lastErrorMessage = error instanceof Error ? error.message : "Network error";
    updateStaleView();
  } finally {
    isFetching = false;
    refreshBtn.disabled = false;
  }
}

refreshBtn.addEventListener("click", fetchDepartures);

optionalToggle.addEventListener("change", () => {
  activeShowOptional = optionalToggle.checked;
  safeStorageSet(SHOW_OPTIONAL_KEY, activeShowOptional ? "1" : "0");
  fetchDepartures();
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    if (lastErrorMessage) {
      updateStaleView();
    }
    fetchDepartures();
  }
});

setInterval(() => {
  if (document.visibilityState === "visible") {
    fetchDepartures();
  }
}, AUTO_REFRESH_MS);

// Clean up any legacy persisted departure payload from v1-v3.
safeStorageRemove(LEGACY_CACHE_KEY);
updateHeaderLinks();
requestLocation();
fetchDepartures();
