const API = "/api/v1";

const state = {
  ready: false,
  modelsReady: true,
  activeJob: null,
  view: "photos",
  page: 1,
  perPage: 48,
  total: 0,
  people: [],
  roots: [],
  months: [],
  selectedPeople: [],     // person_ids in the current search
  peopleMode: "all",      // "all" = every selected person must be in the photo
  untaggedOnly: false,    // photos with faces but no identified people
  near: null,             // {lat, lon, km} — "photos taken near here"
  results: [],            // photos currently in the grid, for modal navigation
  modalIndex: -1,         // position of the open photo within results
  similarTo: null,
  currentPerson: null,
  selectedFaces: new Set(),
  selectedModalFace: null,
  modalImageId: null,
  forgetArmed: false,
  mergeArmedId: null,
  albums: [],
  currentAlbum: null,
  albumPage: 1,
  albumSeq: 0,
  albumDeleteArmed: false,
  loadCount: 0,
  selection: new Set(),   // image_ids picked for a batch action
  selectionAnchor: -1,    // index of the last toggle, for shift-ranges
  selectionScope: "photos", // "photos" or "album" — where the picks live
  trashArmed: false,
  imageQuery: null,       // {url, label, blob} — active search-by-image chip
  savedFilterExtras: {},  // filters restored from a saved search without a dedicated control
  modalTrashArmed: false, // Delete pressed once in the viewer, awaiting confirm
  searchSeq: 0,           // guards against an out-of-order search response winning
  randomSeed: null,       // stable shuffle seed, reused while paging a "Shuffle"
};

const RECENT_KEY = "photolib.recentSearches";
const DISMISSED_KEY = "photolib.dismissedMerges";
const RECENT_LIMIT = 8;

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Custom overlays share focus management; native dialogs manage their own.
const overlayStack = [];
const overlayFocus = new Map();
const overlayIds = ["personModal", "photoModal", "shortcutModal"];
const focusable = (root) => [...root.querySelectorAll(
  'button, input, select, textarea, a[href], [tabindex="0"]'
)].filter(el => !el.disabled && el.getClientRects().length && !el.closest("[inert]"));

function syncOverlayFocus() {
  const top = overlayStack.at(-1);
  document.querySelectorAll(".topbar, .shell, #selectionBar").forEach(el => { el.inert = Boolean(top); });
  overlayIds.forEach(id => {
    $(id).inert = Boolean(top && top !== id);
    $(id).style.zIndex = String(100 + Math.max(0, overlayStack.indexOf(id)) * 10);
  });
}

function showOverlay(id, firstFocus) {
  if (!$(id).classList.contains("hidden")) return;
  overlayFocus.set(id, document.activeElement);
  overlayStack.push(id);
  $(id).classList.remove("hidden");
  syncOverlayFocus();
  (firstFocus ? $(firstFocus) : focusable($(id))[0])?.focus();
}

function hideOverlay(id) {
  $(id).classList.add("hidden");
  const index = overlayStack.indexOf(id);
  if (index < 0) return;
  const wasTop = index === overlayStack.length - 1;
  overlayStack.splice(index, 1);
  syncOverlayFocus();
  const previous = overlayFocus.get(id);
  overlayFocus.delete(id);
  if (!wasTop) return;
  if (previous?.isConnected && previous.getClientRects().length && !previous.closest("[inert]")) previous.focus();
  else focusable(overlayStack.length ? $(overlayStack.at(-1)) : $("librarySection"))[0]?.focus();
}

function initBrowseControls() {
  $("filtersButton").addEventListener("click", () => $("filtersDialog").showModal());
  $("filtersClose").addEventListener("click", () => $("filtersDialog").close());
  $("saveSearchButton").addEventListener("click", () => {
    $("deleteSavedSearch").disabled = !$("savedSearchSelect").value;
    $("savedSearchDialog").showModal();
    $("savedSearchName").focus();
  });
  $("savedSearchClose").addEventListener("click", () => $("savedSearchDialog").close());
  const storedSize = Number(localStorage.getItem("photolib.gridSize"));
  if (storedSize >= 140 && storedSize <= 300) $("gridSize").value = String(storedSize);
  const resize = () => {
    document.documentElement.style.setProperty("--row-h", `${$("gridSize").value}px`);
    localStorage.setItem("photolib.gridSize", $("gridSize").value);
  };
  $("gridSize").addEventListener("input", resize);
  resize();
  document.addEventListener("keydown", event => {
    if (event.key !== "Tab" || !overlayStack.length || document.querySelector("dialog[open]")) return;
    const elements = focusable($(overlayStack.at(-1)));
    if (!elements.length) { event.preventDefault(); return; }
    const at = elements.indexOf(document.activeElement);
    if (event.shiftKey && at <= 0) { event.preventDefault(); elements.at(-1).focus(); }
    else if (!event.shiftKey && (at < 0 || at === elements.length - 1)) { event.preventDefault(); elements[0].focus(); }
  });
}

function renderFilterSummary() {
  const labels = [];
  if ($("dateFrom").value) labels.push(`From ${$("dateFrom").value}`);
  if ($("dateTo").value) labels.push(`Through ${$("dateTo").value}`);
  if ($("cameraFilter").value) labels.push($("cameraFilter").value);
  if ($("mediaFilter").value) labels.push($("mediaFilter").value === "video" ? "Videos only" : "Photos only");
  if ($("locationToggle").checked) labels.push("Has location");
  if ($("favoritesOnly").checked) labels.push("Favorites only");
  if (Number($("minRating").value)) labels.push(`${$("minRating").value}+ stars`);
  if (state.savedFilterExtras.folder) labels.push(`Folder: ${state.savedFilterExtras.folder}`);
  if (state.savedFilterExtras.has_faces != null) labels.push(state.savedFilterExtras.has_faces ? "Has faces" : "No faces");
  if (state.untaggedOnly) labels.push("Unidentified faces");
  if (state.near) labels.push(`Within ${state.near.km} km of selected location`);
  $("filtersButton").textContent = labels.length ? `Filters (${labels.length})` : "Filters";
  $("filterSummary").textContent = labels.join(" · ");
  $("filterSummary").classList.toggle("hidden", !labels.length);
  markTimeline();
  renderSideFilters();
}

// ---------------------------------------------------------------------------
// Sidebar: quick filters, album shortcuts, library counts
// ---------------------------------------------------------------------------

function renderSideFilters() {
  const photos = state.view === "photos";
  $("navFavorites").setAttribute("aria-pressed", String(photos && $("favoritesOnly").checked));
  $("navVideos").setAttribute("aria-pressed", String(photos && $("mediaFilter").value === "video"));
  $("navUntagged").setAttribute("aria-pressed", String(photos && state.untaggedOnly));
}

function toggleQuickFilter(kind) {
  const wasPhotos = state.view === "photos";
  setView("photos");
  if (kind === "favorites") {
    $("favoritesOnly").checked = !(wasPhotos && $("favoritesOnly").checked);
  } else if (kind === "videos") {
    $("mediaFilter").value = wasPhotos && $("mediaFilter").value === "video" ? "" : "video";
  } else if (kind === "untagged") {
    state.untaggedOnly = !(wasPhotos && state.untaggedOnly);
    renderSelectedPeople();
  }
  state.savedFilterExtras = {};
  search(1);
}

function renderSideAlbums() {
  const albums = state.albums.slice(0, 12);
  $("navAlbumsCount").textContent = state.albums.length ? String(state.albums.length) : "";
  $("sideAlbums").classList.toggle("hidden", !albums.length);
  const openId = state.view === "albums" && !$("albumDetail").classList.contains("hidden")
    ? state.currentAlbum?.album_id : null;
  $("sideAlbumList").innerHTML = albums.map((album) => `
    <button class="side-link ${album.album_id === openId ? "active" : ""}" type="button" data-album-id="${album.album_id}" title="${escapeHtml(album.name)}">
      ${album.cover_image_id >= 0
        ? `<img class="side-album-thumb" loading="lazy" src="${API}/images/${album.cover_image_id}/thumbnail?size=small&format=webp" alt="">`
        : '<span class="side-album-thumb" aria-hidden="true"></span>'}
      <span class="side-album-name">${escapeHtml(album.name)}</span>
      <span class="side-album-count mono">${album.photo_count}</span>
    </button>`).join("");
}

// ---------------------------------------------------------------------------
// Fetch + loading strip
// ---------------------------------------------------------------------------

