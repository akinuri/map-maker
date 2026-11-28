const STORAGE_KEY = "mapmaker.project.v1";
const BACKUP_KEY = `${STORAGE_KEY}.unreadable-backup`;
const DEFAULT_COLOR = "#5578e8";
const map = L.map("map", { zoomControl: false }).setView([20, 0], 2);
L.control.zoom({ position: "bottomright" }).addTo(map); // top left is taken by the tool bar
const featureGroup = L.featureGroup().addTo(map);
const records = new Map();
const basemaps = {
  streets: L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "&copy; OpenStreetMap contributors",
  }),
  satellite: L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    {
      maxZoom: 19,
      attribution:
        'Powered by <a href="https://www.esri.com/">Esri</a> | Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community',
    },
  ),
};
let selectedId = null;
let interactionMode = "select";
let activeBasemap = "streets";
let featureNumber = 0;
let saveTimer;
let lastPlaceSearchAt = 0;

basemaps.streets.addTo(map);

map.pm.setLang("en");
map.pm.setGlobalOptions({ layerGroup: featureGroup });

const elements = {
  saveStatus: document.getElementById("save-status"),
  featureList: document.getElementById("feature-list"),
  featureCount: document.getElementById("feature-count"),
  properties: document.getElementById("properties"),
  featureName: document.getElementById("feature-name"),
  featureColor: document.getElementById("feature-color"),
  deleteFeatureButton: document.getElementById("delete-feature-button"),
  importButton: document.getElementById("import-button"),
  importFile: document.getElementById("import-file"),
  fileStatus: document.getElementById("file-status"),
  exportButton: document.getElementById("export-button"),
  streetsButton: document.getElementById("streets-button"),
  satelliteButton: document.getElementById("satellite-button"),
  locationSearch: document.getElementById("location-search"),
  locationQuery: document.getElementById("location-query"),
  locationStatus: document.getElementById("location-status"),
  findMeButton: document.getElementById("find-me-button"),
  aboutButton: document.getElementById("about-button"),
  tipsButton: document.getElementById("tips-button"),
  aboutDialog: document.getElementById("about-dialog"),
  aboutCloseButton: document.getElementById("about-close-button"),
};

const statusTimers = new Map();

