const {
  FUNCTIONS_BASE,
  PROFILE_CODE_REGEX,
  MAX_STOPS,
  MAX_STOP_NAME_LENGTH,
  MIN_RADIUS_M,
  MAX_RADIUS_M,
  apiHeaders,
  fetchWithTimeout,
} = window.NextTrainShared;
const PROFILE_URL = `${FUNCTIONS_BASE}/profile`;
const SEARCH_URL = `${FUNCTIONS_BASE}/search`;

const backLink = document.getElementById("back-link");
const loadCodeInput = document.getElementById("load-code-input");
const loadBtn = document.getElementById("load-btn");
const loadStatus = document.getElementById("load-status");
const searchInput = document.getElementById("search-input");
const searchBtn = document.getElementById("search-btn");
const searchStatus = document.getElementById("search-status");
const searchResultsEl = document.getElementById("search-results");
const stopsCountEl = document.getElementById("stops-count");
const profileLabelInput = document.getElementById("profile-label-input");
const selectedStopsEl = document.getElementById("selected-stops");
const saveBtn = document.getElementById("save-btn");
const saveStatus = document.getElementById("save-status");
const savedBanner = document.getElementById("saved-banner");
const savedCodeEl = document.getElementById("saved-code");
const copyCodeBtn = document.getElementById("copy-code-btn");
const copyUrlBtn = document.getElementById("copy-url-btn");
const openProfileLink = document.getElementById("open-profile-link");

let selectedStops = [];
let lastSavedCode = "";
let searchTimer = null;
let searchAbortController = null;
let searchRequestSeq = 0;
const copyTimers = new WeakMap();

function setHelper(el, message, isError = false) {
  el.textContent = message;
  el.classList.toggle("is-error", isError);
}

function slugifyId(name, line) {
  const base = `${name}-${line}`
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return (base || "stop").slice(0, 40);
}

function makeUniqueId(name, line) {
  const base = slugifyId(name, line);
  const existing = new Set(selectedStops.map((s) => s.id));
  if (!existing.has(base)) return base;
  let counter = 2;
  while (existing.has(`${base.slice(0, 36)}-${counter}`)) {
    counter++;
  }
  return `${base.slice(0, 36)}-${counter}`;
}