async function request(path, options = {}) {
  const response = await fetch(`${API}${path}`, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const type = response.headers.get("content-type") || "";
  const body = type.includes("json") ? await response.json() : await response.text();
  if (!response.ok) {
    const message = typeof body === "object" ? body.detail || JSON.stringify(body) : body;
    throw new Error(message || `Request failed (${response.status})`);
  }
  return body;
}

function startLoad() {
  state.loadCount += 1;
  $("loadStrip").classList.add("on");
}

function endLoad() {
  state.loadCount = Math.max(0, state.loadCount - 1);
  if (!state.loadCount) $("loadStrip").classList.remove("on");
}

// Unexposed frames in the shapes real photos come in, so the wall doesn't
// jump when the first page lands.
const SKELETON_RATIOS = [1.5, 0.75, 1.33, 1, 1.78, 0.8, 1.5, 1.33, 0.75, 1.5, 1, 1.78];
function skeletonGrid(count = 18) {
  let tiles = "";
  for (let i = 0; i < count; i++) {
    tiles += `<div class="photo skeleton" style="--ar:${SKELETON_RATIOS[i % SKELETON_RATIOS.length]}"><span class="frame-no mono">${String(i + 1).padStart(3, "0")}</span></div>`;
  }
  return `<div class="wall-section">${tiles}</div>`;
}

function skeletonPeople(count = 10) {
  let tiles = "";
  for (let i = 0; i < count; i++) {
    tiles += '<div class="person-tile skeleton-tile"><span class="face-img lg shimmer"></span><span class="skeleton-line"></span></div>';
  }
  return tiles;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function setStatus(label, kind = "") {
  $("appStatus").textContent = label;
  $("statusDot").className = `dot ${kind}`;
}

function showError(message) {
  $("errorText").textContent = message;
  $("errorPanel").classList.remove("hidden");
}

function clearError() {
  $("errorPanel").classList.add("hidden");
}

function formatBytes(bytes) {
  if (!bytes) return "0 MB";
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(bytes > 100 * 1024 * 1024 ? 0 : 1)} MB`;
}

function formatDate(value) {
  if (!value) return "no date";
  const date = new Date(value);
  return Number.isNaN(date.valueOf())
    ? "no date"
    : date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function formatDuration(ms) {
  const total = Math.max(0, Math.round((ms || 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

function videoBadge(photo) {
  return photo.media_type === "video"
    ? `<span class="video-badge mono">▶ ${formatDuration(photo.duration_ms)}</span>`
    : "";
}

function personLabel(person) {
  return person?.name || `Person ${person?.person_id ?? "?"}`;
}

function personById(personId) {
  return state.people.find((p) => p.person_id === Number(personId)) || null;
}

function faceCropUrl(faceId) {
  return `${API}/faces/${faceId}/crop`;
}

// ---------------------------------------------------------------------------
// Setup, models, jobs
// ---------------------------------------------------------------------------

async function refreshHealth() {
  const health = await request("/health");
  state.ready = Boolean(health.ready);
  document.body.classList.toggle("setup", !state.ready);
  $("librarySection").classList.toggle("hidden", !state.ready);
  $("setupHero").classList.toggle("hidden", state.ready);
  $("managePanel").classList.toggle("hidden", state.ready);
  setStatus(state.ready ? "Library ready" : "Setup needed", state.ready ? "ok" : "");
  return health;
}

async function refreshModels() {
  const result = await request("/admin/models");
  state.modelsReady = Boolean(result.ready);
  renderModelStatus(result);
  const missing = (result.models || []).filter((model) => !model.installed);
  const faceModel = missing.find((model) => model.kind === "face");
  const panel = $("modelPanel");
  if (!faceModel) {
    panel.classList.add("hidden");
    $("indexButton").disabled = Boolean(state.activeJob);
    return;
  }

  panel.classList.remove("hidden");
  $("modelTitle").textContent = "Face recognition needs one optional download";
  $("modelCopy").textContent =
    `${faceModel.name} is ${formatBytes(faceModel.approx_bytes)} and is published under: ${faceModel.licence}. ` +
    "It is downloaded only when you approve it. Your photos are never uploaded.";
  $("modelButton").disabled = Boolean(state.activeJob) || Boolean(result.offline);
  $("modelButton").textContent = result.offline ? "Offline mode enabled" : "Download model";
  $("indexButton").disabled = true;
}

function renderModelStatus(result) {
  const lines = (result.models || []).map((m) =>
    `<div class="model-line"><span>${escapeHtml(m.name)}</span>` +
    `<span>${m.installed ? "installed" : "not installed"}` +
    `${m.approx_bytes ? ` · ${formatBytes(m.approx_bytes)}` : ""}</span></div>`);
  $("modelStatusList").innerHTML = lines.join("") ||
    '<div class="model-line"><span>No models configured</span></div>';
  $("modelStatusCopy").textContent = result.offline
    ? "Offline mode is on — nothing can be downloaded."
    : "Everything runs on this machine. Nothing is uploaded, ever.";
}

async function chooseFolder(intoField = true) {
  clearError();
  try {
    const result = await request("/admin/select-folder", { method: "POST" });
    if (result.path) {
      if (intoField) {
        $("folderPath").value = result.path;
        localStorage.setItem("photolib.lastFolder", result.path);
      }
      return result.path;
    }
    if (!result.cancelled && result.detail) showError(result.detail);
  } catch (error) {
    showError(`Could not open the folder picker: ${error.message}.`);
  }
  return null;
}

async function startIndex(folder, { monitor = true } = {}) {
  clearError();
  if (!folder) return null;
  try {
    const job = await request("/admin/index", {
      method: "POST",
      body: JSON.stringify({
        folder,
        rebuild: false,
        prune_missing: $("pruneMissing")?.checked || false,
      }),
    });
    if (monitor) return monitorJob(job);
    return job;
  } catch (error) {
    showError(`Could not start indexing: ${error.message}`);
    return null;
  }
}

async function startIndexFromSetup() {
  const folder = $("folderPath").value.trim();
  if (!folder) {
    showError("Choose a folder containing photos first.");
    $("folderPath").focus();
    return;
  }
  localStorage.setItem("photolib.lastFolder", folder);
  await startIndex(folder);
}

async function fetchModels() {
  clearError();
  try {
    const job = await request("/admin/models/fetch", { method: "POST" });
    monitorJob(job);
  } catch (error) {
    showError(`Could not download the model: ${error.message}`);
  }
}

function renderJob(job) {
  const panel = $("jobPanel");
  panel.classList.remove("hidden");
  $("jobTitle").textContent = job.kind === "fetch_models" ? "Preparing face recognition" : "Indexing your photos";
  $("jobPhase").textContent = job.phase || job.status;
  $("jobPercent").textContent = job.total ? `${job.percent}%` : "Working…";
  $("progressBar").style.width = job.total ? `${Math.max(1, job.percent)}%` : "12%";
  const counts = job.total ? `${job.current.toLocaleString()} of ${job.total.toLocaleString()}` : "";
  $("jobDetail").textContent = [counts, job.detail?.file || job.detail?.model || ""].filter(Boolean).join(" · ");
  $("cancelJob").classList.toggle("hidden", !["pending", "running"].includes(job.status));
}

async function monitorJob(initial) {
  state.activeJob = initial;
  $("indexButton").disabled = true;
  $("modelButton").disabled = true;
  setStatus("Working", "busy");
  renderJob(initial);

  let job = initial;
  while (["pending", "running"].includes(job.status)) {
    await sleep(650);
    try {
      job = await request(`/admin/jobs/${job.id}`);
      state.activeJob = job;
      renderJob(job);
    } catch (error) {
      showError(`Lost contact with the background job: ${error.message}`);
      break;
    }
  }

  state.activeJob = null;
  if (job.status === "failed") {
    showError(job.error || "The background job failed. See the local photolib log for details.");
  } else if (job.status === "done") {
    $("jobTitle").textContent = job.kind === "fetch_models" ? "Model ready" : "Library updated";
    $("jobPhase").textContent = "done";
    $("jobPercent").textContent = "100%";
    $("progressBar").style.width = "100%";
    $("jobDetail").textContent = summarizeResult(job.result);
    await refreshModels();
    await refreshHealth();
    if (state.ready) await loadLibrary();
  }
  $("indexButton").disabled = !state.modelsReady;
  setStatus(state.ready ? "Library ready" : "Setup needed", state.ready ? "ok" : "");
  return job;
}

function summarizeResult(result) {
  if (!result) return "Finished successfully.";
  const parts = [];
  for (const key of ["added", "updated", "skipped", "removed"]) {
    if (Number.isFinite(result[key])) parts.push(`${result[key]} ${key}`);
  }
  return parts.length ? parts.join(" · ") : "Finished successfully.";
}

async function findActiveJob() {
  const jobs = await request("/admin/jobs");
  const active = jobs.find((job) => ["pending", "running"].includes(job.status));
  if (active) monitorJob(active);
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

function setView(view) {
  state.view = view;
  for (const [id, name] of [["photosView", "photos"], ["peopleView", "people"],
                            ["albumsView", "albums"], ["manageView", "manage"]]) {
    $(id).classList.toggle("hidden", view !== name);
  }
  for (const [id, name] of [["tabPhotos", "photos"], ["tabPeople", "people"],
                            ["tabAlbums", "albums"], ["tabManage", "manage"]]) {
    $(id).classList.toggle("active", view === name);
    $(id).setAttribute("aria-selected", String(view === name));
  }
  renderSideFilters();
  renderSideAlbums();
  if (view !== "photos") window.scrollTo({ top: 0 });
  if (view === "people") loadPeopleView();
  if (view === "albums") loadAlbumsView();
  if (view === "manage") loadManageView();
}

// ---------------------------------------------------------------------------
// Search history
// ---------------------------------------------------------------------------

function recentSearches() {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function rememberSearch(query) {
  if (!query) return;
  const next = [query, ...recentSearches().filter((q) => q !== query)].slice(0, RECENT_LIMIT);
  localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  renderRecentSearches();
}

function renderRecentSearches() {
  const box = $("recentSearches");
  const recents = recentSearches();
  if (!recents.length) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }
  box.classList.remove("hidden");
  box.innerHTML = '<span class="chips-label mono">RECENT</span>' + recents.map((q) =>
    `<button class="chip" type="button" data-query="${escapeHtml(q)}">${escapeHtml(q)}</button>`
  ).join("") +
    '<button class="chip ghost" type="button" data-clear="1">clear</button>';
  box.querySelectorAll(".chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      if (chip.dataset.clear) {
        localStorage.removeItem(RECENT_KEY);
        renderRecentSearches();
        return;
      }
      $("searchInput").value = chip.dataset.query;
      search(1);
    });
  });
}

// ---------------------------------------------------------------------------
// People picker (multi-person search)
// ---------------------------------------------------------------------------

function togglePeoplePanel(show) {
  const panel = $("peoplePanel");
  const willShow = show ?? panel.classList.contains("hidden");
  panel.classList.toggle("hidden", !willShow);
  $("peopleButton").setAttribute("aria-expanded", String(willShow));
  if (willShow) {
    $("peopleSearch").value = "";
    renderPeopleOptions("");
    $("peopleSearch").focus();
  }
}

function renderPeopleOptions(filterText) {
  const needle = filterText.trim().toLowerCase();
  const options = state.people.filter((p) =>
    !needle || personLabel(p).toLowerCase().includes(needle));
  $("peopleOptions").innerHTML = options.length
    ? options.map((p) => {
        const selected = state.selectedPeople.includes(p.person_id);
        return `<button class="picker-row ${selected ? "selected" : ""}" type="button" data-person-id="${p.person_id}">
          ${coverHtml(p)}
          <span class="picker-name">${escapeHtml(personLabel(p))}</span>
          <span class="picker-count mono">${p.photo_count}</span>
          <span class="picker-check">${selected ? "✓" : ""}</span>
        </button>`;
      }).join("")
    : '<div class="empty slim-empty">No people match.</div>';
  $("peopleOptions").querySelectorAll(".picker-row").forEach((row) => {
    row.addEventListener("click", () => {
      const id = Number(row.dataset.personId);
      const at = state.selectedPeople.indexOf(id);
      if (at >= 0) state.selectedPeople.splice(at, 1);
      else state.selectedPeople.push(id);
      state.savedFilterExtras = {};
      renderPeopleOptions($("peopleSearch").value);
      renderSelectedPeople();
      search(1, { keepPanel: true });
    });
  });
}

function setImageQuery(next) {
  if (state.imageQuery?.blob) URL.revokeObjectURL(state.imageQuery.url);
  state.imageQuery = next;
}

function clearImageQuery() {
  if (!state.imageQuery) return;
  setImageQuery(null);
  renderSelectedPeople();
}

function renderSelectedPeople() {
  const box = $("selectedPeople");
  const count = state.selectedPeople.length;
  $("peopleButton").textContent = count ? `People (${count})` : "People";
  $("peopleButton").classList.toggle("active-filter", count > 0);
  const parts = [];
  if (state.imageQuery) {
    parts.push(`<button class="chip person-chip image-chip" type="button" data-image-query="1" title="Stop searching by this image">
      <img src="${state.imageQuery.url}" alt=""><span>${escapeHtml(state.imageQuery.label)}</span> ×</button>`);
  }
  if (count > 1) {
    parts.push(`<span class="chips-label mono">${state.peopleMode === "all" ? "ALL OF" : "ANY OF"}</span>`);
  }
  parts.push(...state.selectedPeople.map((id) => {
    const p = personById(id);
    return `<button class="chip person-chip" type="button" data-person-id="${id}" title="Remove from search">
      ${escapeHtml(p ? personLabel(p) : `Person ${id}`)} ×</button>`;
  }));
  if (state.untaggedOnly) {
    parts.push('<button class="chip person-chip" type="button" data-untagged="1" title="Remove filter">no one tagged ×</button>');
  }
  if (state.near) {
    parts.push(`<button class="chip person-chip" type="button" data-near="1" title="Remove filter">near ${state.near.lat.toFixed(4)}, ${state.near.lon.toFixed(4)} ×</button>`);
  }
  if (!parts.length) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }
  box.classList.remove("hidden");
  box.innerHTML = parts.join("");
  box.querySelectorAll(".person-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      if (chip.dataset.imageQuery) {
        setImageQuery(null);
        state.similarTo = null;
        $("similarBanner").classList.add("hidden");
      } else if (chip.dataset.untagged) state.untaggedOnly = false;
      else if (chip.dataset.near) state.near = null;
      else {
        state.selectedPeople = state.selectedPeople.filter(
          (id) => id !== Number(chip.dataset.personId));
      }
      renderSelectedPeople();
      search(1);
    });
  });
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

function currentFilters() {
  const from = $("dateFrom").value;
  const to = $("dateTo").value;
  return {
    start_date: from ? `${from}T00:00:00` : null,
    favorites_only: $("favoritesOnly").checked,
    min_rating: Number($("minRating").value),
    search_mode: $("searchMode").value,
    end_date: to ? `${to}T23:59:59` : null,
    people_ids: state.selectedPeople,
    people_mode: state.selectedPeople.length > 1 ? state.peopleMode : "any",
    camera: $("cameraFilter").value || null,
    media: $("mediaFilter").value || null,
    has_location: $("locationToggle").checked ? true : null,
    untagged_only: state.untaggedOnly,
    near_lat: state.near ? state.near.lat : null,
    near_lon: state.near ? state.near.lon : null,
    near_km: state.near ? state.near.km : 1.0,
  };
}

// A manual filter change invalidates any hidden filters (folder/has_faces)
// carried over from a saved search; otherwise results stay mysteriously scoped.
function filterChanged() {
  state.savedFilterExtras = {};
  search(1);
}

// Text-only matching reads differently from describing a scene, so the prompt
// follows the selected mode.
function syncSearchModeUi() {
  const textOnly = $("searchMode").value === "text";
  $("searchInput").placeholder = textOnly
    ? "Words to find inside a photo — a name, a code, a title"
    : "Describe a photo — or leave empty and browse with filters";
}

function clearFilters() {
  $("favoritesOnly").checked = false;
  $("minRating").value = "0";
  state.savedFilterExtras = {};
  $("searchInput").value = "";
  $("searchMode").value = "both";
  syncSearchModeUi();
  $("dateFrom").value = "";
  $("dateTo").value = "";
  $("cameraFilter").value = "";
  $("mediaFilter").value = "";
  $("locationToggle").checked = false;
  $("sortSelect").value = "relevance";
  state.selectedPeople = [];
  state.untaggedOnly = false;
  state.near = null;
  renderSelectedPeople();
  state.similarTo = null;
  $("similarBanner").classList.add("hidden");
  search(1);
}

function searchBody(page) {
  const query = $("searchInput").value.trim();
  const sort = $("sortSelect").value;
  return {
    query: query || null,
    ...currentFilters(),
    ...state.savedFilterExtras,
    sort,
    seed: sort === "random" ? state.randomSeed : null,
    page,
    per_page: state.perPage,
  };
}

// Month headers only make sense when the wall is in date order.
function wallGrouped() {
  return ["date_desc", "date_asc"].includes($("sortSelect").value)
    || (!$("searchInput").value.trim() && $("sortSelect").value === "relevance");
}

async function search(page = 1, { keepPanel = false } = {}) {
  clearError();
  renderFilterSummary();
  if (!keepPanel) togglePeoplePanel(false);
  // A newer search supersedes this one; if it finishes first, this response
  // must not overwrite the grid with stale results.
  const seq = ++state.searchSeq;
  state.page = 1;
  state.hasMore = false;
  state.similarTo = null;
  clearImageQuery();
  $("similarBanner").classList.add("hidden");
  $("photoGrid").innerHTML = skeletonGrid();
  $("gridEnd").classList.add("hidden");
  const query = $("searchInput").value.trim();
  if ($("sortSelect").value === "random") {
    // One seed per shuffle session so later pages stay consistent; a fresh
    // search draws a new order.
    state.randomSeed = Math.floor(Math.random() * 2 ** 31);
  } else {
    state.randomSeed = null;
  }
  startLoad();
  try {
    const result = await request("/search", { method: "POST", body: JSON.stringify(searchBody(1)) });
    if (seq !== state.searchSeq) return;
    state.total = result.total;
    state.tookMs = result.took_ms;
    rememberSearch(query);
    renderPhotos(result, { grouped: wallGrouped() });
    if (state.view === "photos" && window.scrollY > 0) window.scrollTo({ top: 0 });
  } catch (error) {
    if (seq !== state.searchSeq) return;
    $("photoGrid").innerHTML = "";
    showError(`Search failed: ${error.message}`);
  } finally {
    endLoad();
  }
}

// Infinite scroll: the next page is appended when the end of the wall comes
// within a screen or so of the viewport.
async function loadMore() {
  if (state.loadingMore || !state.hasMore) return null;
  const seq = state.searchSeq;
  state.loadingMore = true;
  updateGridEnd();
  try {
    // Page from what is actually loaded, not a page counter: trashing photos
    // from the wall shifts the server's ordering left, and a counter would
    // skip exactly that many photos.
    const loaded = state.results.length;
    const page = Math.floor(loaded / state.perPage) + 1;
    const result = await request("/search", {
      method: "POST", body: JSON.stringify(searchBody(page)),
    });
    if (seq !== state.searchSeq) return null;
    state.page = page;
    state.total = result.total;
    const have = new Set(state.results.map((r) => r.image_id));
    const fresh = result.results
      .slice(loaded - (page - 1) * state.perPage)
      .filter((r) => !have.has(r.image_id));
    renderPhotos({ ...result, results: fresh }, { append: true, grouped: wallGrouped() });
    return result;
  } catch (error) {
    if (seq === state.searchSeq) showError(`Could not load more photos: ${error.message}`);
    state.hasMore = false;
    return null;
  } finally {
    state.loadingMore = false;
    updateGridEnd();
    // The observer only fires on changes; if the end is still on screen
    // (a tall monitor, small thumbnails) keep filling.
    if (seq === state.searchSeq && state.hasMore && gridEndNearViewport()) setTimeout(loadMore, 0);
  }
}

function gridEndNearViewport() {
  const end = $("gridEnd");
  // A hidden view reports a zero rect, which would read as "on screen" and
  // page through the whole library in the background.
  if (state.view !== "photos" || !end.getClientRects().length) return false;
  return end.getBoundingClientRect().top < window.innerHeight + 1200;
}

function updateGridEnd() {
  const end = $("gridEnd");
  const count = state.results.length;
  end.classList.toggle("loading", state.hasMore);
  if (!count) {
    end.classList.add("hidden");
    return;
  }
  end.classList.remove("hidden");
  end.textContent = state.hasMore
    ? `LOADING ${count.toLocaleString()} OF ${state.total.toLocaleString()}…`
    : state.similarTo ? `${count.toLocaleString()} SIMILAR` : `${count.toLocaleString()} OF ${state.total.toLocaleString()} · END`;
}

function updateResultCount() {
  if (state.similarTo) return;
  const took = state.tookMs ? ` · ${Math.round(state.tookMs)} MS` : "";
  $("resultCount").textContent =
    `${state.total.toLocaleString()} ${state.total === 1 ? "PHOTO" : "PHOTOS"}${took}`;
}

async function showSimilar(imageId, filename) {
  clearError();
  setView("photos");
  const seq = ++state.searchSeq;
  state.hasMore = false;
  $("photoGrid").innerHTML = skeletonGrid();
  startLoad();
  try {
    const body = await request(`/images/${imageId}/similar?limit=96`);
    if (seq !== state.searchSeq) return;
    state.similarTo = { image_id: imageId, filename };
    setImageQuery({
      url: `${API}/images/${imageId}/thumbnail?size=grid&format=webp`,
      label: `like ${filename || "this photo"}`,
    });
    renderSelectedPeople();
    $("similarText").textContent = `Photos that look like ${filename || "the selected photo"}.`;
    $("similarBanner").classList.remove("hidden");
    state.total = body.results.length;
    renderPhotos({ results: body.results, total: body.results.length, page: 1, per_page: state.perPage });
    $("resultCount").textContent = `${body.results.length.toLocaleString()} SIMILAR`;
    window.scrollTo({ top: 0 });
  } catch (error) {
    $("photoGrid").innerHTML = "";
    showError(`Similar search failed: ${error.message}`);
  } finally {
    endLoad();
  }
}

function resetFilterControls() {
  $("searchInput").value = "";
  $("dateFrom").value = "";
  $("dateTo").value = "";
  $("cameraFilter").value = "";
  $("mediaFilter").value = "";
  $("locationToggle").checked = false;
  $("favoritesOnly").checked = false;
  $("minRating").value = "0";
  state.untaggedOnly = false;
  state.near = null;
  state.savedFilterExtras = {};
  state.selectedPeople = [];
}

function browsePerson(personId) {
  setView("photos");
  closePerson();
  closePhoto();
  // Show this person's whole library, not whatever filters were left over —
  // a stale date or favorites filter otherwise makes them look missing.
  resetFilterControls();
  state.selectedPeople = [Number(personId)];
  renderSelectedPeople();
  $("sortSelect").value = "date_desc";
  search(1);
  window.scrollTo({ top: 0, behavior: "smooth" });
}

// Aspect ratio for the justified wall, clamped so a panorama or a sliver of
// a screenshot can't take over a whole row.
function photoAspect(photo) {
  const w = Number(photo?.width), h = Number(photo?.height);
  if (!(w > 0 && h > 0)) return 1;
  return Math.min(2.6, Math.max(0.55, w / h));
}

function monthKey(photo) {
  return photo.taken_at ? String(photo.taken_at).slice(0, 7) : "undated";
}

function monthLabel(key) {
  if (key === "undated") return "No date";
  const [y, m] = key.split("-").map(Number);
  const date = new Date(y, m - 1, 1);
  return Number.isNaN(date.valueOf()) ? key
    : date.toLocaleDateString(undefined, { year: "numeric", month: "long" });
}

function photoTileHtml(photo, index) {
  return `
    <button class="photo ${state.selection.has(photo.image_id) ? "selected" : ""}" style="--ar:${photoAspect(photo).toFixed(3)}" data-image-id="${photo.image_id}" data-index="${index}" data-filename="${escapeHtml(photo.filename || "")}" aria-label="Open ${escapeHtml(photo.filename || "photo")}">
      <img loading="lazy" decoding="async" src="${API}/images/${photo.image_id}/thumbnail?size=grid&format=webp" alt="">
      <span class="select-check" title="Select (Ctrl-click works too, Shift-click for a range)">✓</span>
      <span class="frame-no mono">${String(index + 1).padStart(3, "0")}</span>
      ${videoBadge(photo)}
      ${(photo.favorite || photo.rating) ? `<span class="curation-badge">${photo.favorite ? "♥ " : ""}${"★".repeat(photo.rating || 0)}</span>` : ""}
      <span class="photo-meta mono">
        <span>${escapeHtml(formatDate(photo.taken_at))}</span>
        <span>${photo.face_count ? `${photo.face_count} ${photo.face_count === 1 ? "FACE" : "FACES"}` : ""}</span>
      </span>
      ${photo.text_match ? '<span class="score mono text-hit" title="The query matched text inside this image">TEXT</span>'
        : typeof photo.score === "number" ? `<span class="score mono" title="Match strength">${Math.round(photo.score * 100)}</span>` : ""}
    </button>`;
}

function newWallSection(grid, key) {
  if (key != null) {
    const head = document.createElement("div");
    head.className = "wall-month";
    head.dataset.month = key;
    head.innerHTML = `<h3>${escapeHtml(monthLabel(key))}</h3>`;
    grid.appendChild(head);
  }
  const section = document.createElement("div");
  section.className = "wall-section";
  if (key != null) section.dataset.month = key;
  grid.appendChild(section);
  return section;
}

function renderPhotos(result, { append = false, grouped = false } = {}) {
  const grid = $("photoGrid");
  if (!append) {
    state.selectionAnchor = -1;
    state.results = [];
    grid.innerHTML = "";
  }
  const start = state.results.length;
  state.results.push(...result.results);
  state.hasMore = !state.similarTo && state.results.length < result.total && result.results.length > 0;
  if (!state.results.length) {
    grid.innerHTML = '<div class="empty"><strong>No photos matched.</strong>Broaden the description, widen the dates, or remove a person filter.</div>';
  } else {
    let section = grid.lastElementChild?.classList.contains("wall-section") ? grid.lastElementChild : null;
    let html = "";
    const flush = () => { if (html && section) section.insertAdjacentHTML("beforeend", html); html = ""; };
    result.results.forEach((photo, i) => {
      const key = grouped ? monthKey(photo) : null;
      if (!section || (grouped && section.dataset.month !== key)) {
        flush();
        section = newWallSection(grid, key);
      }
      html += photoTileHtml(photo, start + i);
    });
    flush();
  }
  updateResultCount();
  updateGridEnd();
}

function bindWallClicks(grid, scope, idAt) {
  grid.addEventListener("click", (event) => {
    const tile = event.target.closest(".photo[data-image-id]");
    if (!tile || !grid.contains(tile) || event.target.closest(".album-remove")) return;
    if (handleSelectClick(event, tile, scope, idAt)) return;
    openPhoto(Number(tile.dataset.imageId), tile.dataset.filename || "");
  });
}

// Remove trashed photos from the loaded wall in place, so the scroll position
// and everything already loaded survive.
function dropFromWall(ids) {
  const gone = new Set(ids);
  if (!gone.size) return;
  const before = state.results.length;
  state.results = state.results.filter((r) => !gone.has(r.image_id));
  state.total = Math.max(0, state.total - (before - state.results.length));
  const grid = $("photoGrid");
  grid.querySelectorAll(".photo[data-image-id]").forEach((tile) => {
    if (gone.has(Number(tile.dataset.imageId))) tile.remove();
  });
  grid.querySelectorAll(".photo[data-image-id]").forEach((tile, i) => {
    tile.dataset.index = String(i);
    const frame = tile.querySelector(".frame-no");
    if (frame) frame.textContent = String(i + 1).padStart(3, "0");
  });
  grid.querySelectorAll(".wall-section").forEach((section) => {
    if (section.querySelector(".photo")) return;
    const head = section.previousElementSibling;
    if (head?.classList.contains("wall-month")) head.remove();
    section.remove();
  });
  state.selectionAnchor = -1;
  if (!state.results.length && !state.hasMore) {
    grid.innerHTML = '<div class="empty"><strong>Nothing left here.</strong>Everything in this view was moved to the Recycle Bin.</div>';
  }
  updateResultCount();
  updateGridEnd();
  if (state.hasMore && gridEndNearViewport()) loadMore();
}

// ---------------------------------------------------------------------------
// Multi-select + batch actions
// ---------------------------------------------------------------------------
// The selection is a set of image_ids, so it survives page changes; the
// anchor index only powers Shift-ranges within the currently visible grid.

function handleSelectClick(event, tile, scope, idAt) {
  const imageId = Number(tile.dataset.imageId);
  const index = Number(tile.dataset.index);
  if (event.shiftKey && state.selection.size &&
      state.selectionScope === scope && state.selectionAnchor >= 0) {
    for (let i = Math.min(state.selectionAnchor, index);
         i <= Math.max(state.selectionAnchor, index); i++) {
      const id = idAt(i);
      if (id != null) state.selection.add(id);
    }
    state.selectionAnchor = index;
    reflectSelection();
    return true;
  }
  // Once something is selected in this grid, a plain click keeps selecting
  // instead of opening the viewer — the usual "selection mode".
  const selecting = state.selection.size > 0 && state.selectionScope === scope;
  if (selecting || event.ctrlKey || event.metaKey || event.shiftKey || event.target.closest(".select-check")) {
    if (state.selectionScope !== scope && state.selection.size) {
      state.selection.clear();  // picks from two different grids never mix
    }
    state.selectionScope = scope;
    if (state.selection.has(imageId)) state.selection.delete(imageId);
    else state.selection.add(imageId);
    state.selectionAnchor = index;
    reflectSelection();
    return true;
  }
  return false;
}

function reflectSelection() {
  state.trashArmed = false;
  document.querySelectorAll(".photo[data-image-id]").forEach((tile) => {
    tile.classList.toggle("selected",
      state.selection.has(Number(tile.dataset.imageId)));
  });
  const n = state.selection.size;
  document.body.classList.toggle("selecting", n > 0);
  $("selectionBar").classList.toggle("hidden", n === 0);
  $("selectionCount").textContent =
    `${n} SELECTED${state.selectionScope === "album" ? " · IN ALBUM" : ""}`;
  $("selTrash").textContent = n === 1 ? "Trash" : `Trash ${n}`;
  $("selRemoveAlbum").classList.toggle("hidden",
    !(state.selectionScope === "album" && state.currentAlbum));
  if (n === 0) $("selAlbumPanel").classList.add("hidden");
}

function clearSelection() {
  state.selection.clear();
  state.selectionAnchor = -1;
  reflectSelection();
}

function toggleSelectionAlbumPanel(show) {
  const panel = $("selAlbumPanel");
  const wanted = show ?? panel.classList.contains("hidden");
  panel.classList.toggle("hidden", !wanted);
  $("selAlbumBtn").setAttribute("aria-expanded", String(wanted));
  if (!wanted) return;
  const list = $("selAlbumList");
  list.innerHTML = state.albums.length
    ? state.albums.map((album) => `
        <button class="picker-row" type="button" data-album-id="${album.album_id}">
          <span class="picker-name">${escapeHtml(album.name)}</span>
          <span class="picker-count mono">${album.photo_count}</span>
        </button>`).join("")
    : '<div class="empty slim-empty">No albums yet — name one below.</div>';
  list.querySelectorAll(".picker-row").forEach((row) => {
    row.addEventListener("click", () =>
      batchAddToAlbum(Number(row.dataset.albumId)));
  });
}

async function batchAddToAlbum(albumId) {
  const ids = [...state.selection];
  if (!ids.length) return;
  try {
    const body = await request(`/albums/${albumId}/items`, {
      method: "POST",
      body: JSON.stringify({ image_ids: ids }),
    });
    await loadAlbums();
    toggleSelectionAlbumPanel(false);
    $("selAlbumBtn").textContent = `Added ${body.added} ✓`;
    setTimeout(() => { $("selAlbumBtn").textContent = "Add to album"; }, 1600);
    clearSelection();
    if (state.currentAlbum?.album_id === albumId
        && !$("albumDetail").classList.contains("hidden")) {
      openAlbum(albumId);
    }
  } catch (error) {
    showError(`Could not add the photos: ${error.message}`);
  }
}

async function batchRemoveFromAlbum() {
  const album = state.currentAlbum;
  const ids = [...state.selection];
  if (!album || !ids.length) return;
  try {
    await request(`/albums/${album.album_id}/items/remove`, {
      method: "POST",
      body: JSON.stringify({ image_ids: ids }),
    });
    clearSelection();
    openAlbum(album.album_id);
  } catch (error) {
    showError(`Could not remove the photos: ${error.message}`);
  }
}

// The API caps a single trash/export call at 500 ids; a selection can span
// several pages, so split it rather than letting the whole request 422.
function chunkIds(ids, size = 500) {
  const out = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

async function batchTrash() {
  const ids = [...state.selection];
  if (!ids.length) return;
  const button = $("selTrash");
  if (!state.trashArmed) {
    state.trashArmed = true;
    button.textContent = `Really trash ${ids.length}? → Recycle Bin`;
    return;
  }
  button.disabled = true;
  startLoad();
  try {
    const failedIds = new Set();
    for (const chunk of chunkIds(ids)) {
      const body = await request("/images/trash", {
        method: "POST",
        body: JSON.stringify({ image_ids: chunk }),
      });
      (body.failed || []).forEach((f) => failedIds.add(f.image_id));
    }
    if (failedIds.size) {
      showError(`${failedIds.size} photo(s) could not be trashed — they stay in the library.`);
    }
    const fromAlbum = state.selectionScope === "album" && state.currentAlbum;
    clearSelection();
    dropFromWall(ids.filter((id) => !failedIds.has(id)));
    await Promise.all([loadStats(), loadPeople(), loadTimeline()]);
    if (fromAlbum) openAlbum(state.currentAlbum.album_id);
  } catch (error) {
    showError(`Trash failed: ${error.message}`);
  } finally {
    button.disabled = false;
    endLoad();
  }
}

async function batchExport() {
  const ids = [...state.selection];
  if (!ids.length) return;
  const button = $("selExport");
  const folder = await chooseFolder(false);
  if (!folder) return;
  button.disabled = true;
  startLoad();
  try {
    let copied = 0, missing = 0, failed = 0;
    for (const chunk of chunkIds(ids)) {
      const body = await request("/images/export", {
        method: "POST",
        body: JSON.stringify({ image_ids: chunk, folder }),
      });
      copied += body.copied || 0;
      missing += body.missing || 0;
      failed += body.failed?.length || 0;
    }
    button.textContent = `Copied ${copied} ✓`;
    if (missing || failed) {
      showError(`${copied} copied — but ${missing} original(s) are missing` +
        `${failed ? ` and ${failed} failed` : ""}.`);
    }
    setTimeout(() => { button.textContent = "Export copies…"; }, 2200);
  } catch (error) {
    showError(`Export failed: ${error.message}`);
  } finally {
    button.disabled = false;
    endLoad();
  }
}

function selectAllVisible() {
  const albumOpen = state.view === "albums"
    && !$("albumDetail").classList.contains("hidden");
  const scope = albumOpen ? "album" : "photos";
  const ids = albumOpen
    ? (state.currentAlbum?.images || []).map((r) => r.image_id)
    : state.results.map((r) => r.image_id);
  if (!ids.length) return;
  if (state.selectionScope !== scope) state.selection.clear();
  state.selectionScope = scope;
  ids.forEach((id) => state.selection.add(id));
  state.selectionAnchor = 0;
  reflectSelection();
}

// ---------------------------------------------------------------------------
// Keyboard cheat sheet (?)
// ---------------------------------------------------------------------------

function toggleShortcuts(show) {
  const modal = $("shortcutModal");
  const wanted = show ?? modal.classList.contains("hidden");
  if (wanted) showOverlay("shortcutModal", "shortcutClose");
  else hideOverlay("shortcutModal");
}

// ---------------------------------------------------------------------------
// Timeline
// ---------------------------------------------------------------------------

async function loadTimeline() {
  try {
    const body = await request("/timeline");
    state.months = body.months || [];
    renderTimeline();
  } catch {
    state.months = [];
  }
}

function renderTimeline() {
  const box = $("timeline");
  const months = state.months;
  if (months.length < 2) {
    box.classList.add("hidden");
    return;
  }
  const max = Math.max(...months.map((m) => m.count));
  box.classList.remove("hidden");
  box.innerHTML = months.map((m, i) => {
    const height = Math.max(8, Math.round((m.count / max) * 100));
    const [year, month] = m.month.split("-");
    const label = month === "01" || i === 0
      ? `<span class="tl-year mono">${year}</span>` : "";
    return `<button class="tl-bar" type="button" data-month="${m.month}" title="${escapeHtml(monthLabel(m.month))} · ${m.count.toLocaleString()} photos — click to show, again to clear">
      <span style="height:${height}%"></span>${label}</button>`;
  }).join("");
  box.querySelectorAll(".tl-bar").forEach((bar) => {
    bar.addEventListener("click", () => {
      if (bar.classList.contains("active")) {
        $("dateFrom").value = "";
        $("dateTo").value = "";
      } else {
        const [year, month] = bar.dataset.month.split("-").map(Number);
        const last = new Date(year, month, 0).getDate();
        $("dateFrom").value = `${bar.dataset.month}-01`;
        $("dateTo").value = `${bar.dataset.month}-${String(last).padStart(2, "0")}`;
      }
      search(1);
    });
  });
  markTimeline();
}

// Highlight the months covered by the current date filter.
function markTimeline() {
  const from = $("dateFrom").value.slice(0, 7);
  const to = $("dateTo").value.slice(0, 7);
  $("timeline").querySelectorAll(".tl-bar").forEach((bar) => {
    const m = bar.dataset.month;
    bar.classList.toggle("active", Boolean((from || to) && (!from || m >= from) && (!to || m <= to)));
  });
}

// ---------------------------------------------------------------------------
// Photo modal
// ---------------------------------------------------------------------------

// The stage shows either the <img> (with zoom/pan) or the <video>.
function modalVideoActive() {
  return !$("modalVideo").classList.contains("hidden");
}

function stopModalVideo() {
  const video = $("modalVideo");
  if (video.getAttribute("src")) {
    video.pause();
    delete video.dataset.imageId;   // cleared first: the load() below fires
    video.removeAttribute("src");   // an error event we must ignore
    video.removeAttribute("poster");
    video.load();
  }
  video.classList.add("hidden");
  $("videoFallback").classList.add("hidden");
}

function showModalMedia(imageId, isVideo, filename = "") {
  const img = $("modalImage");
  const video = $("modalVideo");
  $("modalCopyBtn").classList.toggle("hidden", Boolean(isVideo));
  if (isVideo) {
    if (img.getAttribute("src")) img.removeAttribute("src");
    delete img.dataset.imageId;
    img.classList.add("hidden");
    resetZoom();
    if (video.dataset.imageId !== String(imageId)) {
      $("videoFallback").classList.add("hidden");
      video.dataset.imageId = String(imageId);
      video.poster = `${API}/images/${imageId}/thumbnail?size=preview&format=jpeg`;
      video.src = `${API}/images/${imageId}`;
    }
    video.classList.remove("hidden");
  } else {
    stopModalVideo();
    img.classList.remove("hidden");
    if (img.dataset.imageId !== String(imageId)) {
      img.dataset.imageId = String(imageId);
      // The grid thumbnail is already cached, so it paints instantly; the
      // sharp version replaces it once decoded. Formats the webview can't
      // decode (HEIC, RAW, TIFF) get the 1600px preview instead of a broken
      // image.
      img.src = `${API}/images/${imageId}/thumbnail?size=grid&format=webp`;
      sharpenViewer(imageId, filename);
    }
  }
}

const BROWSER_IMAGE_TYPES = /\.(jpe?g|png|webp|gif|bmp|avif)$/i;

function sharpenViewer(imageId, filename) {
  const full = new Image();
  full.decoding = "async";
  full.src = filename && BROWSER_IMAGE_TYPES.test(filename)
    ? `${API}/images/${imageId}`
    : `${API}/images/${imageId}/thumbnail?size=preview&format=webp`;
  full.decode().then(() => {
    const img = $("modalImage");
    if (img.dataset.imageId === String(imageId)) img.src = full.src;
  }).catch(() => { /* keep the thumbnail */ });
}

function disarmModalTrash() {
  if (!state.modalTrashArmed) return;
  state.modalTrashArmed = false;
  const meta = $("modalMeta");
  meta.classList.remove("danger-text");
  if (meta.dataset.prev != null) {
    meta.textContent = meta.dataset.prev;
    delete meta.dataset.prev;
  }
}

// The viewer navigates whichever list the photo was opened from: an album's
// members when album detail is open, otherwise the current search results.
function modalContext() {
  const albumOpen = state.view === "albums"
    && !$("albumDetail").classList.contains("hidden")
    && state.currentAlbum?.images?.length;
  return albumOpen
    ? { list: state.currentAlbum.images, album: true }
    : { list: state.results, album: false };
}

async function openPhoto(imageId, filename = "") {
  const ctx = modalContext();
  state.modalIndex = ctx.list.findIndex((r) => r.image_id === Number(imageId));
  state.modalImageId = Number(imageId);
  disarmModalTrash();
  updateModalNav();
  $("albumPickPanel").classList.add("hidden");
  $("modalAlbumBtn").textContent = "Add to album";
  $("modalCopyBtn").textContent = "Copy image";
  $("modalRevealBtn").textContent = "Show in Explorer";
  showOverlay("photoModal", "modalClose");
  resetZoom();
  // The grid row usually knows the media type; details confirm it below.
  const known = (state.modalIndex >= 0 ? ctx.list[state.modalIndex] : null)
    || (state.currentAlbum?.images || []).find((r) => r.image_id === Number(imageId));
  showModalMedia(imageId, known?.media_type === "video", filename || known?.filename || "");
  $("modalName").textContent = filename || "Loading…";
  $("modalMeta").textContent = "";
  const listTotal = ctx.album ? state.currentAlbum?.total : state.total;
  const position = ctx.album ? (state.albumPage - 1) * state.perPage + state.modalIndex : state.modalIndex;
  $("modalPosition").textContent = state.modalIndex >= 0 && listTotal
    ? `${(position + 1).toLocaleString()} / ${listTotal.toLocaleString()}` : "";
  $("modalExifSec").classList.add("hidden");
  $("modalExif").innerHTML = "";
  $("modalFaces").classList.add("hidden");
  $("modalFacesRow").innerHTML = "";
  $("faceActions").classList.add("hidden");
  state.selectedModalFace = null;
  $("modalSimilar").onclick = () => {
    closePhoto();
    showSimilar(imageId, filename);
  };
  $("modalCopyBtn").onclick = () => copyModalImage(imageId, $("modalCopyBtn"));
  $("modalRevealBtn").onclick = () => revealImage(imageId, $("modalRevealBtn"));
  try {
    const details = await request(`/images/${imageId}/details`);
    if (state.modalImageId !== Number(imageId)) return; // user moved on
    showModalMedia(imageId, details.media_type === "video", details.filename || "");
    $("modalName").textContent = details.filename || "Photo";
    $("modalMeta").textContent = [
      formatDate(details.taken_at),
      details.media_type === "video" ? formatDuration(details.duration_ms) : "",
      details.camera,
      details.width && details.height ? `${details.width}×${details.height}` : "",
    ].filter(Boolean).join(" · ").toUpperCase();
    renderExif(details);
    renderPhotoCuration(details);
    renderModalFaces(details);
  } catch {
    $("modalName").textContent = filename || "Photo";
  }
}

function renderExif(details) {
  const rows = [];
  const add = (key, value) => { if (value) rows.push([key, value]); };
  add("taken", details.taken_at ? new Date(details.taken_at).toLocaleString() : "");
  add("length", details.media_type === "video" ? formatDuration(details.duration_ms) : "");
  add("camera", details.camera);
  add("size", details.width && details.height ? `${details.width} × ${details.height}` : "");
  add("file", details.file_size ? formatBytes(details.file_size) : "");
  add("folder", details.folder);
  add("place", details.place);
  $("modalExifSec").classList.toggle("hidden",
    !rows.length && !details.ocr_text && details.lat == null);
  const hasGps = details.lat != null && details.lon != null;
  const textBlock = details.ocr_text
    ? `<div class="exif-row text-row"><span class="exif-key mono">TEXT</span>
        <span class="exif-val">${escapeHtml(details.ocr_text.replaceAll("\n", " · ").slice(0, 300))}</span>
        <button id="copyTextBtn" class="btn slim-btn copy-text" type="button"
          title="Copy every word found in this photo">Copy text</button></div>`
    : "";
  $("modalExif").innerHTML = rows.map(([k, v]) =>
    `<div class="exif-row"><span class="exif-key mono">${escapeHtml(k.toUpperCase())}</span><span class="exif-val">${escapeHtml(v)}</span></div>`
  ).join("") + textBlock + (hasGps
    ? `<div class="exif-row"><span class="exif-key mono">LOCATION</span>
        <span class="exif-val"><button class="exif-near" type="button" id="exifNear">${details.lat.toFixed(5)}, ${details.lon.toFixed(5)} · photos near here</button></span></div>`
    : "");
  if (hasGps) {
    $("exifNear").addEventListener("click", () => {
      state.near = { lat: details.lat, lon: details.lon, km: 1.0 };
      closePhoto();
      setView("photos");
      renderSelectedPeople();
      search(1);
    });
  }
  if (details.ocr_text) {
    $("copyTextBtn").addEventListener("click", () =>
      copyImageText(details.image_id, $("copyTextBtn")));
  }
}

async function copyImageText(imageId, button) {
  try {
    const body = await request(`/images/${imageId}/text`);
    const text = body.text || "";
    if (!text) {
      button.textContent = "No text stored";
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Clipboard API can be refused; fall back to the selection trick.
      const scratch = document.createElement("textarea");
      scratch.value = text;
      document.body.appendChild(scratch);
      scratch.select();
      document.execCommand("copy");
      scratch.remove();
    }
    button.textContent = "Copied ✓";
    setTimeout(() => { button.textContent = "Copy text"; }, 1500);
  } catch (error) {
    showError(`Could not copy the text: ${error.message}`);
  }
}

async function copyModalImage(imageId, button) {
  // The preview-size JPEG re-encode is used as the source: unlike the
  // original, it is decodable for every format (HEIC and RAW included).
  try {
    if (!navigator.clipboard || !window.ClipboardItem) {
      throw new Error("the clipboard is not available here");
    }
    const img = new Image();
    img.src = `${API}/images/${imageId}/thumbnail?size=preview&format=jpeg`;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext("2d").drawImage(img, 0, 0);
    const blob = await new Promise((resolve, reject) => canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("could not encode the image"))),
      "image/png"));
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    button.textContent = "Copied ✓";
    setTimeout(() => { button.textContent = "Copy image"; }, 1500);
  } catch (error) {
    showError(`Could not copy the image: ${error.message}`);
  }
}

async function revealImage(imageId, button) {
  try {
    await request(`/images/${imageId}/reveal`, { method: "POST" });
    button.textContent = "Opened ✓";
    setTimeout(() => { button.textContent = "Show in Explorer"; }, 1500);
  } catch (error) {
    showError(`Could not show the file: ${error.message}`);
  }
}

async function trashOpenPhoto() {
  const imageId = state.modalImageId;
  if (imageId == null) return;
  const meta = $("modalMeta");
  if (!state.modalTrashArmed) {
    state.modalTrashArmed = true;
    meta.dataset.prev = meta.textContent;
    meta.textContent = "PRESS DELETE AGAIN — MOVES THE FILE TO THE RECYCLE BIN";
    meta.classList.add("danger-text");
    setTimeout(disarmModalTrash, 4000);
    return;
  }
  disarmModalTrash();
  startLoad();
  try {
    const body = await request("/images/trash", {
      method: "POST",
      body: JSON.stringify({ image_ids: [imageId] }),
    });
    if (body.failed?.length) {
      showError("The file could not be moved to the Recycle Bin — it stays in the library.");
      return;
    }
    // Keep the viewer open on the neighbouring photo, the way a file browser
    // moves on after a delete.
    const ctx = modalContext();
    const neighbour = ctx.album ? null
      : (ctx.list[state.modalIndex + 1] || ctx.list[state.modalIndex - 1] || null);
    state.selection.delete(imageId);
    reflectSelection();
    if (!ctx.album) dropFromWall([imageId]);
    if (neighbour) openPhoto(neighbour.image_id, neighbour.filename || "");
    else closePhoto();
    await Promise.all([loadStats(), loadPeople(), loadTimeline()]);
    if (state.currentAlbum && !$("albumDetail").classList.contains("hidden")) {
      openAlbum(state.currentAlbum.album_id);
    }
  } catch (error) {
    showError(`Trash failed: ${error.message}`);
  } finally {
    endLoad();
  }
}

function renderModalFaces(details) {
  const faces = details.faces || [];
  if (!faces.length) return;
  const names = new Map((details.people || []).map((p) => [p.person_id, p.name]));
  $("modalFaces").classList.remove("hidden");
  $("modalFacesRow").innerHTML = faces.map((f) => {
    const known = f.person_id >= 0;
    const person = known ? personById(f.person_id) : null;
    const label = known
      ? (names.get(f.person_id) || person?.name || `Person ${f.person_id}`)
      : "Unknown";
    return `<div class="modal-face">
      <button class="face-tile ${known ? "" : "unknown"}" type="button" data-face-id="${f.face_id}"
        data-person-id="${f.person_id}" ${known ? "" : "disabled"} aria-label="${escapeHtml(label)}">
        <img class="face-img" loading="lazy" src="${faceCropUrl(f.face_id)}" alt="">
      </button>
      <span class="modal-face-name">${escapeHtml(label)}</span>
    </div>`;
  }).join("");
  $("modalFacesRow").querySelectorAll(".face-tile:not(.unknown)").forEach((tile) => {
    tile.addEventListener("click", () => {
      const personId = Number(tile.dataset.personId);
      const already = state.selectedModalFace === personId;
      state.selectedModalFace = already ? null : personId;
      $("modalFacesRow").querySelectorAll(".face-tile").forEach((t) =>
        t.classList.toggle("selected", Number(t.dataset.personId) === state.selectedModalFace));
      const actions = $("faceActions");
      if (state.selectedModalFace == null) {
        actions.classList.add("hidden");
        return;
      }
      const person = personById(personId);
      $("faceActionsLabel").textContent =
        (person ? personLabel(person) : `Person ${personId}`).toUpperCase();
      actions.classList.remove("hidden");
      $("faceProfile").onclick = () => {
        closePhoto();
        openPerson(personId);
      };
      $("faceSearch").onclick = () => browsePerson(personId);
    });
  });
}

// ---------------------------------------------------------------------------
// Viewer zoom + pan
// ---------------------------------------------------------------------------
// A plain CSS transform on the image: translate then scale about the centre.
// For the point under the cursor to stay put when the scale changes from s
// to s', the offset moves to x' = c - (c - x) * s'/s.

const zoom = { scale: 1, x: 0, y: 0, dragging: false, sx: 0, sy: 0 };

function applyZoom() {
  const img = $("modalImage");
  img.style.transform = zoom.scale === 1
    ? "" : `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})`;
  img.classList.toggle("zoomed", zoom.scale > 1);
}

function resetZoom() {
  zoom.scale = 1;
  zoom.x = 0;
  zoom.y = 0;
  zoom.dragging = false;
  applyZoom();
}

function zoomTowards(clientX, clientY, factor) {
  const rect = $("modalStage").getBoundingClientRect();
  const cx = clientX - rect.left - rect.width / 2;
  const cy = clientY - rect.top - rect.height / 2;
  const next = Math.min(8, Math.max(1, zoom.scale * factor));
  const applied = next / zoom.scale;
  zoom.x = cx - (cx - zoom.x) * applied;
  zoom.y = cy - (cy - zoom.y) * applied;
  zoom.scale = next;
  if (next === 1) { zoom.x = 0; zoom.y = 0; }
  applyZoom();
}

function initZoom() {
  const stage = $("modalStage");
  const img = $("modalImage");
  stage.addEventListener("wheel", (event) => {
    if (modalVideoActive()) return; // the player owns its own gestures
    event.preventDefault();
    zoomTowards(event.clientX, event.clientY,
      Math.exp(-event.deltaY * 0.0016));
  }, { passive: false });
  stage.addEventListener("dblclick", (event) => {
    if (modalVideoActive()) return; // double-click on a video = fullscreen
    if (zoom.scale > 1) resetZoom();
    else zoomTowards(event.clientX, event.clientY, 2.5);
  });
  img.addEventListener("pointerdown", (event) => {
    if (zoom.scale === 1) return;
    zoom.dragging = true;
    zoom.sx = event.clientX - zoom.x;
    zoom.sy = event.clientY - zoom.y;
    img.classList.add("dragging");
    img.setPointerCapture(event.pointerId);
  });
  img.addEventListener("pointermove", (event) => {
    if (!zoom.dragging) return;
    zoom.x = event.clientX - zoom.sx;
    zoom.y = event.clientY - zoom.sy;
    applyZoom();
  });
  const stopDrag = () => {
    zoom.dragging = false;
    img.classList.remove("dragging");
  };
  img.addEventListener("pointerup", stopDrag);
  img.addEventListener("pointercancel", stopDrag);
}

const SIDE_KEY = "photolib.viewerSide";

function applyViewerSide() {
  const open = localStorage.getItem(SIDE_KEY) !== "0";
  $("photoModal").classList.toggle("side-closed", !open);
  $("modalDetailsBtn").setAttribute("aria-pressed", String(open));
}

function toggleViewerSide() {
  localStorage.setItem(SIDE_KEY, $("photoModal").classList.contains("side-closed") ? "1" : "0");
  applyViewerSide();
}

function closePhoto() {
  hideOverlay("photoModal");
  $("modalImage").removeAttribute("src");
  delete $("modalImage").dataset.imageId;
  stopModalVideo();
  disarmModalTrash();
  resetZoom();
}

function updateModalNav() {
  const ctx = modalContext();
  const i = state.modalIndex;
  const inResults = i >= 0 && ctx.list.length > 0;
  let hasPrev, hasNext;
  if (ctx.album) {
    const pages = Math.max(1, Math.ceil(state.currentAlbum.total / state.perPage));
    hasPrev = inResults && (i > 0 || state.albumPage > 1);
    hasNext = inResults && (i < ctx.list.length - 1 || state.albumPage < pages);
  } else {
    hasPrev = inResults && i > 0;
    hasNext = inResults && (i < ctx.list.length - 1 || state.hasMore);
  }
  $("modalPrev").classList.toggle("hidden", !hasPrev);
  $("modalNext").classList.toggle("hidden", !hasNext);
}

// Keep the wall scrolled to the photo being viewed, so closing the viewer
// lands where you are rather than where you started.
function revealTile(imageId) {
  const tile = document.querySelector(`#photoGrid .photo[data-image-id="${imageId}"], #albumPhotos .photo[data-image-id="${imageId}"]`);
  tile?.scrollIntoView({ block: "nearest" });
}