function escapeHTML(text) {
  return text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

// A trailing "(Del)" in a title is shown as a key badge.
function tooltipContent(text) {
  const match = text.match(/^(.*?)\s*\(([A-Za-z0-9+]{1,12})\)$/);
  if (!match) return escapeHTML(text);
  return `<span>${escapeHTML(match[1])}</span><kbd>${escapeHTML(match[2])}</kbd>`;
}

// Short form for showing all tooltips at once (full texts would pile up): the control's name
// (aria-label, else the title up to the first ":") and its key badge.
function shortTooltipContent(el) {
  const text = el._tipText;
  const key = text.match(/\(([A-Za-z0-9+]{1,12})\)$/)?.[1];
  const name = el.getAttribute("aria-label") || text.split(/[:(]/)[0].trim();
  return tooltipContent(key ? `${name} (${key})` : name);
}

let shownTips = null; // the tooltips shown by showAllTips, or null

// Shows every visible control's tooltip at once in short form (on), or goes back to hover
// tooltips (off). Returns whether they're shown.
function showAllTips(on) {
  for (const tip of shownTips ?? []) {
    // Restore the full text only once hidden, or it flashes in a jumping box while fading.
    const restore = () => {
      tip.setContent(tooltipContent(tip.reference._tipText));
      tip.setProps({ offset: [0, 8], onHidden() {} });
    };
    tip.setProps({ trigger: "mouseenter focus", hideOnClick: true, onHidden: restore });
    if (tip.state.isVisible) tip.hide();
    else restore();
  }
  shownTips = null;
  if (!on) return false;
  // Really on screen: the element at its middle is it (not in a closed card or covered).
  const visible = (el) => {
    const rect = el.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return !!hit && (hit === el || el.contains(hit) || hit.contains(el));
  };
  shownTips = [...document.querySelectorAll("*")]
    .filter((el) => el._tippy && el._tipText && visible(el))
    .map((el) => el._tippy);
  // The top bar's names are wider than its buttons: stagger every other one or two lower.
  shownTips
    .filter((tip) => tip.props.placement === "bottom")
    .sort((a, b) => a.reference.getBoundingClientRect().left - b.reference.getBoundingClientRect().left)
    .forEach((tip, index) => tip.setProps({ offset: [0, 8 + (index % 3) * 26] }));
  for (const tip of shownTips) {
    tip.setProps({ trigger: "manual", hideOnClick: false });
    tip.setContent(shortTooltipContent(tip.reference));
    tip.show();
  }
  return true;
}

function setAllTips(on) {
  const shown = showAllTips(on);
  elements.tipsButton.classList.toggle("is-active", shown);
  elements.tipsButton.setAttribute("aria-pressed", String(shown));
}

// What's on screen can change (card opened or closed, selection, resize): show them again for it.
function refreshAllTips() {
  if (shownTips) window.setTimeout(() => { if (shownTips) setAllTips(true); }, 300);
}

// Styled tooltips for every control with a title, placed away from the edge it sits on.
function initTooltips() {
  if (typeof tippy !== "function") return; // CDN unavailable: native title tooltips remain
  // The app's controls and Leaflet's zoom buttons (not e.g. the attribution link).
  document.querySelectorAll(":is(.tools, .toolbar, .panel, .leaflet-control-zoom) [title]").forEach((el) => {
    const text = el.getAttribute("title");
    el.removeAttribute("title");
    el._tipText = text;
    tippy(el, {
      content: tooltipContent(text),
      allowHTML: true, // escaped in tooltipContent
      theme: "app",
      placement: el.closest(".tools") ? "right" : el.closest(".panel, .leaflet-control-zoom") ? "left" : "bottom",
      delay: [350, 0],
      offset: [0, 8],
      touch: false,
    });
  });
}

// Shows a message in the bottom status area; it clears itself after a while.
function showStatus(el, message, isError = false) {
  window.clearTimeout(statusTimers.get(el));
  el.textContent = message;
  el.classList.toggle("is-error", isError);
  if (message) statusTimers.set(el, window.setTimeout(() => { el.textContent = ""; }, isError ? 10000 : 5000));
}

initTooltips();
elements.tipsButton.hidden = typeof tippy !== "function";

function isValidColor(color) {
  return /^#[0-9a-f]{6}$/i.test(color);
}

function markerIcon(color) {
  return L.divIcon({
    className: "",
    html: `<span class="custom-map-marker" style="background:${color}"></span>`,
    iconSize: [16, 16],
    iconAnchor: [8, 8],
  });
}

function createId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `feature-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function featureType(layer) {
  if (layer instanceof L.Marker) return "Point";
  if (layer instanceof L.Polygon) return "Area";
  return "Line";
}

function setLayerColor(layer, color) {
  if (layer instanceof L.Marker) {
    layer.setIcon(markerIcon(color));
  } else {
    layer.setStyle({
      color,
      fillColor: color,
      fillOpacity: 0.18,
      opacity: 0.9,
      weight: 3,
    });
  }
}

function updateFeatureProperties(record) {
  record.layer.feature = {
    type: "Feature",
    properties: {
      ...record.properties,
      id: record.id,
      name: record.name,
      color: record.color,
      kind: record.kind,
    },
  };
}

function setStatus(message) {
  elements.saveStatus.textContent = message;
}

function setBasemap(name) {
  if (name === activeBasemap) return;
  map.removeLayer(basemaps[activeBasemap]);
  activeBasemap = name;
  basemaps[activeBasemap].addTo(map);
  elements.streetsButton.classList.toggle("is-active", name === "streets");
  elements.streetsButton.setAttribute("aria-pressed", String(name === "streets"));
  elements.satelliteButton.classList.toggle("is-active", name === "satellite");
  elements.satelliteButton.setAttribute("aria-pressed", String(name === "satellite"));
}

function setLocationStatus(message, isError = false) {
  showStatus(elements.locationStatus, message, isError);
}

function parseCoordinates(query) {
  const match = query.match(
    /^\(?\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*(?:,\s*|\s+)([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*\)?$/,
  );
  if (!match) return null;
  return { lat: Number(match[1]), lon: Number(match[2]) };
}

function showCoordinates(lat, lon) {
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) {
    setLocationStatus("Coordinates must be within latitude ±90 and longitude ±180.", true);
    return;
  }
  map.flyTo([lat, lon], Math.max(map.getZoom(), 14));
  setLocationStatus(`Showing ${lat.toFixed(5)}, ${lon.toFixed(5)}.`);
}

async function searchPlace(query) {
  const value = query.trim();
  if (!value) {
    setLocationStatus("Enter a place name or coordinates.", true);
    return;
  }

  const coordinates = parseCoordinates(value);
  if (coordinates) {
    showCoordinates(coordinates.lat, coordinates.lon);
    return;
  }

  const searchButton = elements.locationSearch.querySelector('button[type="submit"]');
  searchButton.disabled = true;
  setLocationStatus("Searching…");

  try {
    const delay = Math.max(0, 1000 - (Date.now() - lastPlaceSearchAt));
    if (delay > 0) await new Promise((resolve) => window.setTimeout(resolve, delay));
    lastPlaceSearchAt = Date.now();

    const url = new URL("https://nominatim.openstreetmap.org/search");
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("limit", "1");
    url.searchParams.set("q", value);

    const response = await fetch(url, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      throw new Error(`Place search failed with status ${response.status}.`);
    }

    const results = await response.json();
    if (!Array.isArray(results) || results.length === 0) {
      setLocationStatus("No matching places found.", true);
      return;
    }

    const place = results[0];
    const lat = Number(place.lat);
    const lon = Number(place.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      throw new Error("Place search returned invalid coordinates.");
    }

    const bounds = Array.isArray(place.boundingbox) ? place.boundingbox.map(Number) : [];
    if (bounds.length === 4 && bounds.every(Number.isFinite)) {
      map.fitBounds(
        [
          [bounds[0], bounds[2]],
          [bounds[1], bounds[3]],
        ],
        { maxZoom: 16, padding: [40, 40] },
      );
    } else {
      map.flyTo([lat, lon], Math.max(map.getZoom(), 14));
    }
    setLocationStatus(place.display_name || `Showing ${lat.toFixed(5)}, ${lon.toFixed(5)}.`);
  } catch (error) {
    console.error("Place search failed.", error);
    setLocationStatus("Could not search for that place. Check your connection and try again.", true);
  } finally {
    searchButton.disabled = false;
  }
}

function getGeoJSON() {
  return featureGroup.toGeoJSON();
}

function saveProject() {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    try {
      const center = map.getCenter();
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          version: 1,
          basemap: activeBasemap,
          center: [center.lat, center.lng],
          zoom: map.getZoom(),
          features: getGeoJSON(),
        }),
      );
      setStatus("");
    } catch (error) {
      console.error("Could not save the map locally.", error);
      setStatus("Could not save locally. Export your shapes to avoid losing changes.");
    }
  }, 250);
}

function renderFeatureList() {
  const entries = Array.from(records.values());
  elements.featureCount.textContent = String(entries.length);
  elements.featureList.replaceChildren();

  if (entries.length === 0) {
    const emptyState = document.createElement("div");
    emptyState.className = "empty-state";
    emptyState.innerHTML =
      "<p>Your map is empty</p><span>Pick Point, Line or Area on the left to start.</span>";
    elements.featureList.append(emptyState);
    elements.properties.hidden = true;
    return;
  }

  entries.forEach((record) => {
    const item = document.createElement("button");
    item.type = "button";
    item.className = `feature-item${record.id === selectedId ? " is-selected" : ""}`;
    item.setAttribute("aria-label", `Select ${record.name}`);

    const iconContainer = document.createElement("span");
    iconContainer.className = "feature-icon";
    iconContainer.setAttribute("aria-hidden", "true");
    const icon = document.createElement("span");
    icon.className = `tool-icon tool-icon-${record.kind.toLowerCase()}`;
    icon.style.color = record.color;
    iconContainer.append(icon);

    const name = document.createElement("span");
    name.className = "feature-item-name";
    name.textContent = record.name;

    const type = document.createElement("span");
    type.className = "feature-type";
    type.textContent = record.kind;

    item.append(iconContainer, name, type);
    item.addEventListener("click", () => selectFeature(record.id, true));
    elements.featureList.append(item);
  });

  updateProperties();
}

function updateProperties() {
  const record = records.get(selectedId);
  elements.properties.hidden = !record;
  if (!record) return;
  if (document.activeElement !== elements.featureName) elements.featureName.value = record.name;
  elements.featureColor.value = record.color;
}

function selectFeature(id, moveToFeature = false) {
  if (id !== selectedId) elements.featureName.blur();
  records.get(selectedId)?.layer.getElement()?.classList.remove("is-selected-shape");
  selectedId = records.has(id) ? id : null;
  records.get(selectedId)?.layer.getElement()?.classList.add("is-selected-shape");
  if (moveToFeature && selectedId) {
    const layer = records.get(selectedId).layer;
    if (layer.getBounds) {
      map.fitBounds(layer.getBounds(), { maxZoom: Math.max(map.getZoom(), 15), padding: [40, 40] });
    } else {
      map.flyTo(layer.getLatLng(), Math.max(map.getZoom(), 14));
    }
  }
  renderFeatureList();
}

function addFeature(layer, properties = {}) {
  const id = typeof properties.id === "string" ? properties.id : createId();
  const kind = featureType(layer);
  const color = isValidColor(properties.color) ? properties.color : DEFAULT_COLOR;
  const name = typeof properties.name === "string" && properties.name.trim()
    ? properties.name.trim().slice(0, 80)
    : `${kind} ${++featureNumber}`;

  featureNumber = Math.max(featureNumber, Number(name.match(/\d+$/)?.[0]) || 0);
  const record = { id, kind, color, name, layer, properties: { ...properties } };
  records.set(id, record);
  updateFeatureProperties(record);
  setLayerColor(layer, color);
  layer.addTo(featureGroup);
  layer.on("click", () => selectFeature(id));
  layer.on("pm:edit pm:dragend pm:markerdragend", saveProject);
  if (interactionMode === "edit") layer.pm.enable();
  if (interactionMode === "move") layer.pm.enableLayerDrag();
  renderFeatureList();
  return record;
}

function removeFeature(id) {
  const record = records.get(id);
  if (!record) return;
  featureGroup.removeLayer(record.layer);
  records.delete(id);
  if (selectedId === id) selectedId = null;
  renderFeatureList();
  saveProject();
}

function loadProject(project) {
  if (!project || project.version !== 1 || !project.features || !Array.isArray(project.features.features)) {
    throw new Error("The saved map has an invalid format.");
  }

  featureGroup.clearLayers();
  records.clear();
  selectedId = null;
  featureNumber = 0;

  setBasemap(project.basemap === "satellite" ? "satellite" : "streets");

  L.geoJSON(project.features, {
    pointToLayer: (_feature, latlng) => L.marker(latlng),
    style: (feature) => {
      const color = isValidColor(feature.properties?.color) ? feature.properties.color : DEFAULT_COLOR;
      return { color, fillColor: color, fillOpacity: 0.18, opacity: 0.9, weight: 3 };
    },
    onEachFeature: (feature, layer) => addFeature(layer, feature.properties || {}),
  });

  if (
    Array.isArray(project.center) &&
    project.center.length === 2 &&
    project.center.every(Number.isFinite) &&
    Number.isFinite(project.zoom)
  ) {
    map.setView(project.center, project.zoom);
  }
  renderFeatureList();
}

function restoreProject() {
  let saved = null;
  try {
    saved = localStorage.getItem(STORAGE_KEY);
    if (!saved) return;
    loadProject(JSON.parse(saved));
  } catch (error) {
    console.error("Could not restore the saved map.", error);
    let backedUp = false;
    try {
      if (saved) {
        localStorage.setItem(BACKUP_KEY, saved);
        backedUp = true;
      }
    } catch (backupError) {
      console.error("Could not back up the unreadable saved map.", backupError);
    }
    setStatus(backedUp
      ? `Could not load the saved map. A copy was kept in browser storage as "${BACKUP_KEY}".`
      : "Could not load the saved map. Check browser storage before making changes.");
  }
}

function validPosition(position) {
  return Array.isArray(position) && position.length >= 2 &&
    position.every(Number.isFinite) &&
    position[0] >= -180 && position[0] <= 180 &&
    position[1] >= -90 && position[1] <= 90;
}

function validLine(coordinates) {
  return Array.isArray(coordinates) && coordinates.length >= 2 && coordinates.every(validPosition);
}

function validPolygon(coordinates) {
  return Array.isArray(coordinates) && coordinates.length > 0 && coordinates.every((ring) => {
    if (!Array.isArray(ring) || ring.length < 4 || !ring.every(validPosition)) return false;
    const first = ring[0];
    const last = ring[ring.length - 1];
    return first.length === last.length && first.every((value, index) => value === last[index]);
  });
}

function nonEmptyEvery(items, check) {
  return Array.isArray(items) && items.length > 0 && items.every(check);
}

function validGeometry(geometry) {
  if (!geometry || typeof geometry !== "object") return false;
  const coordinates = geometry.coordinates;
  if (geometry.type === "Point") return validPosition(coordinates);
  if (geometry.type === "LineString") return validLine(coordinates);
  if (geometry.type === "MultiLineString") return nonEmptyEvery(coordinates, validLine);
  if (geometry.type === "Polygon") return validPolygon(coordinates);
  if (geometry.type === "MultiPolygon") return nonEmptyEvery(coordinates, validPolygon);
  return false;
}

function validFeature(feature) {
  return feature?.type === "Feature" && validGeometry(feature.geometry) &&
    (feature.properties == null || (typeof feature.properties === "object" && !Array.isArray(feature.properties)));
}

async function importGeoJSON(file) {
  showStatus(elements.fileStatus, "");
  try {
    const data = JSON.parse(await file.text());
    const features = data?.type === "FeatureCollection" ? data.features :
      data?.type === "Feature" ? [data] : null;
    if (!Array.isArray(features)) {
      throw new Error("Choose a GeoJSON Feature or FeatureCollection.");
    }
    const supported = features.filter(validFeature);
    const skipped = features.length - supported.length;
    if (supported.length === 0) {
      throw new Error("The file has no valid Point, LineString, or Polygon features.");
    }

    const layers = supported.map((feature) => {
      const layer = L.geoJSON(feature, {
        pointToLayer: (_feature, latlng) => L.marker(latlng),
      }).getLayers()[0];
      return { layer, properties: { ...feature.properties, id: createId() } };
    });

    layers.forEach(({ layer, properties }) => {
      addFeature(layer, properties);
    });
    saveProject();
    showStatus(elements.fileStatus, `Imported ${layers.length} shape${layers.length === 1 ? "" : "s"}.` +
      (skipped ? ` Skipped ${skipped} invalid or unsupported feature${skipped === 1 ? "" : "s"}.` : ""));
  } catch (error) {
    console.error("Could not import GeoJSON.", error);
    showStatus(elements.fileStatus, error instanceof SyntaxError
      ? "Could not import: the file is not valid JSON."
      : `Could not import: ${error.message}`, true);
  }
}

function exportGeoJSON() {
  const data = new Blob([JSON.stringify(getGeoJSON(), null, 2)], {
    type: "application/geo+json",
  });
  const url = URL.createObjectURL(data);
  const link = document.createElement("a");
  link.href = url;
  link.download = "mapmaker.geojson";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function setInteractionMode(mode) {
  map.pm.disableDraw();
  if (interactionMode === "edit") map.pm.disableGlobalEditMode();
  if (interactionMode === "move") map.pm.disableGlobalDragMode();
  interactionMode = mode;
  if (mode === "edit") map.pm.enableGlobalEditMode();
  if (mode === "move") map.pm.enableGlobalDragMode();
  document.querySelectorAll("[data-interaction-mode]").forEach((button) => {
    const active = button.dataset.interactionMode === mode;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  document.querySelectorAll("[data-mode]").forEach((button) => {
    button.classList.remove("is-active");
    button.setAttribute("aria-pressed", "false");
  });
}

document.querySelectorAll("[data-interaction-mode]").forEach((button) => {
  button.addEventListener("click", () => setInteractionMode(button.dataset.interactionMode));
});

document.querySelectorAll("[data-mode]").forEach((button) => {
  button.addEventListener("click", () => {
    const alreadyActive = button.classList.contains("is-active");
    setInteractionMode(alreadyActive ? "select" : null);
    if (alreadyActive) return;
    button.classList.add("is-active");
    button.setAttribute("aria-pressed", "true");
    map.pm.enableDraw(button.dataset.mode, {
      continueDrawing: false,
      pathOptions: {
        color: DEFAULT_COLOR,
        fillColor: DEFAULT_COLOR,
        fillOpacity: 0.18,
        opacity: 0.9,
        weight: 3,
      },
    });
  });
});

map.on("pm:create", (event) => {
  const record = addFeature(event.layer);
  setInteractionMode("select");
  selectFeature(record.id);
  saveProject();
});

map.on("click", (event) => {
  const target = event.originalEvent.target;
  if (!target.closest?.(".leaflet-interactive, .leaflet-marker-icon")) selectFeature(null);
});

map.on("moveend", saveProject);
map.on("zoomend", saveProject);

elements.featureName.addEventListener("input", () => {
  const record = records.get(selectedId);
  if (!record) return;
  record.name = elements.featureName.value.trim() || record.kind;
  updateFeatureProperties(record);
  renderFeatureList();
  saveProject();
});

elements.featureName.addEventListener("blur", () => {
  const record = records.get(selectedId);
  if (record) elements.featureName.value = record.name;
});

elements.featureColor.addEventListener("input", () => {
  const record = records.get(selectedId);
  if (!record) return;
  record.color = elements.featureColor.value;
  setLayerColor(record.layer, record.color);
  record.layer.getElement()?.classList.add("is-selected-shape");
  updateFeatureProperties(record);
  renderFeatureList();
  saveProject();
});

elements.deleteFeatureButton.addEventListener("click", () => {
  removeFeature(selectedId);
});

elements.streetsButton.addEventListener("click", () => {
  setBasemap("streets");
  saveProject();
});

elements.satelliteButton.addEventListener("click", () => {
  setBasemap("satellite");
  saveProject();
});

elements.locationSearch.addEventListener("submit", (event) => {
  event.preventDefault();
  searchPlace(elements.locationQuery.value);
});

elements.findMeButton.addEventListener("click", () => {
  if (!navigator.geolocation) {
    setLocationStatus("Location access is unavailable in this browser.", true);
    return;
  }

  elements.findMeButton.disabled = true;
  setLocationStatus("Finding your location…");
  navigator.geolocation.getCurrentPosition(
    (position) => {
      const { latitude, longitude } = position.coords;
      showCoordinates(latitude, longitude);
      elements.findMeButton.disabled = false;
    },
    (error) => {
      const messages = {
        1: "Location permission was denied.",
        2: "Your location is currently unavailable.",
        3: "The location request timed out.",
      };
      setLocationStatus(messages[error.code] || "Could not determine your location.", true);
      elements.findMeButton.disabled = false;
    },
    { enableHighAccuracy: false, maximumAge: 60000, timeout: 10000 },
  );
});

elements.aboutButton.addEventListener("click", () => {
  elements.aboutDialog.showModal();
});

elements.tipsButton.addEventListener("click", () => setAllTips(!shownTips));
window.addEventListener("resize", refreshAllTips);
document.addEventListener("click", (event) => {
  if (!event.target.closest?.("#tips-button")) refreshAllTips();
});

elements.aboutCloseButton.addEventListener("click", () => {
  elements.aboutDialog.close();
});

elements.aboutDialog.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  event.preventDefault();
  event.stopPropagation();
  elements.aboutDialog.close();
});

elements.aboutDialog.addEventListener("click", (event) => {
  if (event.target === elements.aboutDialog) elements.aboutDialog.close();
});

elements.importButton.addEventListener("click", () => {
  elements.importFile.click();
});

elements.importFile.addEventListener("change", async () => {
  const file = elements.importFile.files[0];
  if (!file) return;
  elements.importButton.disabled = true;
  try {
    await importGeoJSON(file);
  } finally {
    elements.importFile.value = "";
    elements.importButton.disabled = false;
  }
});

elements.exportButton.addEventListener("click", exportGeoJSON);

document.addEventListener("keydown", (event) => {
  if (elements.aboutDialog.open) return;

  if (event.key === "Escape" && shownTips) {
    setAllTips(false);
    return;
  }

  if (event.key === "Escape") {
    if (interactionMode === null) setInteractionMode("select");
  }

  if ((event.key === "Delete" || event.key === "Backspace") && selectedId) {
    if (["INPUT", "TEXTAREA"].includes(document.activeElement.tagName)) return;
    removeFeature(selectedId);
  }
});

restoreProject();
