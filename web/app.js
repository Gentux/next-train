// Deployed Supabase Edge Function URL and public publishable key
// (safe for browser clients; never use service_role or PRIM_API_KEY here).
const API_URL = "https://epxoxcwmmijclusuwsvz.supabase.co/functions/v1/transilien-next";
const API_TOKEN = "sb_publishable_xKW8GV5v8G2zMDA7olTZQQ_ZppnxOkV";
const CACHE_KEY = "next-train:last-payload";
const POSITION_CACHE_KEY = "next-train:last-position";
const AUTO_REFRESH_MS = 45_000;
const REFETCH_DISTANCE_KM = 1;
const EARTH_RADIUS_KM = 6371;

const statusEl = document.getElementById("status");
const stopsEl = document.getElementById("stops");
const refreshBtn = document.getElementById("refresh-btn");

let hasRenderedData = false;
let isFetching = false;
let hasFetched = false;
let lastFetchedPosition = null;
let lastData = null;
let lastPosition = loadPosition();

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

function loadCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && Array.isArray(parsed.stops) ? parsed : null;
  } catch {
    return null;
  }
}

function saveCache(data) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

function renderCard(card) {
  const article = document.createElement("article");
  article.className = "card";

  const header = document.createElement("div");
  header.className = "card-header";

  const badge = document.createElement("span");
  badge.className = "line-badge";
  badge.style.setProperty("--line-color", card.color || "#FF82B4");
  badge.textContent = card.line;

  const title = document.createElement("span");
  title.textContent = card.title;

  header.append(badge, title);

  const minutes = document.createElement("div");
  minutes.className = "card-minutes";
  minutes.textContent = card.next.length > 0 ? `${card.next[0]} min` : "—";

  const meta = document.createElement("div");
  meta.className = "card-meta";

  const timeAndPlatform = document.createElement("span");
  const displayTime = card.time || "—";
  timeAndPlatform.textContent = card.platform
    ? `${displayTime} • ${card.platform}`
    : displayTime;

  const following = document.createElement("span");
  following.textContent = card.next.length > 1 ? `next: ${card.next[1]}m` : "";

  meta.append(timeAndPlatform, following);
  article.append(header, minutes, meta);
  return article;
}

function loadPosition() {
  try {
    const raw = localStorage.getItem(POSITION_CACHE_KEY);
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
  try {
    localStorage.setItem(POSITION_CACHE_KEY, JSON.stringify(position));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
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

function renderStops(data) {
  lastData = data;
  stopsEl.replaceChildren();

  const orderedStops = sortStopsByDistance(data.stops || [], lastPosition);
  for (const stop of orderedStops) {
    const section = document.createElement("section");

    const heading = document.createElement("h2");
    heading.className = "stop-title";
    heading.textContent = stop.name;

    const list = document.createElement("div");
    list.className = "card-list";
    for (const card of stop.cards || []) {
      list.append(renderCard(card));
    }

    section.append(heading, list);
    stopsEl.append(section);
  }

  hasRenderedData = orderedStops.length > 0;
}

function buildRequestUrl(baseUrl, position) {
  if (!position) return baseUrl;
  const separator = baseUrl.includes("?") ? "&" : "?";
  return `${baseUrl}${separator}lat=${position.lat.toFixed(5)}&lon=${position.lon.toFixed(5)}`;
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
          renderStops(lastData);
        }
      }
    },
    () => {
      // Silent fallback to cached position or default stop order.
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
  if (!hasRenderedData) {
    setStatus("Loading...");
  }

  try {
    const response = await fetch(requestUrl, {
      headers: {
        Authorization: `Bearer ${API_TOKEN}`,
        apikey: API_TOKEN,
      },
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const data = await response.json();
    renderStops(data);
    saveCache(data);

    const updatedAt = formatUpdatedAt(data.updated_at);
    setStatus(updatedAt ? `Updated at ${updatedAt}` : "Updated");
  } catch (error) {
    const prefix = hasRenderedData ? "Cached • " : "";
    setStatus(`${prefix}Failed to load departures (${error.message}).`, true);
  } finally {
    isFetching = false;
    refreshBtn.disabled = false;
  }
}

refreshBtn.addEventListener("click", fetchDepartures);

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    fetchDepartures();
  }
});

setInterval(() => {
  if (document.visibilityState === "visible") {
    fetchDepartures();
  }
}, AUTO_REFRESH_MS);

const cached = loadCache();
if (cached) {
  renderStops(cached);
  const cachedAt = formatUpdatedAt(cached.updated_at);
  setStatus(cachedAt ? `Cached from ${cachedAt}` : "Cached");
}

requestLocation();
fetchDepartures();