async function navigatePhoto(delta) {
  const ctx = modalContext();
  const i = state.modalIndex;
  if (i < 0 || !ctx.list.length) return;
  const next = i + delta;
  if (next >= 0 && next < ctx.list.length) {
    const photo = ctx.list[next];
    openPhoto(photo.image_id, photo.filename || "");
    revealTile(photo.image_id);
    return;
  }
  if (ctx.album) {
    const nextPage = state.albumPage + delta;
    const pages = Math.ceil(state.currentAlbum.total / state.perPage);
    if (nextPage < 1 || nextPage > pages) return;
    const albumId = state.currentAlbum.album_id;
    const loaded = await openAlbum(albumId, nextPage);
    if (loaded && !$("photoModal").classList.contains("hidden")) {
      const photo = delta > 0 ? loaded.images[0] : loaded.images.at(-1);
      if (photo) openPhoto(photo.image_id, photo.filename || "");
    }
    return;
  }
  if (delta > 0 && state.hasMore) {
    const before = state.results.length;
    await loadMore();
    const photo = state.results[before];
    if (photo && !$("photoModal").classList.contains("hidden")) {
      openPhoto(photo.image_id, photo.filename || "");
      revealTile(photo.image_id);
    }
  }
}

// ---------------------------------------------------------------------------
// People view
// ---------------------------------------------------------------------------