function renderSelectedStops() {
  stopsCountEl.textContent = String(selectedStops.length);
  saveBtn.disabled = selectedStops.length === 0;
  selectedStopsEl.replaceChildren();

  if (selectedStops.length === 0) {
    const empty = document.createElement("p");
    empty.className = "helper-text";
    empty.textContent = "Search above and tap a line badge to add a stop.";
    selectedStopsEl.append(empty);
    return;
  }

  selectedStops.forEach((stop, index) => {
    const row = document.createElement("article");
    row.className = "stop-editor";

    const topRow = document.createElement("div");
    topRow.className = "stop-editor-top";

    const badge = document.createElement("span");
    badge.className = "line-badge";
    badge.style.setProperty("--line-color", stop.color || "#FF82B4");
    badge.textContent = stop.line;

    const nameInput = document.createElement("input");
    nameInput.className = "text-input";
    nameInput.type = "text";
    nameInput.maxLength = MAX_STOP_NAME_LENGTH;
    nameInput.value = stop.name;
    nameInput.setAttribute("aria-label", "Display name");
    nameInput.addEventListener("input", () => {
      stop.name = nameInput.value;
    });

    topRow.append(badge, nameInput);

    const controls = document.createElement("div");
    controls.className = "stop-editor-controls";

    const prioritySelect = document.createElement("select");
    prioritySelect.className = "select-input";
    prioritySelect.setAttribute("aria-label", "Priority");
    const optPrimary = new Option("Primary", "primary", false, stop.priority === "primary");
    const optOptional = new Option("Optional", "optional", false, stop.priority === "optional");
    prioritySelect.append(optPrimary, optOptional);

    const radiusInput = document.createElement("input");
    radiusInput.className = "text-input radius-input";
    radiusInput.type = "number";
    radiusInput.min = String(MIN_RADIUS_M);
    radiusInput.max = String(MAX_RADIUS_M);
    radiusInput.step = "100";
    radiusInput.placeholder = "Radius (m)";
    radiusInput.value = stop.radius_m !== null && stop.radius_m !== undefined
      ? String(stop.radius_m)
      : "";
    radiusInput.hidden = stop.priority !== "optional";
    radiusInput.addEventListener("input", () => {
      const val = radiusInput.value.trim();
      stop.radius_m = val === "" ? null : Number(val);
    });

    prioritySelect.addEventListener("change", () => {
      stop.priority = prioritySelect.value;
      if (stop.priority === "optional") {
        if (!stop.radius_m) {
          stop.radius_m = 5000;
          radiusInput.value = "5000";
        }
        radiusInput.hidden = false;
      } else {
        stop.radius_m = null;
        radiusInput.hidden = true;
      }
    });

    const btnGroup = document.createElement("div");
    btnGroup.className = "mini-actions";

    const upBtn = document.createElement("button");
    upBtn.className = "mini-btn";
    upBtn.type = "button";
    upBtn.textContent = "↑";
    upBtn.disabled = index === 0;
    upBtn.title = "Move up";
    upBtn.addEventListener("click", () => {
      const tmp = selectedStops[index - 1];
      selectedStops[index - 1] = selectedStops[index];
      selectedStops[index] = tmp;
      renderSelectedStops();
    });

    const downBtn = document.createElement("button");
    downBtn.className = "mini-btn";
    downBtn.type = "button";
    downBtn.textContent = "↓";
    downBtn.disabled = index === selectedStops.length - 1;
    downBtn.title = "Move down";
    downBtn.addEventListener("click", () => {
      const tmp = selectedStops[index + 1];
      selectedStops[index + 1] = selectedStops[index];
      selectedStops[index] = tmp;
      renderSelectedStops();
    });

    const removeBtn = document.createElement("button");
    removeBtn.className = "mini-btn is-danger";
    removeBtn.type = "button";
    removeBtn.textContent = "✕";
    removeBtn.title = "Remove";
    removeBtn.addEventListener("click", () => {
      selectedStops.splice(index, 1);
      renderSelectedStops();
    });

    btnGroup.append(upBtn, downBtn, removeBtn);
    controls.append(prioritySelect, radiusInput, btnGroup);

    const refMeta = document.createElement("p");
    refMeta.className = "ref-meta";
    refMeta.textContent = `${stop.monitoring_ref} • ${stop.line_ref}`;

    row.append(topRow, controls, refMeta);
    selectedStopsEl.append(row);
  });
}

function addStopLine(stop, line) {
  if (selectedStops.length >= MAX_STOPS) {
    setHelper(saveStatus, `Maximum ${MAX_STOPS} stops per profile.`, true);
    return;
  }

  const alreadyAdded = selectedStops.some(
    (s) => s.monitoring_ref === stop.monitoring_ref && s.line_ref === line.line_ref,
  );
  if (alreadyAdded) {
    setHelper(searchStatus, `${stop.name} (${line.line}) is already added.`, true);
    return;
  }

  selectedStops.push({
    id: makeUniqueId(stop.name, line.line),
    name: stop.name.slice(0, MAX_STOP_NAME_LENGTH),
    monitoring_ref: stop.monitoring_ref,
    line_ref: line.line_ref,
    line: line.line,
    color: line.color,
    lat: stop.lat,
    lon: stop.lon,
    priority: "primary",
    radius_m: null,
  });

  setHelper(searchStatus, `Added ${stop.name} (${line.line}).`);
  setHelper(saveStatus, "");
  renderSelectedStops();
}

