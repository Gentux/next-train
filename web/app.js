// Set these to your deployed Supabase Edge Function URL and Supabase anon key
// (never use the service_role key or PRIM_API_KEY in the web client).
const API_URL = "";
const API_TOKEN = "";

const statusEl = document.getElementById("status");
const stopsEl = document.getElementById("stops");
const refreshBtn = document.getElementById("refresh-btn");

function setStatus(message) {
  statusEl.textContent = message;
}

function renderCard(card) {
  const article = document.createElement("article");
  article.className = "card";

  const header = document.createElement("div");
  header.className = "card-header";

  const badge = document.createElement("span");
  badge.className = "line-badge";
  badge.style.setProperty("--line-color", card.color || "#E473A7");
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
}

async function fetchDepartures() {
  if (!API_URL) {
    setStatus("Edge Function endpoint not configured yet.");
    return;
  }

  setStatus("Refreshing...");

  try {
    const headers = API_TOKEN
      ? {
          Authorization: `Bearer ${API_TOKEN}`,
          apikey: API_TOKEN,
        }
      : {};
    const response = await fetch(API_URL, { headers });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const data = await response.json();
    renderStops(data);

    const updatedAt = data.updated_at
      ? new Date(data.updated_at).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        })
      : "";
    setStatus(updatedAt ? `Updated at ${updatedAt}` : "Updated");
  } catch (error) {
    setStatus(`Failed to load departures (${error.message}).`);
  }
}

refreshBtn.addEventListener("click", fetchDepartures);
fetchDepartures();