async function loadPeople() {
  try {
    state.people = await request("/people?min_photos=1");
  } catch {
    state.people = [];
  }
}

function dismissedMerges() {
  try {
    const parsed = JSON.parse(localStorage.getItem(DISMISSED_KEY) || "[]");
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
}

function mergeKey(a, b) {
  return `${Math.min(a, b)}:${Math.max(a, b)}`;
}

function dismissMerge(a, b) {
  const set = dismissedMerges();
  set.add(mergeKey(a, b));
  localStorage.setItem(DISMISSED_KEY, JSON.stringify([...set]));
}

function coverHtml(person, size = "") {
  if (person && person.cover_face_id >= 0) {
    return `<img class="face-img ${size}" loading="lazy" src="${faceCropUrl(person.cover_face_id)}" alt="">`;
  }
  const initial = (person?.name || "?").trim().charAt(0).toUpperCase() || "?";
  return `<span class="face-img placeholder ${size}">${escapeHtml(initial)}</span>`;
}

async function loadPeopleView() {
  $("peopleGrid").innerHTML = skeletonPeople();
  startLoad();
  try {
    await loadPeople();
    renderPeopleGrid();
    loadMergeSuggestions();
    loadUntagged();
  } finally {
    endLoad();
  }
}

async function loadUntagged() {
  try {
    const body = await request("/search", {
      method: "POST",
      body: JSON.stringify({ untagged_only: true, sort: "date_desc", per_page: 12 }),
    });
    const panel = $("untaggedPanel");
    if (!body.total) {
      panel.classList.add("hidden");
      return;
    }
    panel.classList.remove("hidden");
    $("untaggedCopy").textContent =
      `${body.total.toLocaleString()} ${body.total === 1 ? "photo" : "photos"} where a face was spotted but nobody has been identified.`;
    $("untaggedRow").innerHTML = body.results.map((photo) => `
      <button class="dupe-thumb" type="button" data-image-id="${photo.image_id}" data-filename="${escapeHtml(photo.filename || "")}">
        <img loading="lazy" src="${API}/images/${photo.image_id}/thumbnail?size=grid&format=webp" alt="">
      </button>`).join("");
    $("untaggedRow").querySelectorAll(".dupe-thumb").forEach((thumb) => {
      thumb.addEventListener("click", () =>
        openPhoto(Number(thumb.dataset.imageId), thumb.dataset.filename));
    });
  } catch {
    $("untaggedPanel").classList.add("hidden");
  }
}

function renderPeopleGrid() {
  const grid = $("peopleGrid");
  if (!state.people.length) {
    grid.innerHTML = '<div class="empty">No people yet. Add a folder with photos of people, then check back.</div>';
    return;
  }
  grid.innerHTML = state.people.map((person) => `
    <div class="person-tile" tabindex="0" role="button" data-person-id="${person.person_id}"
         aria-label="Open ${escapeHtml(personLabel(person))}">
      ${coverHtml(person, "lg")}
      <span class="person-tile-name" title="Click to rename">${escapeHtml(personLabel(person))}</span>
      <span class="person-tile-count mono">${person.photo_count} ${person.photo_count === 1 ? "PHOTO" : "PHOTOS"}</span>
    </div>
  `).join("");
  grid.querySelectorAll(".person-tile").forEach((tile) => {
    const personId = Number(tile.dataset.personId);
    tile.addEventListener("click", () => openPerson(personId));
    tile.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && event.target === tile) openPerson(personId);
    });
    tile.querySelector(".person-tile-name").addEventListener("click", (event) => {
      event.stopPropagation();
      startInlineRename(tile, personId);
    });
  });
}