function renderSearchResults(stops) {
  searchResultsEl.replaceChildren();
  if (!Array.isArray(stops) || stops.length === 0) {
    setHelper(searchStatus, "No matching stops found.");
    return;
  }

  setHelper(searchStatus, `${stops.length} stop(s) found. Tap a line to add it.`);
  for (const stop of stops) {
    const item = document.createElement("div");
    item.className = "search-item";

    const info = document.createElement("div");
    info.className = "search-item-info";

    const name = document.createElement("strong");
    name.textContent = stop.name;

    const meta = document.createElement("span");
    meta.className = "search-item-meta";
    meta.textContent = stop.town ? `${stop.town} • ${stop.mode}` : stop.mode;

    info.append(name, meta);

    const linesRow = document.createElement("div");
    linesRow.className = "line-picker";

    for (const line of stop.lines || []) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "line-badge-btn";
      btn.style.setProperty("--line-color", line.color || "#8A94A6");
      btn.textContent = line.line;
      btn.title = `Add ${stop.name} line ${line.line}`;
      btn.addEventListener("click", () => addStopLine(stop, line));
      linesRow.append(btn);
    }

    item.append(info, linesRow);
    searchResultsEl.append(item);
  }
}

async function runSearch() {
  const query = searchInput.value.trim();
  if (searchAbortController) {
    searchAbortController.abort();
    searchAbortController = null;
  }
  if (query.length < 2) {
    searchResultsEl.replaceChildren();
    setHelper(searchStatus, "Type at least 2 characters to search.");
    return;
  }

  const requestId = ++searchRequestSeq;
  const controller = new AbortController();
  searchAbortController = controller;

  searchBtn.disabled = true;
  setHelper(searchStatus, "Searching...");
  try {
    const url = `${SEARCH_URL}?q=${encodeURIComponent(query)}`;
    const response = await fetchWithTimeout(url, {
      headers: apiHeaders(),
      signal: controller.signal,
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || `HTTP ${response.status}`);
    }
    if (requestId === searchRequestSeq) {
      renderSearchResults(data.stops);
    }
  } catch (error) {
    if (error && error.name === "AbortError") {
      return;
    }
    if (requestId === searchRequestSeq) {
      searchResultsEl.replaceChildren();
      setHelper(searchStatus, `Search failed (${error.message}).`, true);
    }
  } finally {
    if (requestId === searchRequestSeq) {
      searchAbortController = null;
      searchBtn.disabled = false;
    }
  }
}

async function loadProfile(rawCode) {
  const code = (rawCode || "").trim().toUpperCase();
  if (!PROFILE_CODE_REGEX.test(code)) {
    setHelper(loadStatus, "Enter a valid 6-character profile code.", true);
    return;
  }

  loadBtn.disabled = true;
  setHelper(loadStatus, "Loading profile...");
  try {
    const response = await fetchWithTimeout(`${PROFILE_URL}?code=${encodeURIComponent(code)}`, {
      headers: apiHeaders(),
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || `HTTP ${response.status}`);
    }

    profileLabelInput.value = data.label || "";
    selectedStops = Array.isArray(data.stops)
      ? data.stops.map((s) => ({
        ...s,
        radius_m: typeof s.radius_m === "number" ? s.radius_m : null,
      }))
      : [];
    renderSelectedStops();
    loadCodeInput.value = data.code;
    backLink.href = `index.html?profile=${encodeURIComponent(data.code)}`;
    setHelper(loadStatus, `Loaded ${data.code}. Saving creates a new code.`);
    setHelper(saveStatus, "");
  } catch (error) {
    setHelper(loadStatus, `Could not load profile (${error.message}).`, true);
  } finally {
    loadBtn.disabled = false;
  }
}

function validateSelectedStops() {
  for (let i = 0; i < selectedStops.length; i++) {
    const s = selectedStops[i];
    const name = (s.name || "").trim();
    if (!name || name.length > MAX_STOP_NAME_LENGTH) {
      return `Stop #${i + 1}: name must be 1-${MAX_STOP_NAME_LENGTH} characters.`;
    }
    if (s.priority === "optional" && s.radius_m !== null && s.radius_m !== undefined) {
      const radius = Number(s.radius_m);
      if (!Number.isFinite(radius) || radius < MIN_RADIUS_M || radius > MAX_RADIUS_M) {
        return `Stop "${name}": radius must be between ${MIN_RADIUS_M} and ${MAX_RADIUS_M} m.`;
      }
    }
  }
  return null;
}

