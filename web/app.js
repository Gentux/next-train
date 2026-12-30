// Deployed Supabase Edge Function URL and public publishable key
// (safe for browser clients; never use service_role or PRIM_API_KEY here).
const API_URL = "https://epxoxcwmmijclusuwsvz.supabase.co/functions/v1/transilien-next";
const API_TOKEN = "sb_publishable_xKW8GV5v8G2zMDA7olTZQQ_ZppnxOkV";
const CACHE_KEY = "next-train:last-payload";
const AUTO_REFRESH_MS = 45_000;

const statusEl = document.getElementById("status");
const stopsEl = document.getElementById("stops");
const refreshBtn = document.getElementById("refresh-btn");

let hasRenderedData = false;
let isFetching = false;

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

function renderStops(data) {
  stopsEl.replaceChildren();

  for (const stop of data.stops || []) {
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

  hasRenderedData = (data.stops || []).length > 0;
}

async function fetchDepartures() {
  if (isFetching) return;
  if (!API_URL || !API_TOKEN) {
    setStatus("Edge Function endpoint not configured yet.", true);
    return;
  }

  isFetching = true;
  refreshBtn.disabled = true;
  if (!hasRenderedData) {
    setStatus("Loading...");
  }

  try {
    const response = await fetch(API_URL, {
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

fetchDepartures();