function startInlineRename(tile, personId) {
  const person = personById(personId);
  const span = tile.querySelector(".person-tile-name");
  if (!person || !span || tile.querySelector(".tile-rename")) return;
  const input = document.createElement("input");
  input.className = "field tile-rename";
  input.maxLength = 200;
  input.value = person.name || "";
  input.placeholder = "Name…";
  input.setAttribute("aria-label", "Person name");
  span.replaceWith(input);
  input.focus();
  input.select();
  input.addEventListener("click", (event) => event.stopPropagation());

  let finished = false;
  const finish = async (save) => {
    if (finished) return;
    finished = true;
    const name = input.value.trim();
    if (save && name && name !== person.name) {
      try {
        await request(`/people/${personId}`, {
          method: "PATCH",
          body: JSON.stringify({ name }),
        });
        await loadPeople();
        renderSelectedPeople();
      } catch (error) {
        showError(`Rename failed: ${error.message}`);
      }
    }
    renderPeopleGrid();
  };
  input.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Enter") finish(true);
    if (event.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(true));
}

function mergeReviewOpen() {
  return localStorage.getItem("photolib.mergeOpen") === "1";
}

function applyMergeCollapse() {
  const open = mergeReviewOpen();
  $("mergeBody").classList.toggle("hidden", !open);
  $("mergeToggle").setAttribute("aria-expanded", String(open));
  $("mergeToggle").querySelector(".collapse-chevron").textContent = open ? "▾" : "▸";
}

async function loadMergeSuggestions() {
  const list = $("mergeSuggestList");
  applyMergeCollapse();
  try {
    // A low floor keeps the section alive with long-shot candidates; the
    // similarity badge tells the user how seriously to take each one.
    const body = await request("/people/merge-suggestions?limit=12&min_similarity=0.25");
    const dismissed = dismissedMerges();
    const pairs = (body.suggestions || []).filter(
      (s) => !dismissed.has(mergeKey(s.source.person_id, s.target.person_id)));
    $("mergeCount").textContent = pairs.length
      ? `${pairs.length} TO REVIEW` : "ALL CLEAR";
    if (!pairs.length) {
      list.innerHTML = '<div class="empty slim-empty">Nothing left to review — no two people look alike right now.</div>';
      return;
    }
    list.innerHTML = pairs.map((s, i) => `
      <div class="merge-card">
        <div class="merge-faces">
          ${coverHtml(s.source)}
          <span class="merge-arrow" aria-hidden="true">→</span>
          ${coverHtml(s.target)}
        </div>
        <div class="merge-copy">
          <strong>${escapeHtml(personLabel(s.source))}</strong> looks like
          <strong>${escapeHtml(personLabel(s.target))}</strong>
          <span class="merge-sim mono">${Math.round(s.similarity * 100)}% SIMILAR</span>
        </div>
        <div class="merge-actions">
          <button class="btn primary slim-btn" type="button" data-merge="${i}">Merge</button>
          <button class="btn ghost slim-btn" type="button" data-dismiss="${i}">Not the same</button>
        </div>
      </div>
    `).join("");
    list.querySelectorAll("[data-merge]").forEach((button) => {
      button.addEventListener("click", async () => {
        const s = pairs[Number(button.dataset.merge)];
        button.disabled = true;
        button.textContent = "Merging…";
        try {
          await mergePeople(s.source.person_id, s.target.person_id);
        } catch (error) {
          showError(`Merge failed: ${error.message}`);
          button.disabled = false;
          button.textContent = "Merge";
        }
      });
    });
    list.querySelectorAll("[data-dismiss]").forEach((button) => {
      button.addEventListener("click", () => {
        const s = pairs[Number(button.dataset.dismiss)];
        dismissMerge(s.source.person_id, s.target.person_id);
        loadMergeSuggestions();
      });
    });
  } catch {
    $("mergeCount").textContent = "";
    list.innerHTML = '<div class="empty slim-empty">Merge suggestions are unavailable right now.</div>';
  }
}

async function mergePeople(sourceId, targetId) {
  await request("/people/merge", {
    method: "POST",
    body: JSON.stringify({ source_id: sourceId, target_id: targetId }),
  });
  await Promise.all([loadStats(), loadPeople()]);
  renderPeopleGrid();
  renderSelectedPeople();
  loadMergeSuggestions();
}

// ---------------------------------------------------------------------------
// Person modal
// ---------------------------------------------------------------------------

async function openPerson(personId) {
  let person = personById(personId);
  if (!person) {
    try {
      person = await request(`/people/${personId}`);
    } catch (error) {
      showError(`Could not open the person: ${error.message}`);
      return;
    }
  }
  state.currentPerson = person;
  state.selectedFaces = new Set();
  state.forgetArmed = false;
  state.mergeArmedId = null;

  showOverlay("personModal", "personName");
  $("personName").value = person.name || "";
  $("personCover").innerHTML = coverHtml(person, "xl");
  $("personMeta").textContent =
    `${person.photo_count} ${person.photo_count === 1 ? "PHOTO" : "PHOTOS"} · ${person.face_count} ${person.face_count === 1 ? "FACE" : "FACES"}`;
  $("personHide").textContent = person.hidden ? "Unhide" : "Hide";
  $("personForget").textContent = "Forget person";
  $("mergePicker").classList.add("hidden");
  $("mergeFilter").value = "";
  $("detachSelected").disabled = true;
  $("detachSelected").textContent = "Not this person";
  $("personFaces").innerHTML = '<div class="empty slim-empty">Loading faces…</div>';
  $("personSuggestSection").classList.add("hidden");

  loadPersonFaces(person.person_id);
  loadPersonSuggestions(person.person_id);
}