async function saveProfile() {
  if (selectedStops.length === 0) return;

  const validationError = validateSelectedStops();
  if (validationError) {
    setHelper(saveStatus, validationError, true);
    return;
  }

  const payload = {
    label: profileLabelInput.value.trim() || null,
    stops: selectedStops.map((s) => {
      const hasRadius = s.priority === "optional" && s.radius_m !== null && s.radius_m !== undefined;
      return {
        id: s.id,
        name: s.name.trim(),
        monitoring_ref: s.monitoring_ref,
        line_ref: s.line_ref,
        line: s.line,
        color: s.color,
        lat: s.lat,
        lon: s.lon,
        priority: s.priority,
        ...(hasRadius ? { radius_m: Number(s.radius_m) } : {}),
      };
    }),
  };

  saveBtn.disabled = true;
  setHelper(saveStatus, "Saving...");
  try {
    const response = await fetchWithTimeout(PROFILE_URL, {
      method: "POST",
      headers: apiHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(payload),
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || `HTTP ${response.status}`);
    }

    lastSavedCode = data.code;
    savedCodeEl.textContent = data.code;
    const viewerUrl = `index.html?profile=${encodeURIComponent(data.code)}`;
    openProfileLink.href = viewerUrl;
    backLink.href = viewerUrl;
    loadCodeInput.value = data.code;
    savedBanner.hidden = false;

    const nextUrl = new URL(window.location.href);
    nextUrl.searchParams.set("code", data.code);
    window.history.replaceState({}, "", nextUrl.toString());

    setHelper(saveStatus, `Created new immutable profile ${data.code}.`);
  } catch (error) {
    setHelper(saveStatus, `Save failed (${error.message}).`, true);
  } finally {
    saveBtn.disabled = selectedStops.length === 0;
  }
}

async function copyText(text, btn, defaultLabel) {
  try {
    await navigator.clipboard.writeText(text);
    const prevTimer = copyTimers.get(btn);
    if (prevTimer) clearTimeout(prevTimer);
    btn.textContent = "Copied!";
    const nextTimer = setTimeout(() => {
      btn.textContent = defaultLabel;
      copyTimers.delete(btn);
    }, 1500);
    copyTimers.set(btn, nextTimer);
  } catch {
    setHelper(saveStatus, "Clipboard unavailable — copy the code manually.", true);
  }
}

loadBtn.addEventListener("click", () => loadProfile(loadCodeInput.value));
loadCodeInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    loadProfile(loadCodeInput.value);
  }
});

searchBtn.addEventListener("click", runSearch);
searchInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    if (searchTimer) clearTimeout(searchTimer);
    runSearch();
  }
});
searchInput.addEventListener("input", () => {
  if (searchTimer) clearTimeout(searchTimer);
  const q = searchInput.value.trim();
  if (q.length < 2) {
    if (searchAbortController) {
      searchAbortController.abort();
      searchAbortController = null;
    }
    searchRequestSeq++;
    searchBtn.disabled = false;
    searchResultsEl.replaceChildren();
    setHelper(searchStatus, "");
    return;
  }
  searchTimer = setTimeout(runSearch, 350);
});

saveBtn.addEventListener("click", saveProfile);
copyCodeBtn.addEventListener("click", () => {
  if (lastSavedCode) copyText(lastSavedCode, copyCodeBtn, "Copy code");
});
copyUrlBtn.addEventListener("click", () => {
  if (lastSavedCode) {
    const absoluteUrl = new URL(
      `index.html?profile=${encodeURIComponent(lastSavedCode)}`,
      window.location.href,
    ).toString();
    copyText(absoluteUrl, copyUrlBtn, "Copy URL");
  }
});

renderSelectedStops();

const params = new URLSearchParams(window.location.search);
const initialCode = params.get("code") || params.get("profile") || "";
if (initialCode) {
  loadCodeInput.value = initialCode.trim().toUpperCase();
  loadProfile(initialCode);
}