function closePerson() {
  hideOverlay("personModal");
  state.currentPerson = null;
}

async function loadPersonFaces(personId) {
  try {
    const body = await request(`/people/${personId}/faces?limit=200`);
    const faces = body.faces || [];
    $("personFacesTitle").textContent = `Faces (${faces.length})`;
    if (!faces.length) {
      $("personFaces").innerHTML = '<div class="empty slim-empty">No faces recorded.</div>';
      return;
    }
    const coverId = Number(state.currentPerson?.cover_face_id);
    $("personFaces").innerHTML = faces.map((f) => {
      const isCover = f.face_id === coverId;
      return `
      <button class="face-tile ${isCover ? "is-cover" : ""}" type="button" data-face-id="${f.face_id}" data-image-id="${f.image_id}" title="Quality ${Math.round((f.quality || 0) * 100)}%${f.confirmed ? " · confirmed by you" : ""} — click to select, ↗ opens the photo">
        <img class="face-img" loading="lazy" src="${faceCropUrl(f.face_id)}" alt="">
        ${isCover ? '<span class="cover-badge" title="Profile picture">★</span>' : ""}
        ${f.confirmed ? '<span class="face-badge" aria-label="Confirmed">✓</span>' : ""}
        <span class="open-photo mono" data-open="${f.image_id}" title="Open the photo this face is from" role="button">↗</span>
        ${isCover ? "" : `<span class="set-cover mono" data-cover="${f.face_id}" title="Use as this person’s profile picture" role="button">★</span>`}
      </button>`;
    }).join("");
    $("personFaces").querySelectorAll(".open-photo").forEach((corner) => {
      corner.addEventListener("click", (event) => {
        event.stopPropagation();
        openPhoto(Number(corner.dataset.open));
      });
    });
    $("personFaces").querySelectorAll(".set-cover").forEach((star) => {
      star.addEventListener("click", (event) => {
        event.stopPropagation();
        setPersonCover(Number(star.dataset.cover));
      });
    });
    $("personFaces").querySelectorAll(".face-tile").forEach((tile) => {
      tile.addEventListener("click", () => {
        const id = Number(tile.dataset.faceId);
        if (state.selectedFaces.has(id)) {
          state.selectedFaces.delete(id);
          tile.classList.remove("selected");
        } else {
          state.selectedFaces.add(id);
          tile.classList.add("selected");
        }
        $("detachSelected").disabled = !state.selectedFaces.size;
        $("detachSelected").textContent = state.selectedFaces.size
          ? `Not this person (${state.selectedFaces.size})`
          : "Not this person";
      });
    });
  } catch (error) {
    $("personFaces").innerHTML = `<div class="empty slim-empty">Could not load faces: ${escapeHtml(error.message)}</div>`;
  }
}

async function setPersonCover(faceId) {
  const person = state.currentPerson;
  if (!person) return;
  try {
    const updated = await request(`/people/${person.person_id}/cover`, {
      method: "POST",
      body: JSON.stringify({ face_id: faceId }),
    });
    state.currentPerson = { ...person, ...updated };
    $("personCover").innerHTML = coverHtml(state.currentPerson, "xl");
    const listed = state.people.find((p) => p.person_id === person.person_id);
    if (listed) listed.cover_face_id = updated.cover_face_id;
    loadPersonFaces(person.person_id);
    if (state.view === "people") renderPeopleGrid();
  } catch (error) {
    showError(`Could not set the profile photo: ${error.message}`);
  }
}

async function loadPersonSuggestions(personId) {
  try {
    const body = await request(`/people/${personId}/suggestions?limit=30`);
    const suggestions = body.suggestions || [];
    if (!suggestions.length) return;
    $("personSuggestSection").classList.remove("hidden");
    $("personSuggestions").innerHTML = suggestions.map((s) => `
      <div class="face-tile suggest" data-face-id="${s.face_id}" title="${Math.round(s.similarity * 100)}% similar">
        <img class="face-img" loading="lazy" src="${faceCropUrl(s.face_id)}" alt="">
        <span class="suggest-actions">
          <button class="mini-btn yes" type="button" data-accept="${s.face_id}" aria-label="Yes, this is them">✓</button>
          <button class="mini-btn no" type="button" data-reject="${s.face_id}" aria-label="No, not them">✗</button>
        </span>
      </div>
    `).join("");
    const refresh = async () => {
      await Promise.all([loadStats(), loadPeople()]);
      const person = personById(personId);
      if (person && state.currentPerson?.person_id === personId) {
        state.currentPerson = person;
        $("personMeta").textContent =
          `${person.photo_count} ${person.photo_count === 1 ? "PHOTO" : "PHOTOS"} · ${person.face_count} ${person.face_count === 1 ? "FACE" : "FACES"}`;
      }
      loadPersonFaces(personId);
      loadPersonSuggestions(personId);
    };
    $("personSuggestions").querySelectorAll("[data-accept]").forEach((button) => {
      button.addEventListener("click", async () => {
        button.disabled = true;
        try {
          await request("/faces/assign", {
            method: "POST",
            body: JSON.stringify({ face_ids: [Number(button.dataset.accept)], person_id: personId }),
          });
          await refresh();
        } catch (error) {
          showError(`Could not add the face: ${error.message}`);
        }
      });
    });
    $("personSuggestions").querySelectorAll("[data-reject]").forEach((button) => {
      button.addEventListener("click", async () => {
        button.disabled = true;
        try {
          await request("/faces/detach", {
            method: "POST",
            body: JSON.stringify({ face_ids: [Number(button.dataset.reject)] }),
          });
          button.closest(".face-tile")?.remove();
        } catch (error) {
          showError(`Could not dismiss the face: ${error.message}`);
        }
      });
    });
  } catch {
    // Suggestions are decoration; the panel simply stays hidden on failure.
  }
}

async function savePersonName() {
  const person = state.currentPerson;
  if (!person) return;
  const name = $("personName").value.trim();
  if (!name) return;
  try {
    await request(`/people/${person.person_id}`, {
      method: "PATCH",
      body: JSON.stringify({ name }),
    });
    await loadPeople();
    renderPeopleGrid();
    renderSelectedPeople();
    $("personSave").textContent = "Saved ✓";
    setTimeout(() => { $("personSave").textContent = "Save"; }, 1400);
  } catch (error) {
    showError(`Rename failed: ${error.message}`);
  }
}

function toggleMergePicker() {
  const person = state.currentPerson;
  if (!person) return;
  const picker = $("mergePicker");
  const show = picker.classList.contains("hidden");
  picker.classList.toggle("hidden", !show);
  if (show) {
    renderMergeList("");
    $("mergeFilter").focus();
  }
}

function renderMergeList(filterText) {
  const person = state.currentPerson;
  if (!person) return;
  const needle = filterText.trim().toLowerCase();
  const candidates = state.people.filter((p) =>
    p.person_id !== person.person_id &&
    (!needle || personLabel(p).toLowerCase().includes(needle)));
  $("mergeList").innerHTML = candidates.length
    ? candidates.map((p) => `
        <button class="merge-item ${state.mergeArmedId === p.person_id ? "armed" : ""}" type="button" data-person-id="${p.person_id}">
          ${coverHtml(p)}
          <span class="merge-item-name">${escapeHtml(personLabel(p))}</span>
          <span class="merge-item-count mono">${p.photo_count} PHOTOS</span>
          <span class="merge-item-cta">${state.mergeArmedId === p.person_id ? "Click again to merge" : ""}</span>
        </button>
      `).join("")
    : '<div class="empty slim-empty">No other people match.</div>';
  $("mergeList").querySelectorAll(".merge-item").forEach((item) => {
    item.addEventListener("click", async () => {
      const targetId = Number(item.dataset.personId);
      if (state.mergeArmedId !== targetId) {
        state.mergeArmedId = targetId;
        renderMergeList($("mergeFilter").value);
        return;
      }
      try {
        await mergePeople(person.person_id, targetId);
        closePerson();
        openPerson(targetId);
      } catch (error) {
        showError(`Merge failed: ${error.message}`);
      }
    });
  });
}

async function toggleHidden() {
  const person = state.currentPerson;
  if (!person) return;
  try {
    await request(`/people/${person.person_id}/hidden`, {
      method: "POST",
      body: JSON.stringify({ hidden: !person.hidden }),
    });
    await loadPeople();
    renderPeopleGrid();
    closePerson();
  } catch (error) {
    showError(`Could not update the person: ${error.message}`);
  }
}

async function forgetPerson() {
  const person = state.currentPerson;
  if (!person) return;
  if (!state.forgetArmed) {
    state.forgetArmed = true;
    $("personForget").textContent = "Really forget? Faces go back to review";
    return;
  }
  try {
    await request(`/people/${person.person_id}`, { method: "DELETE" });
    await Promise.all([loadStats(), loadPeople()]);
    renderPeopleGrid();
    renderSelectedPeople();
    loadMergeSuggestions();
    closePerson();
  } catch (error) {
    showError(`Could not forget the person: ${error.message}`);
  }
}

async function detachSelectedFaces() {
  const person = state.currentPerson;
  if (!person || !state.selectedFaces.size) return;
  const ids = [...state.selectedFaces];
  $("detachSelected").disabled = true;
  try {
    await request("/faces/detach", {
      method: "POST",
      body: JSON.stringify({ face_ids: ids }),
    });
    state.selectedFaces = new Set();
    $("detachSelected").textContent = "Not this person";
    await Promise.all([loadStats(), loadPeople()]);
    renderPeopleGrid();
    loadPersonFaces(person.person_id);
  } catch (error) {
    showError(`Could not detach the faces: ${error.message}`);
    $("detachSelected").disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Manage view: folders, duplicates, models
// ---------------------------------------------------------------------------

async function loadManageView() {
  loadFailures();
  loadRoots();
  loadOcrStatus();
  refreshModels().catch(() => {});
}

async function loadRoots() {
  try {
    const body = await request("/admin/roots");
    state.roots = body.roots || [];
  } catch {
    state.roots = [];
  }
  renderRoots();
}

function renderRoots() {
  const list = $("rootsList");
  if (!state.roots.length) {
    list.innerHTML = '<div class="empty slim-empty">No folders yet. Add the folder where your photos live — scattered drives and project folders all welcome.</div>';
    $("rescanAllButton").disabled = true;
    return;
  }
  $("rescanAllButton").disabled = Boolean(state.activeJob);
  list.innerHTML = state.roots.map((root, i) => `
    <div class="root-row ${root.exists ? "" : "missing"}">
      <div class="root-info">
        <span class="root-path mono">${escapeHtml(root.path)}</span>
        <span class="root-meta mono">${root.exists
          ? `${root.photo_count.toLocaleString()} PHOTOS INDEXED`
          : "FOLDER NOT FOUND — drive unplugged?"}</span>
      </div>
      <div class="root-actions">
        <button class="btn slim-btn" type="button" data-rescan="${i}" ${root.exists ? "" : "disabled"}>Rescan</button>
        <button class="btn ghost slim-btn" type="button" data-forget="${i}">Forget</button>
        <button class="btn ghost slim-btn" type="button" data-relocate="${i}">Locate folder…</button>
      </div>
    </div>
  `).join("");
  list.querySelectorAll("[data-relocate]").forEach(button => {
    button.addEventListener("click", () => relocateFolder(state.roots[Number(button.dataset.relocate)]));
  });
  list.querySelectorAll("[data-rescan]").forEach((button) => {
    button.addEventListener("click", async () => {
      const root = state.roots[Number(button.dataset.rescan)];
      await startIndex(root.path);
      loadRoots();
    });
  });
  list.querySelectorAll("[data-forget]").forEach((button) => {
    button.addEventListener("click", async () => {
      const root = state.roots[Number(button.dataset.forget)];
      try {
        const body = await request(
          `/admin/roots?path=${encodeURIComponent(root.path)}`, { method: "DELETE" });
        state.roots = body.roots || [];
        renderRoots();
      } catch (error) {
        showError(`Could not forget the folder: ${error.message}`);
      }
    });
  });
}

async function addRootFlow() {
  const path = await chooseFolder(false);
  if (!path) return;
  try {
    const body = await request("/admin/roots", {
      method: "POST",
      body: JSON.stringify({ folder: path }),
    });
    state.roots = body.roots || [];
    renderRoots();
    await startIndex(path);
    loadRoots();
  } catch (error) {
    showError(`Could not add the folder: ${error.message}`);
  }
}

async function rescanAll() {
  const targets = state.roots.filter((r) => r.exists);
  if (!targets.length) return;
  $("rescanAllButton").disabled = true;
  try {
    for (const root of targets) {
      const job = await startIndex(root.path);
      if (!job || job.status === "failed") break;
    }
  } finally {
    $("rescanAllButton").disabled = false;
    loadRoots();
  }
}

async function loadDupes() {
  const list = $("dupeList");
  $("findDupes").disabled = true;
  list.innerHTML = '<div class="empty slim-empty">Comparing every photo…</div>';
  startLoad();
  try {
    const body = await request("/admin/duplicates");
    const groups = body.groups || [];
    if (!groups.length) {
      list.innerHTML = '<div class="empty slim-empty">No duplicates found — your library is tidy.</div>';
      return;
    }
    const keeperOf = (group) => {
      const items = group.items
        || group.image_ids.map((id) => ({ image_id: id, file_size: 0 }));
      return items.reduce((a, b) => (b.file_size > a.file_size ? b : a),
                          items[0]).image_id;
    };
    list.innerHTML = groups.map((group, gi) => {
      const items = group.items
        || group.image_ids.map((id) => ({ image_id: id, file_size: 0 }));
      const keeper = keeperOf(group);
      const shown = items.slice(0, 8);
      const extra = items.length - shown.length;
      return `<div class="dupe-group" data-group="${gi}">
        <span class="dupe-kind mono ${group.kind === "identical" ? "hard" : ""}">${group.kind.toUpperCase()}</span>
        <div class="dupe-thumbs">
          ${shown.map((item) => `<button class="dupe-thumb ${item.image_id === keeper ? "keeper" : ""}" type="button" data-image-id="${item.image_id}"
              title="${formatBytes(item.file_size)}${item.image_id === keeper ? " · largest, will be kept" : ""}">
            <img loading="lazy" src="${API}/images/${item.image_id}/thumbnail?size=grid&format=webp" alt=""></button>`).join("")}
          ${extra > 0 ? `<span class="dupe-more mono">+${extra}</span>` : ""}
        </div>
        <button class="btn slim-btn dupe-keep" type="button">Keep largest · trash ${items.length - 1}</button>
      </div>`;
    }).join("");
    list.querySelectorAll(".dupe-thumb").forEach((thumb) => {
      thumb.addEventListener("click", () => openPhoto(Number(thumb.dataset.imageId)));
    });
    list.querySelectorAll(".dupe-keep").forEach((button) => {
      button.addEventListener("click", async () => {
        const group = groups[Number(button.closest(".dupe-group").dataset.group)];
        const losers = group.image_ids.filter((id) => id !== keeperOf(group));
        if (button.dataset.armed !== "1") {
          button.dataset.armed = "1";
          button.textContent = `Really trash ${losers.length}? → Recycle Bin`;
          return;
        }
        button.disabled = true;
        try {
          await request("/images/trash", {
            method: "POST",
            body: JSON.stringify({ image_ids: losers }),
          });
          await Promise.all([loadStats(), loadPeople()]);
          loadDupes();
        } catch (error) {
          showError(`Could not trash the duplicates: ${error.message}`);
          button.disabled = false;
        }
      });
    });
  } catch (error) {
    list.innerHTML = "";
    showError(`Duplicate scan failed: ${error.message}`);
  } finally {
    $("findDupes").disabled = false;
    endLoad();
  }
}

// ---------------------------------------------------------------------------
// Albums
// ---------------------------------------------------------------------------

async function loadAlbums() {
  try {
    state.albums = (await request("/albums")).albums || [];
  } catch {
    state.albums = [];
  }
  renderSideAlbums();
}

async function loadAlbumsView() {
  state.albumSeq += 1;
  $("albumDetail").classList.add("hidden");
  $("albumsHome").classList.remove("hidden");
  renderSideAlbums();
  startLoad();
  try {
    await loadAlbums();
    renderAlbumsGrid();
  } finally {
    endLoad();
  }
}

function albumCoverHtml(album) {
  if (album.cover_image_id >= 0) {
    return `<img loading="lazy" src="${API}/images/${album.cover_image_id}/thumbnail?size=grid&format=webp" alt="">`;
  }
  return '<span class="album-blank" aria-hidden="true">▦</span>';
}

function renderAlbumsGrid() {
  const grid = $("albumsGrid");
  if (!state.albums.length) {
    grid.innerHTML = '<div class="empty">No albums yet. Name one above, then add photos from the viewer or the suggestions inside the album.</div>';
    return;
  }
  grid.innerHTML = state.albums.map((album) => `
    <button class="album-card" type="button" data-album-id="${album.album_id}">
      <span class="album-cover">${albumCoverHtml(album)}</span>
      <span class="album-name">${escapeHtml(album.name)}</span>
      <span class="album-count mono">${album.photo_count} ${album.photo_count === 1 ? "PHOTO" : "PHOTOS"}</span>
    </button>
  `).join("");
  grid.querySelectorAll(".album-card").forEach((card) => {
    card.addEventListener("click", () => openAlbum(Number(card.dataset.albumId)));
  });
}

async function createAlbum(name, imageIds = []) {
  const album = await request("/albums", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
  if (imageIds.length) {
    await request(`/albums/${album.album_id}/items`, {
      method: "POST",
      body: JSON.stringify({ image_ids: imageIds }),
    });
  }
  await loadAlbums();
  return album;
}

async function openAlbum(albumId, page = null) {
  albumId = Number(albumId);
  if (state.currentAlbum?.album_id !== albumId && state.selectionScope === "album") clearSelection();
  const seq = ++state.albumSeq;
  const targetPage = page ?? (state.currentAlbum?.album_id === albumId ? state.albumPage : 1);
  state.albumDeleteArmed = false;
  $("albumDelete").textContent = "Delete album";
  $("albumsHome").classList.add("hidden");
  $("albumDetail").classList.remove("hidden");
  $("albumPhotos").innerHTML = skeletonGrid(6);
  $("albumSuggestions").innerHTML = "";
  startLoad();
  try {
    let detail = await request(`/albums/${albumId}?page=${targetPage}&per_page=${state.perPage}`);
    if (!detail.images.length && detail.total && targetPage > 1) {
      const lastPage = Math.ceil(detail.total / state.perPage);
      detail = await request(`/albums/${albumId}?page=${lastPage}&per_page=${state.perPage}`);
    }
    if (seq !== state.albumSeq) return;
    state.currentAlbum = detail;
    state.albumPage = detail.page;
    renderSideAlbums();
    $("albumTitle").value = detail.name;
    $("albumMeta").textContent =
      `${detail.photo_count} ${detail.photo_count === 1 ? "PHOTO" : "PHOTOS"}`;
    renderAlbumPhotos(detail);
    if (page == null) loadAlbumSuggestions(albumId);
    return detail;
  } catch (error) {
    if (seq !== state.albumSeq) return;
    showError(`Could not open the album: ${error.message}`);
    loadAlbumsView();
  } finally {
    endLoad();
  }
}

function renderAlbumPhotos(detail) {
  const grid = $("albumPhotos");
  state.selectionAnchor = -1;
  $("albumPhotosTitle").textContent = `Photos (${detail.images.length})`;
  const pages = Math.max(1, Math.ceil(detail.total / detail.per_page));
  $("albumPageLabel").textContent = `PAGE ${detail.page} / ${pages}`;
  $("albumPrevPage").disabled = detail.page <= 1;
  $("albumNextPage").disabled = !detail.has_more;
  $("albumPager").classList.toggle("hidden", pages <= 1);
  if (!detail.images.length) {
    grid.innerHTML = '<div class="empty">Empty so far. Add photos from the suggestions above, or from any photo\'s "Add to album" button.</div>';
    return;
  }
  grid.innerHTML = '<div class="wall-section">' + detail.images.map((photo, i) => `
    <div class="photo album-photo ${state.selection.has(photo.image_id) ? "selected" : ""}" style="--ar:${photoAspect(photo).toFixed(3)}" tabindex="0" role="button" aria-label="Open ${escapeHtml(photo.filename || "photo")}" data-image-id="${photo.image_id}" data-index="${i}" data-filename="${escapeHtml(photo.filename || "")}">
      <img loading="lazy" decoding="async" src="${API}/images/${photo.image_id}/thumbnail?size=grid&format=webp" alt="">
      <span class="select-check" title="Select (Ctrl-click works too, Shift-click for a range)">✓</span>
      <span class="frame-no mono">${String((detail.page - 1) * detail.per_page + i + 1).padStart(3, "0")}</span>
      ${videoBadge(photo)}
      <button class="album-remove mono" type="button" data-remove="${photo.image_id}" title="Remove from album">×</button>
    </div>
  `).join("") + "</div>";
  grid.querySelectorAll(".album-remove").forEach((button) => {
    button.addEventListener("click", async () => {
      const album = state.currentAlbum;
      if (!album) return;
      try {
        await request(`/albums/${album.album_id}/items/remove`, {
          method: "POST",
          body: JSON.stringify({ image_ids: [Number(button.dataset.remove)] }),
        });
        openAlbum(album.album_id);
      } catch (error) {
        showError(`Could not remove the photo: ${error.message}`);
      }
    });
  });
}

async function loadAlbumSuggestions(albumId) {
  const row = $("albumSuggestions");
  row.innerHTML = '<div class="empty slim-empty">Looking for photos that fit…</div>';
  try {
    const body = await request(`/albums/${albumId}/suggestions?limit=18`);
    const suggestions = body.suggestions || [];
    if (!suggestions.length) {
      row.innerHTML = '<div class="empty slim-empty">Add a photo or two first — suggestions come from what the album already holds.</div>';
      return;
    }
    row.innerHTML = suggestions.map((photo) => `
      <div class="dupe-thumb suggest-thumb" data-image-id="${photo.image_id}">
        <img loading="lazy" src="${API}/images/${photo.image_id}/thumbnail?size=grid&format=webp" alt="">
        <button class="mini-btn yes add-suggest" type="button" data-add="${photo.image_id}" aria-label="Add to album">+</button>
      </div>
    `).join("");
    row.querySelectorAll(".suggest-thumb").forEach((thumb) => {
      thumb.addEventListener("click", (event) => {
        if (event.target.closest(".add-suggest")) return;
        openPhoto(Number(thumb.dataset.imageId));
      });
    });
    row.querySelectorAll(".add-suggest").forEach((button) => {
      button.addEventListener("click", async () => {
        const album = state.currentAlbum;
        if (!album) return;
        button.disabled = true;
        try {
          await request(`/albums/${album.album_id}/items`, {
            method: "POST",
            body: JSON.stringify({ image_ids: [Number(button.dataset.add)] }),
          });
          openAlbum(album.album_id);
        } catch (error) {
          showError(`Could not add the photo: ${error.message}`);
          button.disabled = false;
        }
      });
    });
  } catch {
    row.innerHTML = "";
  }
}

async function saveAlbumTitle() {
  const album = state.currentAlbum;
  if (!album) return;
  const name = $("albumTitle").value.trim();
  if (!name || name === album.name) return;
  try {
    await request(`/albums/${album.album_id}`, {
      method: "PATCH",
      body: JSON.stringify({ name }),
    });
    album.name = name;
    await loadAlbums();
  } catch (error) {
    showError(`Rename failed: ${error.message}`);
  }
}

async function deleteAlbum() {
  const album = state.currentAlbum;
  if (!album) return;
  if (!state.albumDeleteArmed) {
    state.albumDeleteArmed = true;
    $("albumDelete").textContent = "Really delete? Photos stay in the library";
    return;
  }
  try {
    await request(`/albums/${album.album_id}`, { method: "DELETE" });
    state.currentAlbum = null;
    loadAlbumsView();
  } catch (error) {
    showError(`Could not delete the album: ${error.message}`);
  }
}

function toggleAlbumPicker() {
  const panel = $("albumPickPanel");
  const show = panel.classList.contains("hidden");
  panel.classList.toggle("hidden", !show);
  $("modalAlbumBtn").setAttribute("aria-expanded", String(show));
  if (!show) return;
  loadAlbums().then(() => {
    $("albumPickList").innerHTML = state.albums.length
      ? state.albums.map((album) => `
          <button class="picker-row" type="button" data-album-id="${album.album_id}">
            <span class="picker-name">${escapeHtml(album.name)}</span>
            <span class="picker-count mono">${album.photo_count}</span>
          </button>`).join("")
      : '<div class="empty slim-empty">No albums yet — create one below.</div>';
    $("albumPickList").querySelectorAll(".picker-row").forEach((rowEl) => {
      rowEl.addEventListener("click", () =>
        addCurrentPhotoToAlbum(Number(rowEl.dataset.albumId)));
    });
  });
}

async function addCurrentPhotoToAlbum(albumId) {
  if (state.modalImageId == null) return;
  try {
    await request(`/albums/${albumId}/items`, {
      method: "POST",
      body: JSON.stringify({ image_ids: [state.modalImageId] }),
    });
    $("albumPickPanel").classList.add("hidden");
    $("modalAlbumBtn").textContent = "Added ✓";
    setTimeout(() => { $("modalAlbumBtn").textContent = "Add to album"; }, 1500);
  } catch (error) {
    showError(`Could not add to the album: ${error.message}`);
  }
}

// ---------------------------------------------------------------------------
// Paste an image to search
// ---------------------------------------------------------------------------

async function searchByImageFile(file) {
  clearError();
  setView("photos");
  const seq = ++state.searchSeq;
  $("photoGrid").innerHTML = skeletonGrid();
  startLoad();
  try {
    const form = new FormData();
    form.append("file", file, file.name || "pasted.png");
    form.append("per_page", String(state.perPage));
    // Scope the reverse search the way the grid is currently scoped.
    form.append("filters", JSON.stringify({
      ...currentFilters(), ...state.savedFilterExtras,
    }));
    const response = await fetch(`${API}/search/by-image`, {
      method: "POST",
      body: form,
    });
    const body = await response.json();
    if (!response.ok) {
      throw new Error(body.detail || `Search failed (${response.status})`);
    }
    if (seq !== state.searchSeq) return;
    state.similarTo = { pasted: true };
    setImageQuery({
      url: URL.createObjectURL(file),
      label: "pasted image",
      blob: true,
    });
    renderSelectedPeople();
    $("similarText").textContent = "Results for the image you pasted.";
    $("similarBanner").classList.remove("hidden");
    state.total = body.total;
    renderPhotos(body);
    $("resultCount").textContent =
      `${body.total.toLocaleString()} MATCHES · PASTED IMAGE`;
    window.scrollTo({ top: 0 });
  } catch (error) {
    $("photoGrid").innerHTML = "";
    showError(`Image search failed: ${error.message}`);
  } finally {
    endLoad();
  }
}

function handlePaste(event) {
  // Never hijack a paste into a text field (naming an album, renaming a
  // person, typing a search) just because the clipboard held an image.
  const target = event.target;
  if (target instanceof HTMLElement && (
      target.isContentEditable
      || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) {
    return;
  }
  const items = event.clipboardData?.items || [];
  for (const item of items) {
    if (item.kind === "file" && item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file) {
        event.preventDefault();
        searchByImageFile(file);
      }
      return;
    }
  }
}

// ---------------------------------------------------------------------------
// OCR status (Library tab)
// ---------------------------------------------------------------------------

async function loadOcrStatus() {
  try {
    const status = await request("/admin/ocr");
    const line = $("ocrStatusLine");
    if (!status.available) {
      $("ocrScan").disabled = true;
      $("ocrCopy").textContent =
        "The OCR engine is not installed in this build, so text inside photos cannot be read yet.";
      line.innerHTML = "";
      return;
    }
    $("ocrScan").disabled = Boolean(state.activeJob);
    const remaining = Math.max(0, status.total_images - status.scanned);
    $("ocrScan").textContent = remaining ? "Scan photo text" : "Rescan (up to date)";
    line.innerHTML = `<div class="model-line"><span>coverage</span>` +
      `<span>${status.scanned.toLocaleString()} of ${status.total_images.toLocaleString()} scanned` +
      ` · ${status.with_text.toLocaleString()} with text</span></div>`;
  } catch {
    $("ocrStatusLine").innerHTML = "";
  }
}

async function startOcrScan() {
  clearError();
  try {
    const job = await request("/admin/ocr", { method: "POST" });
    await monitorJob(job);
    loadOcrStatus();
  } catch (error) {
    showError(`Could not scan for text: ${error.message}`);
  }
}

// ---------------------------------------------------------------------------
// Curation backup (Library tab)
// ---------------------------------------------------------------------------

async function exportCuration() {
  clearError();
  const button = $("curationExport");
  button.disabled = true;
  try {
    const data = await request("/admin/curation");
    const blob = new Blob([JSON.stringify(data, null, 2)],
                          { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `photolib-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
    $("curationStatus").innerHTML =
      `<div class="model-line"><span>exported</span>` +
      `<span>${data.people.length} people · ${data.albums.length} albums</span></div>`;
  } catch (error) {
    showError(`Backup failed: ${error.message}`);
  } finally {
    button.disabled = false;
  }
}

async function importCuration(file) {
  clearError();
  startLoad();
  try {
    const data = JSON.parse(await file.text());
    if (data.version === 2) {
      await previewRestore(data);
      return;
    }
    const report = await request("/admin/curation", {
      method: "POST",
      body: JSON.stringify(data),
    });
    const bits = [
      `${report.people_restored} people restored`,
      `${report.albums_created} albums created`,
      `${report.album_items_added} photos re-filed`,
    ];
    if (report.people_skipped) {
      bits.push(`${report.people_skipped} skipped — no clear match`);
    }
    $("curationStatus").innerHTML =
      `<div class="model-line"><span>restored</span><span>${bits.join(" · ")}</span></div>`;
    await Promise.all([loadPeople(), loadAlbums(), loadStats()]);
  } catch (error) {
    showError(`Restore failed: ${error.message}`);
  } finally {
    endLoad();
    $("curationFile").value = "";
  }
}

// ---------------------------------------------------------------------------
// Stats and startup
// ---------------------------------------------------------------------------

async function loadStats() {
  const stats = await request("/stats");
  const videos = stats.total_videos || 0;
  const rows = [["PHOTOS", (stats.total_images || 0) - videos]];
  if (videos) rows.push(["VIDEOS", videos]);
  rows.push(["PEOPLE", stats.total_people || 0], ["FACES", stats.total_faces || 0]);
  $("topStats").innerHTML = rows.map(([label, n]) =>
    `<span>${label}</span><b>${Number(n).toLocaleString()}</b>`).join("");
  $("navPhotosCount").textContent = compactCount(stats.total_images || 0);
  $("navPeopleCount").textContent = stats.total_people ? compactCount(stats.total_people) : "";
}

function compactCount(n) {
  return n >= 10000 ? `${Math.round(n / 1000)}K` : n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n);
}

async function loadCameras() {
  try {
    const body = await request("/cameras");
    const cameras = body.cameras || [];
    const select = $("cameraFilter");
    if (!cameras.length) {
      select.classList.add("hidden");
      return;
    }
    const current = select.value;
    select.classList.remove("hidden");
    select.innerHTML = '<option value="">Any camera</option>' + cameras.map((c) =>
      `<option value="${escapeHtml(c.camera)}">${escapeHtml(c.camera)} (${c.count})</option>`
    ).join("");
    if ([...select.options].some((o) => o.value === current)) select.value = current;
  } catch {
    $("cameraFilter").classList.add("hidden");
  }
}

async function loadLibrary() {
  await loadSavedSearches();
  await Promise.all([loadPeople(), loadStats(), loadCameras(), loadTimeline(), loadAlbums()]);
  renderRecentSearches();
  renderSelectedPeople();
  await search(1);
  if (state.view === "people") loadPeopleView();
  if (state.view === "manage") loadManageView();
}

async function cancelJob() {
  if (!state.activeJob) return;
  try {
    await request(`/admin/jobs/${state.activeJob.id}`, { method: "DELETE" });
    $("cancelJob").disabled = true;
    $("cancelJob").textContent = "Cancelling…";
  } catch (error) {
    showError(`Could not cancel the job: ${error.message}`);
  }
}

async function init() {
  initCuration();
  initBrowseControls();
  $("folderPath").value = localStorage.getItem("photolib.lastFolder") || "";
  $("browseButton").addEventListener("click", () => chooseFolder(true));
  $("indexButton").addEventListener("click", startIndexFromSetup);
  $("modelButton").addEventListener("click", fetchModels);
  $("cancelJob").addEventListener("click", cancelJob);
  $("dismissError").addEventListener("click", clearError);

  $("tabPhotos").addEventListener("click", () => setView("photos"));
  $("tabPeople").addEventListener("click", () => setView("people"));
  $("tabAlbums").addEventListener("click", () => setView("albums"));
  $("tabManage").addEventListener("click", () => setView("manage"));

  $("mergeToggle").addEventListener("click", () => {
    localStorage.setItem("photolib.mergeOpen", mergeReviewOpen() ? "0" : "1");
    applyMergeCollapse();
  });

  $("albumCreateForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = $("albumName").value.trim();
    if (!name) return;
    try {
      const album = await createAlbum(name);
      $("albumName").value = "";
      openAlbum(album.album_id);
    } catch (error) {
      showError(`Could not create the album: ${error.message}`);
    }
  });
  $("albumBack").addEventListener("click", loadAlbumsView);
  $("albumPrevPage").addEventListener("click", () => openAlbum(state.currentAlbum.album_id, state.albumPage - 1));
  $("albumNextPage").addEventListener("click", () => openAlbum(state.currentAlbum.album_id, state.albumPage + 1));
  $("albumTitle").addEventListener("blur", saveAlbumTitle);
  $("albumTitle").addEventListener("keydown", (event) => {
    if (event.key === "Enter") saveAlbumTitle();
  });
  $("albumDelete").addEventListener("click", deleteAlbum);
  $("modalAlbumBtn").addEventListener("click", toggleAlbumPicker);
  $("albumPickCreate").addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = $("albumPickName").value.trim();
    if (!name || state.modalImageId == null) return;
    try {
      await createAlbum(name, [state.modalImageId]);
      $("albumPickName").value = "";
      $("albumPickPanel").classList.add("hidden");
      $("modalAlbumBtn").textContent = "Added ✓";
      setTimeout(() => { $("modalAlbumBtn").textContent = "Add to album"; }, 1500);
    } catch (error) {
      showError(`Could not create the album: ${error.message}`);
    }
  });

  $("ocrScan").addEventListener("click", startOcrScan);
  document.addEventListener("paste", handlePaste);

  $("searchForm").addEventListener("submit", (event) => {
    event.preventDefault();
    filterChanged();
  });
  $("sortSelect").addEventListener("change", filterChanged);
  $("searchMode").addEventListener("change", () => {
    syncSearchModeUi();
    filterChanged();
  });
  $("dateFrom").addEventListener("change", filterChanged);
  $("dateTo").addEventListener("change", filterChanged);
  $("cameraFilter").addEventListener("change", filterChanged);
  $("mediaFilter").addEventListener("change", filterChanged);
  $("locationToggle").addEventListener("change", filterChanged);
  $("clearFilters").addEventListener("click", clearFilters);
  $("similarClear").addEventListener("click", () => {
    state.similarTo = null;
    $("similarBanner").classList.add("hidden");
    search(1);
  });
  bindWallClicks($("photoGrid"), "photos", (i) => state.results[i]?.image_id);
  bindWallClicks($("albumPhotos"), "album", (i) => state.currentAlbum?.images?.[i]?.image_id);
  $("albumPhotos").addEventListener("keydown", (event) => {
    const tile = event.target;
    if (!tile.classList?.contains("album-photo") || !["Enter", " "].includes(event.key)) return;
    event.preventDefault();
    tile.click();
  });
  new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting) && state.view === "photos") loadMore();
  }, { rootMargin: "0px 0px 1200px 0px" }).observe($("gridEnd"));
  // Backstop for webviews that throttle observers while occluded.
  let scrollQueued = false;
  window.addEventListener("scroll", () => {
    if (scrollQueued) return;
    scrollQueued = true;
    requestAnimationFrame(() => {
      scrollQueued = false;
      if (state.hasMore && !state.loadingMore && gridEndNearViewport()) loadMore();
    });
  }, { passive: true });
  // Thumbnails fade in as they arrive instead of painting top-to-bottom.
  document.addEventListener("load", (event) => {
    if (event.target.tagName === "IMG" && event.target.parentElement?.classList.contains("photo")) {
      event.target.classList.add("loaded");
    }
  }, true);
  document.addEventListener("error", (event) => {
    if (event.target.tagName === "IMG" && event.target.parentElement?.classList.contains("photo")) {
      event.target.classList.add("loaded");
    }
  }, true);

  $("navFavorites").addEventListener("click", () => toggleQuickFilter("favorites"));
  $("navVideos").addEventListener("click", () => toggleQuickFilter("videos"));
  $("navUntagged").addEventListener("click", () => toggleQuickFilter("untagged"));
  $("sideAlbumList").addEventListener("click", (event) => {
    const link = event.target.closest("[data-album-id]");
    if (!link) return;
    setView("albums");
    openAlbum(Number(link.dataset.albumId));
  });
  $("shortcutHint").addEventListener("click", () => toggleShortcuts(true));

  $("peopleButton").addEventListener("click", () => togglePeoplePanel());
  $("peopleSearch").addEventListener("input", () => renderPeopleOptions($("peopleSearch").value));
  $("peopleModeRow").querySelectorAll("input[name=peopleMode]").forEach((radio) => {
    radio.addEventListener("change", () => {
      state.peopleMode = radio.value;
      state.savedFilterExtras = {};
      renderSelectedPeople();
      if (state.selectedPeople.length > 1) search(1, { keepPanel: true });
    });
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".people-picker")) togglePeoplePanel(false);
  });

  $("modalClose").addEventListener("click", closePhoto);
  $("photoModal").addEventListener("click", (event) => {
    if (event.target === $("photoModal")) closePhoto();
  });
  $("modalDetailsBtn").addEventListener("click", toggleViewerSide);
  applyViewerSide();
  $("modalPrev").addEventListener("click", () => navigatePhoto(-1));
  $("modalNext").addEventListener("click", () => navigatePhoto(1));
  $("untaggedReview").addEventListener("click", () => {
    state.untaggedOnly = true;
    state.savedFilterExtras = {};
    setView("photos");
    renderSelectedPeople();
    search(1);
  });

  $("personClose").addEventListener("click", closePerson);
  $("personModal").addEventListener("click", (event) => {
    if (event.target === $("personModal")) closePerson();
  });
  $("personSave").addEventListener("click", savePersonName);
  $("personName").addEventListener("keydown", (event) => {
    if (event.key === "Enter") savePersonName();
  });
  $("personPhotos").addEventListener("click", () => {
    if (state.currentPerson) browsePerson(state.currentPerson.person_id);
  });
  $("personMergeBtn").addEventListener("click", toggleMergePicker);
  $("mergeFilter").addEventListener("input", () => {
    state.mergeArmedId = null;
    renderMergeList($("mergeFilter").value);
  });
  $("personHide").addEventListener("click", toggleHidden);
  $("personForget").addEventListener("click", forgetPerson);
  $("detachSelected").addEventListener("click", detachSelectedFaces);

  $("addRootButton").addEventListener("click", addRootFlow);
  $("rescanAllButton").addEventListener("click", rescanAll);
  $("findDupes").addEventListener("click", loadDupes);

  $("curationExport").addEventListener("click", exportCuration);
  $("curationImportBtn").addEventListener("click", () => $("curationFile").click());
  $("curationFile").addEventListener("change", () => {
    const file = $("curationFile").files?.[0];
    if (file) importCuration(file);
  });

  $("selClear").addEventListener("click", clearSelection);
  $("selTrash").addEventListener("click", batchTrash);
  $("selExport").addEventListener("click", batchExport);
  $("selRemoveAlbum").addEventListener("click", batchRemoveFromAlbum);
  $("selAlbumBtn").addEventListener("click", () => toggleSelectionAlbumPanel());
  $("selAlbumCreate").addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = $("selAlbumName").value.trim();
    if (!name) return;
    try {
      const album = await createAlbum(name);
      $("selAlbumName").value = "";
      await batchAddToAlbum(album.album_id);
    } catch (error) {
      showError(`Could not create the album: ${error.message}`);
    }
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest("#selectionBar")) toggleSelectionAlbumPanel(false);
  });
  initZoom();

  $("shortcutClose").addEventListener("click", () => toggleShortcuts(false));
  $("shortcutModal").addEventListener("click", (event) => {
    if (event.target === $("shortcutModal")) toggleShortcuts(false);
  });
  $("modalVideo").addEventListener("error", () => {
    // Fires for real decode failures (e.g. HEVC without the Windows codec)
    // and also when a source is detached — dataset.imageId separates them.
    const imageId = $("modalVideo").dataset.imageId;
    if (!imageId) return;
    $("videoFallbackLink").href = `${API}/images/${imageId}?download=true`;
    $("videoFallback").classList.remove("hidden");
  });

  document.addEventListener("keydown", (event) => {
    if (document.querySelector("dialog[open]")) return;
    const photoOpen = !$("photoModal").classList.contains("hidden");
    const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName);
    if (event.key === "Escape") {
      // Close only the topmost layer, so backing out of a photo opened
      // from a person still leaves the person open.
      if (overlayStack.at(-1) === "shortcutModal") toggleShortcuts(false);
      else if (overlayStack.at(-1) === "photoModal") closePhoto();
      else if (overlayStack.at(-1) === "personModal") closePerson();
      else if (!$("selAlbumPanel").classList.contains("hidden")) {
        toggleSelectionAlbumPanel(false);
      } else if (state.selection.size) clearSelection();
      else togglePeoplePanel(false);
      return;
    }
    if (typing) return; // every other key below is a shortcut, not input

    if (event.key === "?") {
      event.preventDefault();
      toggleShortcuts();
      return;
    }
    if (overlayStack.length && overlayStack.at(-1) !== "photoModal") return;
    if (event.key === "/" && !photoOpen) {
      event.preventDefault();
      setView("photos");
      $("searchInput").focus();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      if (photoOpen) return;
      const albumOpen = state.view === "albums"
        && !$("albumDetail").classList.contains("hidden");
      if (state.view === "photos" || albumOpen) {
        event.preventDefault();
        selectAllVisible();
      }
      return;
    }
    if (event.key === "Delete") {
      if (photoOpen) trashOpenPhoto();
      else if (state.selection.size) batchTrash();
      return;
    }
    if (!photoOpen) return;
    if (!event.ctrlKey && !event.metaKey && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === "i") { toggleViewerSide(); return; }
      if (key === "f") { $("modalFavorite").click(); return; }
      if (/^[1-5`]$/.test(event.key) && event.target.tagName !== "VIDEO") {
        const rating = event.key === "`" ? 0 : Number(event.key);
        if ($("modalRating").value !== String(rating)) {
          $("modalRating").value = String(rating);
          $("modalRating").dispatchEvent(new Event("change"));
        }
        return;
      }
    }
    if (event.key === "ArrowRight") navigatePhoto(1);
    if (event.key === "ArrowLeft") navigatePhoto(-1);
    if (event.target.tagName === "VIDEO") return; // native controls own these
    if (event.key === " " && modalVideoActive()) {
      event.preventDefault();
      const video = $("modalVideo");
      if (video.paused) video.play();
      else video.pause();
      return;
    }
    if (!modalVideoActive()) {
      const rect = $("modalStage").getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      if (event.key === "+" || event.key === "=") zoomTowards(cx, cy, 1.3);
      if (event.key === "-" || event.key === "_") zoomTowards(cx, cy, 1 / 1.3);
      if (event.key === "0") resetZoom();
    }
  });

  try {
    await refreshHealth();
    await refreshModels();
    await findActiveJob();
    if (state.ready) await loadLibrary();
  } catch (error) {
    setStatus("Needs attention");
    showError(`photolib could not finish starting: ${error.message}`);
  }
}

document.addEventListener("DOMContentLoaded", init);
