const STORAGE_KEY = "mapmaker.project.v1";
const BACKUP_KEY = `${STORAGE_KEY}.unreadable-backup`;
const DEFAULT_COLOR = "#5578e8";
const DEFAULT_BACKGROUND = "#eceae6"; // --bg in styles.css
// The starting view (also where Clear map goes back to).
const DEFAULT_VIEW = { center: [20, 0], zoom: 2 };
// Zoom can stop at half levels (+ / −, keyboard, framing; the wheel steps whole levels, below);
// tiles at a half level are the nearest whole level's, scaled.
const map = L.map("map", { zoomControl: false, attributionControl: false, zoomSnap: 0.5, zoomDelta: 0.5 })
  .setView(DEFAULT_VIEW.center, DEFAULT_VIEW.zoom);
// Bottom left, under the tool bar, so the right side is the cards only, full height. Bottom
// controls stack upwards in the order added: the attribution first, so it's at the very bottom.
// (Leaflet's tile layers add their credits to map.attributionControl.)
map.attributionControl = L.control.attribution({ position: "bottomleft" }).addTo(map);
const zoomControl = L.control.zoom({
  position: "bottomleft",
  // Drawn like the app's other icons, not Leaflet's font characters.
  zoomInText: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>',
  zoomOutText: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14" /></svg>',
}).addTo(map);
// The zoom level, between + and −.
const zoomLevel = document.createElement("span");
zoomLevel.className = "zoom-level";
zoomLevel.title = "Zoom level";
zoomControl.getContainer().querySelector(".leaflet-control-zoom-in").after(zoomLevel);
const showZoomLevel = () => { zoomLevel.textContent = String(Math.round(map.getZoom() * 2) / 2); }; // e.g. 16.5
map.on("zoomend", showZoomLevel);
showZoomLevel();

// The wheel: one notch = one whole zoom level, around the pointer (the buttons step half levels).
// Leaflet's own wheel zoom depends on the screen's pixel density, so it's replaced. Notches that
// come while a zoom is still animating are ignored (no queue, no overshoot); a touchpad's small
// deltas add up to notches.
map.scrollWheelZoom.disable();
let zoomAnimating = false;
map.on("zoomstart", () => { zoomAnimating = true; });
map.on("zoomend", () => { zoomAnimating = false; });
map.getContainer().addEventListener("wheel", (event) => {
  event.preventDefault();
  const steps = window.ColorPicker?.wheelSteps(event) ?? -Math.sign(event.deltaY);
  if (!steps || zoomAnimating) return;
  const from = map.getZoom();
  const to = Math.min(map.getMaxZoom(), Math.max(map.getMinZoom(), from + steps));
  if (to !== from) map.setZoomAround(map.mouseEventToContainerPoint(event), to);
}, { passive: false });
// User layers. Each has a Leaflet feature group that is on the map while visible.
const userLayers = [];
const records = new Map();
// Shapes outside any layer (layerId null) live here; always on the map.
const looseGroup = L.featureGroup().addTo(map);
// The top level of the list, top first: layers and loose shapes ({ kind: "layer" | "shape", id }).
let rootOrder = [];
// Tiles exist up to zoom 19; beyond it (up to 21, 4× closer) Leaflet enlarges them: blurrier
// background, but the shapes stay sharp, for precise drawing.
const TILE_ZOOM = { maxNativeZoom: 19, maxZoom: 21 };
const basemaps = {
  streets: L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    ...TILE_ZOOM,
    crossOrigin: true, // tiles readable by screenshots (the servers allow it)
    attribution: "&copy; OpenStreetMap contributors",
  }),
  satellite: L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    {
      ...TILE_ZOOM,
      crossOrigin: true,
      attribution:
        'Powered by <a href="https://www.esri.com/">Esri</a> | Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community',
    },
  ),
};
let selectedId = null; // the shape last clicked: the card shows its values
let selectedIds = new Set(); // every selected shape (Ctrl / Shift+click adds), selectedId included
let activeLayerId = null; // new shapes are drawn into this layer
let renamingLayerId = null;
let renamingStyleId = null;
let draggedFeatureId = null;
let interactionMode = "select";
let placingText = false; // the Text tool: the next map click places a text
let activeBasemap = "streets";
let basemapVisible = true; // the "Map" row in the Layers card
let basemapOpacity = 1;
let showLabels = false; // Settings: "Names on map"
// Settings: how the names look (all labels share it).
const LABEL_DEFAULTS = { size: 12, color: "#1f2328", bold: true, halo: true };
let labelStyle = { ...LABEL_DEFAULTS };
let backgroundColor = DEFAULT_BACKGROUND;
let baseSelection = null; // "map" / "background" when that row is selected (exclusive with a shape)
let selectedStyleId = null; // the named style being edited (its row selected; exclusive with the others)
let featureNumber = 0;
let saveTimer;
let restoreFailed = false;
let lastPlaceSearchAt = 0;

basemaps.streets.addTo(map);

map.pm.setLang("en");
// Snapping to nearby corners / edges (drawing, editing, moving): within 8px, not Geoman's 20px, so it
// only kicks in when meant. (setGlobalOptions merges, so later calls keep it.)
map.pm.setGlobalOptions({ snapDistance: 8 });

const elements = {
  saveStatus: document.getElementById("save-status"),
  featureList: document.getElementById("feature-list"),
  baseLayers: document.getElementById("base-layers"),
  addLayerButton: document.getElementById("add-layer-button"),
  properties: document.getElementById("properties"),
  featureName: document.getElementById("feature-name"),
  featureNameRow: document.getElementById("feature-name-row"),
  selectionTitle: document.getElementById("selection-title"),
  featureNameLabel: document.getElementById("feature-name-label"),
  featureLabelRow: document.getElementById("feature-label-row"),
  textSection: document.getElementById("text-section"),
  textColor: document.getElementById("text-color"),
  textSize: document.getElementById("text-size"),
  textSizeValue: document.getElementById("text-size-value"),
  textBold: document.getElementById("text-bold"),
  textHalo: document.getElementById("text-halo"),
  featureColor: document.getElementById("feature-color"),
  pointColorRow: document.getElementById("point-color-row"),
  featurePointColor: document.getElementById("feature-point-color"),
  strokeSection: document.getElementById("stroke-section"),
  featureStroke: document.getElementById("feature-stroke"),
  featureStrokeWidth: document.getElementById("feature-stroke-width"),
  featureStrokeWidthValue: document.getElementById("feature-stroke-width-value"),
  featureStrokeOpacity: document.getElementById("feature-stroke-opacity"),
  featureStrokeOpacityValue: document.getElementById("feature-stroke-opacity-value"),
  fillSection: document.getElementById("fill-section"),
  featureFill: document.getElementById("feature-fill"),
  featureFillColor: document.getElementById("feature-fill-color"),
  featureFillOpacity: document.getElementById("feature-fill-opacity"),
  featureFillOpacityValue: document.getElementById("feature-fill-opacity-value"),
  strokeFromFill: document.getElementById("stroke-from-fill"),
  fillFromStroke: document.getElementById("fill-from-stroke"),
  featureLayer: document.getElementById("feature-layer"),
  featureStyle: document.getElementById("feature-style"),
  styleModified: document.getElementById("style-modified"),
  styleModifiedText: document.getElementById("style-modified-text"),
  updateStyleButton: document.getElementById("update-style-button"),
  resetStyleButton: document.getElementById("reset-style-button"),
  styleList: document.getElementById("style-list"),
  featureLayerRow: document.getElementById("feature-layer-row"),
  featureStyleRow: document.getElementById("feature-style-row"),
  styleShapesRow: document.getElementById("style-shapes-row"),
  selectStyleShapesButton: document.getElementById("select-style-shapes"),
  addStyleButton: document.getElementById("add-style-button"),
  mapProperties: document.getElementById("map-properties"),
  mapOpacity: document.getElementById("map-opacity"),
  mapOpacityValue: document.getElementById("map-opacity-value"),
  backgroundProperties: document.getElementById("background-properties"),
  backgroundColor: document.getElementById("background-color"),
  featureLabel: document.getElementById("feature-label"),
  featureMeasurements: document.getElementById("feature-measurements"),
  showLabels: document.getElementById("show-labels"),
  labelsSection: document.getElementById("labels-section"),
  labelSize: document.getElementById("label-size"),
  labelSizeValue: document.getElementById("label-size-value"),
  labelColor: document.getElementById("label-color"),
  labelBold: document.getElementById("label-bold"),
  labelHalo: document.getElementById("label-halo"),
  defaultColor: document.getElementById("default-color"),
  defaultStrokeWidth: document.getElementById("default-stroke-width"),
  defaultStrokeWidthValue: document.getElementById("default-stroke-width-value"),
  defaultStrokeOpacity: document.getElementById("default-stroke-opacity"),
  defaultStrokeOpacityValue: document.getElementById("default-stroke-opacity-value"),
  defaultFill: document.getElementById("default-fill"),
  defaultFillColor: document.getElementById("default-fill-color"),
  defaultFillOpacity: document.getElementById("default-fill-opacity"),
  defaultFillOpacityValue: document.getElementById("default-fill-opacity-value"),
  defaultFromSelected: document.getElementById("default-from-selected"),
  defaultReset: document.getElementById("default-reset"),
  deleteFeatureButton: document.getElementById("delete-feature-button"),
  copyStyleButton: document.getElementById("copy-style-button"),
  pasteStyleButton: document.getElementById("paste-style-button"),
  importButton: document.getElementById("import-button"),
  importFile: document.getElementById("import-file"),
  fileStatus: document.getElementById("file-status"),
  exportButton: document.getElementById("export-button"),
  screenshotButton: document.getElementById("screenshot-button"),
  clearButton: document.getElementById("clear-button"),
  streetsButton: document.getElementById("streets-button"),
  satelliteButton: document.getElementById("satellite-button"),
  locationSearch: document.getElementById("location-search"),
  locationQuery: document.getElementById("location-query"),
  locationStatus: document.getElementById("location-status"),
  findMeButton: document.getElementById("find-me-button"),
  aboutButton: document.getElementById("about-button"),
  focusButton: document.getElementById("focus-button"),
  tipsButton: document.getElementById("tips-button"),
  undoButton: document.getElementById("undo-button"),
  redoButton: document.getElementById("redo-button"),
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
// Call again with a root for controls created later.
function initTooltips(root = document) {
  if (typeof tippy !== "function") return; // CDN unavailable: native title tooltips remain
  // The app's controls and Leaflet's zoom buttons (not e.g. the attribution link).
  root.querySelectorAll(":is(.tools, .toolbar, .panel, .leaflet-control-zoom) [title]").forEach((el) => {
    const text = el.getAttribute("title");
    el.removeAttribute("title");
    el._tipText = text;
    tippy(el, {
      content: tooltipContent(text),
      allowHTML: true, // escaped in tooltipContent
      theme: "app",
      placement: el.closest(".tools, .leaflet-control-zoom") ? "right" : el.closest(".panel") ? "left" : "bottom",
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

// --- Text on the map ---
// A text is a point (a marker) that shows its name as text instead of a dot. In GeoJSON it is a
// Point with mapText: true and text-size / text-color / text-bold / text-halo.
// Shared by texts and name labels, so the same settings look the same.
const TEXT_WEIGHT = { bold: "600", normal: "400" };
const TEXT_HALO = "0 0 2px #fff, 0 0 2px #fff, 0 0 3px #fff, 0 0 4px #fff";
const TEXT_DEFAULTS = { color: "#1f2328", textSize: 16, bold: true, halo: true };
const TEXT_KEYS = ["mapText", "text-size", "text-color", "text-bold", "text-halo"];

// A marker for a text shape (create it with this so featureType knows it's a text).
function textMarker(latlng) {
  return L.marker(latlng, { isText: true });
}

// Markers from GeoJSON: texts or dots.
function pointToLayer(feature, latlng) {
  return feature.properties?.mapText === true ? textMarker(latlng) : L.marker(latlng);
}

function textStyleFrom(properties) {
  return {
    color: isValidColor(properties["text-color"]) ? properties["text-color"] : TEXT_DEFAULTS.color,
    textSize: clampNumber(properties["text-size"], 8, 48, TEXT_DEFAULTS.textSize),
    bold: typeof properties["text-bold"] === "boolean" ? properties["text-bold"] : TEXT_DEFAULTS.bold,
    halo: typeof properties["text-halo"] === "boolean" ? properties["text-halo"] : TEXT_DEFAULTS.halo,
  };
}

// The text as a marker icon: centred on its point, plain text (names aren't HTML), its own style.
function textIcon(record) {
  const text = document.createElement("span");
  text.className = "map-text";
  text.textContent = record.name;
  text.style.color = record.color;
  text.style.fontSize = `${record.textSize}px`;
  text.style.fontWeight = record.bold ? TEXT_WEIGHT.bold : TEXT_WEIGHT.normal;
  text.style.textShadow = record.halo ? TEXT_HALO : "none";
  return L.divIcon({ className: "map-text-anchor", html: text, iconSize: null, iconAnchor: [0, 0] });
}

function featureType(layer) {
  if (layer instanceof L.Marker) return layer.options.isText ? "Text" : "Point";
  if (layer instanceof L.Polygon) return "Area";
  return "Line";
}

// --- Shape style ---
// A record holds: color (stroke, or a point's marker), fillColor, strokeWidth, strokeOpacity,
// fillOpacity, stroke / fill (on or off; areas only have fill, and never both off).
// In GeoJSON these are simplestyle properties (stroke, stroke-width, stroke-opacity, fill,
// fill-opacity, marker-color), so other tools show the same style; off is mapStroke / mapFill false.
const STYLE_KEYS = ["color", "stroke", "stroke-width", "stroke-opacity", "fill", "fill-opacity", "marker-color", "mapStroke", "mapFill", "mapLabel", ...TEXT_KEYS];

// --- Names on the map ---
// A shape's name shows on the map when the global "Show names on map" setting is on and the shape's
// own "Name on map" is on (the default). Leaflet permanent tooltips, not clickable: areas at their
// centre, lines at their middle, points to the right of the marker.
function labelElement(text) {
  const span = document.createElement("span");
  span.textContent = text; // plain text: names aren't HTML
  return span;
}

function applyLabels() {
  records.forEach((record) => {
    const tooltip = record.layer.getTooltip();
    if (!(showLabels && record.label) || record.kind === "Text") { // a text shows itself
      if (tooltip) record.layer.unbindTooltip();
      return;
    }
    if (tooltip) {
      if (tooltip.getContent()?.textContent !== record.name) record.layer.setTooltipContent(labelElement(record.name));
      return;
    }
    const isPoint = record.kind === "Point";
    record.layer.bindTooltip(labelElement(record.name), {
      permanent: true,
      interactive: false,
      className: "shape-label",
      direction: isPoint ? "right" : "center",
      offset: isPoint ? [8, 0] : [0, 0],
    });
  });
}

// Reads a saved label style, falling back to the defaults field by field.
function readLabelStyle(saved) {
  return {
    size: clampNumber(saved?.size, 9, 24, LABEL_DEFAULTS.size),
    color: isValidColor(saved?.color) ? saved.color : LABEL_DEFAULTS.color,
    bold: typeof saved?.bold === "boolean" ? saved.bold : LABEL_DEFAULTS.bold,
    halo: typeof saved?.halo === "boolean" ? saved.halo : LABEL_DEFAULTS.halo,
  };
}

// Puts the label style into the CSS variables .shape-label uses, syncs the Settings inputs, and
// re-centres the open labels (their size changed).
function applyLabelStyle() {
  const root = document.documentElement.style;
  root.setProperty("--label-size", `${labelStyle.size}px`);
  root.setProperty("--label-color", labelStyle.color);
  root.setProperty("--label-weight", labelStyle.bold ? TEXT_WEIGHT.bold : TEXT_WEIGHT.normal);
  root.setProperty("--label-halo", labelStyle.halo ? TEXT_HALO : "none");
  elements.showLabels.checked = showLabels;
  elements.labelsSection.disabled = !showLabels; // the legend's checkbox stays usable
  setRange(elements.labelSize, elements.labelSizeValue, labelStyle.size, " px");
  elements.labelColor.value = labelStyle.color;
  elements.labelBold.checked = labelStyle.bold;
  elements.labelHalo.checked = labelStyle.halo;
  records.forEach((record) => record.layer.getTooltip()?.update());
}

// --- Measurements ---
// On the sphere, not in screen pixels, so they hold at any zoom or latitude. Lengths use Leaflet's
// map.distance (haversine); areas use the spherical-excess formula Leaflet.draw uses.
const EARTH_RADIUS = 6378137; // m

function toRadians(degrees) {
  return (degrees * Math.PI) / 180;
}

function pathLength(latlngs, closed = false) {
  let length = 0;
  for (let i = 1; i < latlngs.length; i += 1) length += map.distance(latlngs[i - 1], latlngs[i]);
  if (closed && latlngs.length > 2) length += map.distance(latlngs[latlngs.length - 1], latlngs[0]);
  return length;
}

function ringArea(ring) {
  let sum = 0;
  ring.forEach((point, i) => {
    const next = ring[(i + 1) % ring.length];
    sum += toRadians(next.lng - point.lng) * (2 + Math.sin(toRadians(point.lat)) + Math.sin(toRadians(next.lat)));
  });
  return Math.abs((sum * EARTH_RADIUS * EARTH_RADIUS) / 2);
}

// A polygon's latlngs as [polygon][ring] (ring 0 outer, the rest holes), single or multi.
function polygonRings(layer) {
  const latlngs = layer.getLatLngs();
  if (L.LineUtil.isFlat(latlngs)) return [[latlngs]];
  if (L.LineUtil.isFlat(latlngs[0])) return [latlngs];
  return latlngs;
}

function formatLength(meters) {
  if (meters >= 1000) return `${(meters / 1000).toLocaleString(undefined, { maximumFractionDigits: 2 })} km`;
  return `${meters.toLocaleString(undefined, { maximumFractionDigits: meters < 10 ? 1 : 0 })} m`;
}

function formatArea(squareMeters) {
  if (squareMeters >= 1e6) return `${(squareMeters / 1e6).toLocaleString(undefined, { maximumFractionDigits: 2 })} km²`;
  return `${squareMeters.toLocaleString(undefined, { maximumFractionDigits: 0 })} m²`;
}

// [label, value] rows for a shape: area + perimeter, length, or location.
function measurements(record) {
  const layer = record.layer;
  if (record.kind === "Point" || record.kind === "Text") {
    const { lat, lng } = layer.getLatLng();
    return [["Location", `${lat.toFixed(5)}, ${lng.toFixed(5)}`]];
  }
  if (record.kind === "Area") {
    const polygons = polygonRings(layer);
    const area = polygons.reduce((sum, rings) =>
      sum + ringArea(rings[0]) - rings.slice(1).reduce((holes, hole) => holes + ringArea(hole), 0), 0);
    const perimeter = polygons.flat().reduce((sum, ring) => sum + pathLength(ring, true), 0);
    return [["Area", formatArea(area)], ["Perimeter", formatLength(perimeter)]];
  }
  const latlngs = layer.getLatLngs();
  const lines = L.LineUtil.isFlat(latlngs) ? [latlngs] : latlngs;
  return [["Length", formatLength(lines.reduce((sum, line) => sum + pathLength(line), 0))]];
}

// Fills the Selected shape card's measurement rows (also live while the shape is reshaped or moved).
function updateMeasurements(record) {
  elements.featureMeasurements.replaceChildren(...measurements(record).flatMap(([label, value]) => {
    const term = document.createElement("dt");
    term.textContent = label;
    const detail = document.createElement("dd");
    detail.textContent = value;
    return [term, detail];
  }));
}

// After a shape's geometry changes: its label goes back to its (new) centre.
function refreshLabelPosition(record) {
  if (record.layer.getTooltip() && map.hasLayer(record.layer)) {
    record.layer.closeTooltip();
    record.layer.openTooltip();
  }
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

// Reads a style from GeoJSON properties (older saves only have `color`, used for both).
// The built-in style, and the one new shapes start with (Settings: New shapes; points use `color`).
const BUILTIN_STYLE = { color: DEFAULT_COLOR, strokeWidth: 3, strokeOpacity: 0.9, fill: true, fillColor: DEFAULT_COLOR, fillOpacity: 0.18 };
let defaultStyle = { ...BUILTIN_STYLE };

function readDefaultStyle(saved) {
  return {
    color: isValidColor(saved?.color) ? saved.color : BUILTIN_STYLE.color,
    strokeWidth: clampNumber(saved?.strokeWidth, 1, 12, BUILTIN_STYLE.strokeWidth),
    strokeOpacity: clampNumber(saved?.strokeOpacity, 0, 1, BUILTIN_STYLE.strokeOpacity),
    fill: typeof saved?.fill === "boolean" ? saved.fill : BUILTIN_STYLE.fill,
    fillColor: isValidColor(saved?.fillColor) ? saved.fillColor : BUILTIN_STYLE.fillColor,
    fillOpacity: clampNumber(saved?.fillOpacity, 0, 1, BUILTIN_STYLE.fillOpacity),
  };
}

// Reads a shape's style from its properties; anything missing comes from `base` (the built-in style
// for saved shapes, the New shapes default for drawn and imported ones).
function styleFromProperties(properties, kind, base = BUILTIN_STYLE) {
  const ownColor = [kind === "Point" ? properties["marker-color"] : properties.stroke, properties.color].find(isValidColor);
  const color = ownColor ?? base.color;
  const style = {
    color,
    fillColor: [properties.fill, properties.color].find(isValidColor) ?? (ownColor ?? base.fillColor),
    strokeWidth: clampNumber(properties["stroke-width"], 1, 12, base.strokeWidth),
    strokeOpacity: clampNumber(properties["stroke-opacity"], 0, 1, base.strokeOpacity),
    fillOpacity: clampNumber(properties["fill-opacity"], 0, 1, base.fillOpacity),
    stroke: properties.mapStroke !== false,
    fill: kind === "Area" && (properties.mapFill === undefined ? base.fill : properties.mapFill !== false),
  };
  if (kind !== "Area") style.stroke = true; // lines are only stroke; points don't use these
  if (kind === "Area" && !style.stroke && !style.fill) style.stroke = true; // never invisible
  return style;
}

function styleProperties(record) {
  if (record.kind === "Text") {
    return {
      mapText: true,
      "text-size": record.textSize,
      "text-color": record.color,
      "text-bold": record.bold,
      "text-halo": record.halo,
    };
  }
  const label = record.label ? {} : { mapLabel: false }; // its name on the map (see applyLabels)
  if (record.kind === "Point") return { "marker-color": record.color, ...label };
  const properties = {
    stroke: record.color,
    "stroke-width": record.strokeWidth,
    "stroke-opacity": record.strokeOpacity,
  };
  if (record.kind === "Area") {
    properties.fill = record.fillColor;
    properties["fill-opacity"] = record.fillOpacity;
    if (!record.fill) properties.mapFill = false;
  }
  if (!record.stroke) properties.mapStroke = false;
  return { ...properties, ...label };
}

// --- Selection outline ---
// A dashed line a little outside the selected path, following its shape, so its own stroke and fill
// stay as they are. It is a wide dashed copy of the path, masked so only a thin band just outside
// the shape's edge shows (a mask path covers the shape: its stroke plus a gap, and an area's inside).
// A MutationObserver keeps both copies on the path's `d` (zoom, pan, move, vertex edits).
const SVG_NS = "http://www.w3.org/2000/svg";
const OUTLINE_GAP = 3; // px between the shape's edge and the outline
const OUTLINE_WIDTH = 2;
let selectionOutlines = []; // { observer, nodes } per outlined shape

function clearSelectionOutline() {
  selectionOutlines.forEach(({ observer, nodes }) => {
    observer.disconnect();
    nodes.forEach((node) => node.remove());
  });
  selectionOutlines = [];
}

function svgElement(name, attributes) {
  const element = document.createElementNS(SVG_NS, name);
  Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, String(value)));
  return element;
}

// Every selected path gets its outline (points / texts: CSS on the marker).
function refreshSelectionOutline() {
  clearSelectionOutline();
  selectedRecords().forEach(outlinePath);
}

function outlinePath(record, index) {
  if (record.layer instanceof L.Marker || !map.hasLayer(record.layer)) return;
  const path = record.layer.getElement();
  if (!path?.ownerSVGElement) return;

  const covered = (record.stroke ? record.strokeWidth : 0) + 2 * OUTLINE_GAP;
  const far = { x: -1e6, y: -1e6, width: 2e6, height: 2e6 };
  const hole = svgElement("path", {
    fill: record.kind === "Area" ? "black" : "none",
    stroke: "black",
    "stroke-width": covered,
    "stroke-linejoin": "round",
    "stroke-linecap": "round",
  });
  const maskId = `selection-outline-mask-${index}`;
  const mask = svgElement("mask", { id: maskId, maskUnits: "userSpaceOnUse", ...far });
  mask.append(svgElement("rect", { ...far, fill: "white" }), hole);
  const defs = svgElement("defs", {});
  defs.append(mask);
  const outline = svgElement("path", {
    class: "selection-outline",
    fill: "none",
    "stroke-width": covered + 2 * OUTLINE_WIDTH,
    "stroke-dasharray": "6 5",
    "stroke-linejoin": "round",
    "stroke-linecap": "butt", // round caps on this wide stroke would fill the gaps
    mask: `url(#${maskId})`,
  });

  const sync = () => {
    const d = path.getAttribute("d") || "";
    hole.setAttribute("d", d);
    outline.setAttribute("d", d);
  };
  sync();
  path.ownerSVGElement.append(defs);
  path.parentNode.append(outline); // after every shape: on top
  const observer = new MutationObserver(sync);
  observer.observe(path, { attributes: true, attributeFilter: ["d"] });
  selectionOutlines.push({ observer, nodes: [defs, outline] });
}

// --- Easier line selection ---
// A line is only as clickable as its stroke, so each line gets an invisible, wider path on top of it
// (at least LINE_HIT_WIDTH px). It is one of the line's Leaflet interactive targets, so clicks,
// hover and Move-mode drags on it act on the line. A MutationObserver keeps it on the line's `d`;
// applyDrawOrder keeps it right after the line, so it never covers shapes drawn above.
const LINE_HIT_WIDTH = 14;

function lineHitWidth(record) {
  return Math.max(LINE_HIT_WIDTH, record.strokeWidth + 8);
}

function attachLineHitArea(record) {
  const layer = record.layer;
  const detach = () => {
    const area = layer._hitArea;
    if (!area) return;
    area.observer.disconnect();
    layer.removeInteractiveTarget(area.hit);
    area.hit.remove();
    layer._hitArea = null;
  };
  const attach = () => {
    detach();
    const path = layer.getElement();
    if (!path) return;
    const hit = svgElement("path", {
      class: "line-hit-area leaflet-interactive", // leaflet-interactive: Leaflet's CSS lets it take the pointer
      fill: "none",
      stroke: "transparent",
      "stroke-width": lineHitWidth(record),
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      d: path.getAttribute("d") || "",
    });
    path.after(hit);
    layer.addInteractiveTarget(hit);
    // Move mode: Geoman starts a drag from a mousedown on the line's own element, so pass ours on
    // (only then: otherwise Leaflet would see every mousedown twice).
    const forward = (event) => {
      if (!layer.pm?.layerDragEnabled()) return;
      const Copy = event instanceof TouchEvent ? TouchEvent : MouseEvent;
      path.dispatchEvent(new Copy(event.type, event));
    };
    hit.addEventListener("mousedown", forward);
    hit.addEventListener("touchstart", forward, { passive: true });
    const observer = new MutationObserver(() => hit.setAttribute("d", path.getAttribute("d") || ""));
    observer.observe(path, { attributes: true, attributeFilter: ["d"] });
    layer._hitArea = { hit, observer };
  };
  layer.on("add", attach);
  layer.on("remove", detach);
  if (map.hasLayer(layer)) attach();
}

function applyStyle(record) {
  if (record.kind === "Text") {
    record.layer.setIcon(textIcon(record));
  } else if (record.layer instanceof L.Marker) {
    record.layer.setIcon(markerIcon(record.color));
  } else {
    record.layer.setStyle({
      stroke: record.stroke,
      color: record.color,
      opacity: record.strokeOpacity,
      weight: record.strokeWidth,
      fill: record.kind === "Area" && record.fill,
      fillColor: record.fillColor,
      fillOpacity: record.fillOpacity,
    });
    record.layer._hitArea?.hit.setAttribute("stroke-width", lineHitWidth(record)); // follows the width
  }
  if (selectedIds.has(record.id)) record.layer.getElement()?.classList.add("is-selected-shape");
}

function setRange(input, output, value, suffix) {
  input.value = String(value);
  output.textContent = `${value}${suffix}`;
}

// Fills the Selected shape card's style controls. Points: one colour. Lines: stroke only (always on).
// Areas: stroke and fill, each switchable, but not both off (its checkbox is disabled).
// Settings: New shapes. Fills its inputs from `defaultStyle`; Copy selected needs a selected shape.
function syncDefaultInputs() {
  elements.defaultColor.value = defaultStyle.color;
  setRange(elements.defaultStrokeWidth, elements.defaultStrokeWidthValue, defaultStyle.strokeWidth, " px");
  setRange(elements.defaultStrokeOpacity, elements.defaultStrokeOpacityValue, Math.round(defaultStyle.strokeOpacity * 100), "%");
  elements.defaultFill.checked = defaultStyle.fill;
  elements.defaultFillColor.value = defaultStyle.fillColor;
  setRange(elements.defaultFillOpacity, elements.defaultFillOpacityValue, Math.round(defaultStyle.fillOpacity * 100), "%");
  elements.defaultFromSelected.disabled = !records.has(selectedId);
}

// Copy selected: a point gives its colour; a line its stroke; an area its stroke and fill.
function defaultStyleFrom(record) {
  if (record.kind === "Point" || record.kind === "Text") return { ...defaultStyle, color: record.color };
  const stroke = { color: record.color, strokeWidth: record.strokeWidth, strokeOpacity: record.strokeOpacity };
  if (record.kind === "Line") return { ...defaultStyle, ...stroke };
  return { ...stroke, fill: record.fill, fillColor: record.fillColor, fillOpacity: record.fillOpacity };
}

// `record` gives the values (the last clicked); `chosen` (all selected) decides which controls show:
// only what they all have. All texts: the Text section. Lines and areas: Stroke (and Fill if all are
// areas). Any other mix: one Color (a point's marker, a text's colour, a line's / area's stroke).
function updateStyleInputs(record, chosen = [record]) {
  const kinds = new Set(chosen.map((other) => other.kind));
  const only = (...allowed) => [...kinds].every((kind) => allowed.includes(kind));
  const allText = only("Text");
  const allPaths = only("Line", "Area");
  const allAreas = only("Area");
  elements.pointColorRow.hidden = allText || allPaths;
  elements.strokeSection.hidden = !allPaths;
  elements.fillSection.hidden = !allAreas;
  elements.textSection.hidden = !allText;
  elements.featureNameLabel.textContent = record.kind === "Text" ? "Text" : "Name";
  elements.featureLabelRow.hidden = allText; // a text always shows itself
  elements.featurePointColor.value = record.color;
  if (allText) {
    elements.textColor.value = record.color;
    setRange(elements.textSize, elements.textSizeValue, record.textSize, " px");
    elements.textBold.checked = record.bold;
    elements.textHalo.checked = record.halo;
    return;
  }
  if (!allPaths) return;

  elements.featureColor.value = record.color;
  elements.featureStroke.hidden = !allAreas;
  elements.strokeFromFill.hidden = !allAreas; // only areas have a fill to copy from
  elements.featureStroke.checked = record.stroke;
  elements.featureStroke.disabled = allAreas && !record.fill;
  elements.strokeSection.disabled = !record.stroke; // keeps the legend's checkbox usable
  setRange(elements.featureStrokeWidth, elements.featureStrokeWidthValue, record.strokeWidth, " px");
  setRange(elements.featureStrokeOpacity, elements.featureStrokeOpacityValue, Math.round(record.strokeOpacity * 100), "%");

  if (!allAreas) return;
  elements.featureFill.checked = record.fill;
  elements.featureFill.disabled = !record.stroke;
  elements.fillSection.disabled = !record.fill;
  elements.featureFillColor.value = record.fillColor;
  setRange(elements.featureFillOpacity, elements.featureFillOpacityValue, Math.round(record.fillOpacity * 100), "%");
}

// The colour the list icon shows: the stroke, or the fill when the stroke is off.
function displayColor(record) {
  return record.kind === "Area" && !record.stroke ? record.fillColor : record.color;
}

function updateFeatureProperties(record) {
  record.layer.feature = {
    type: "Feature",
    properties: {
      ...record.properties,
      id: record.id,
      name: record.name,
      ...styleProperties(record),
      ...(record.styleId ? { mapStyle: record.styleId } : {}), // its named style (see Named styles)
      kind: record.kind,
    },
  };
}

// --- Named styles ---
// A named style (Road, Building…) is a full stroke and fill style under a name, for any kind of
// shape. Shapes link to it (record.styleId, saved as mapStyle): linking applies it, and changing the
// style restyles every shape using it. Each kind takes what it has: an area stroke and fill, a line
// the stroke, a point or text the stroke colour. A shape's own changes keep the link; the card then
// shows it differs (Update style / Reset). Saved with the map, undoable.
// In memory a style has kind "Area" so the style controls and pasteStyleOnto treat it as a full
// style; it isn't saved (stylesState).
const STYLE_FIELDS = ["color", "fillColor", "strokeWidth", "strokeOpacity", "fillOpacity", "stroke", "fill", "textSize", "bold", "halo"];
const NAMED_STYLE_FIELDS = ["color", "strokeWidth", "strokeOpacity", "stroke", "fillColor", "fillOpacity", "fill"];
let namedStyles = []; // { id, name, kind: "Area", ...NAMED_STYLE_FIELDS }, in list order
let lastStyleClick = { id: null, time: 0 }; // for double-click rename in the Styles card

// A shape's style, as copy style and named styles keep it.
function styleOf(record) {
  return { kind: record.kind, ...Object.fromEntries(STYLE_FIELDS.map((key) => [key, record[key]])) };
}

function findStyle(id) {
  return namedStyles.find((style) => style.id === id);
}

function readNamedStyles(saved) {
  if (!Array.isArray(saved)) return [];
  const styles = [];
  saved.forEach((style) => {
    if (typeof style?.id !== "string" || typeof style.name !== "string") return;
    if (styles.some((other) => other.id === style.id)) return;
    const read = {
      id: style.id,
      name: style.name.trim().slice(0, 40) || "Style",
      kind: "Area",
      color: isValidColor(style.color) ? style.color : BUILTIN_STYLE.color,
      fillColor: isValidColor(style.fillColor) ? style.fillColor : BUILTIN_STYLE.fillColor,
      strokeWidth: clampNumber(style.strokeWidth, 1, 12, BUILTIN_STYLE.strokeWidth),
      strokeOpacity: clampNumber(style.strokeOpacity, 0, 1, BUILTIN_STYLE.strokeOpacity),
      fillOpacity: clampNumber(style.fillOpacity, 0, 1, BUILTIN_STYLE.fillOpacity),
      stroke: style.stroke !== false,
      fill: style.fill !== false,
    };
    if (!read.stroke && !read.fill) read.stroke = true; // never invisible
    styles.push(read);
  });
  return styles;
}

// The styles as saved (without the in-memory kind).
function stylesState() {
  return namedStyles.map((style) => ({
    id: style.id,
    name: style.name,
    ...Object.fromEntries(NAMED_STYLE_FIELDS.map((key) => [key, style[key]])),
  }));
}

// Whether a shape looks as its style would make it (what applying the style would change).
function matchesStyle(record, style) {
  const applied = { ...record };
  pasteStyleOnto(applied, style);
  return STYLE_FIELDS.every((key) => applied[key] === record[key]);
}

function nextStyleName() {
  const numbers = namedStyles.map((style) => Number(style.name.match(/^Style (\d+)$/)?.[1]) || 0);
  return `Style ${Math.max(0, ...numbers) + 1}`;
}

// After a style changed (`before`: its settings before): the shapes using it take the settings that
// changed, as their kind has them. Their other settings stay, including their own changes.
function restyleShapes(style, before) {
  const changed = NAMED_STYLE_FIELDS.filter((key) => before[key] !== style[key]);
  if (changed.length === 0) return;
  records.forEach((record) => {
    if (record.styleId !== style.id) return;
    const applied = { ...record };
    pasteStyleOnto(applied, style);
    changed.forEach((key) => { record[key] = applied[key]; });
    if (isArea(record) && !record.stroke && !record.fill) record.stroke = true; // never invisible
    applyStyle(record);
    updateFeatureProperties(record);
  });
}

// New style from the last clicked shape (what it has; the rest from the New shapes style);
// every selected shape uses it. Named right away.
function addStyle() {
  const record = records.get(selectedId);
  if (!record) return;
  const style = { id: createId(), name: nextStyleName(), kind: "Area", ...readDefaultStyle(defaultStyle), stroke: true };
  pasteStyleOnto(style, styleOf(record));
  namedStyles.push(style);
  renamingStyleId = style.id;
  applyToSelection((other) => {
    other.styleId = style.id;
    pasteStyleOnto(other, style);
  }); // renders and saves
}

// Links the selected shapes to a style (applying it), or unlinks them (null: they keep their look).
function setSelectionStyle(styleId) {
  const style = findStyle(styleId);
  applyToSelection((record) => {
    record.styleId = style ? style.id : null;
    if (style) pasteStyleOnto(record, style);
  });
}

// Update style: the style takes the shape's settings (what its kind has; e.g. a line leaves the
// fill as it is); the other shapes using it take what changed.
function updateStyleFrom(record) {
  const style = findStyle(record.styleId);
  if (!style) return;
  const before = { ...style };
  pasteStyleOnto(style, styleOf(record));
  restyleShapes(style, before);
  renderFeatureList();
  saveProject();
}

// Reset: the selected shapes go back to their styles.
function resetToStyle() {
  applyToSelection((record) => {
    const style = findStyle(record.styleId);
    if (!style) return false;
    pasteStyleOnto(record, style);
    return undefined;
  });
}

// Deleting a style unlinks its shapes; they keep their look.
function deleteStyle(id) {
  namedStyles = namedStyles.filter((style) => style.id !== id);
  if (selectedStyleId === id) selectedStyleId = null;
  records.forEach((record) => {
    if (record.styleId !== id) return;
    record.styleId = null;
    updateFeatureProperties(record);
  });
  renderFeatureList();
  saveProject();
}

function finishStyleRename(style, input, cancel) {
  if (renamingStyleId !== style.id) return;
  renamingStyleId = null;
  if (!cancel) style.name = input.value.trim().slice(0, 40) || style.name;
  renderFeatureList();
  saveProject();
}

// Click a style: edit it. The Selected shape card shows its name and settings; every change
// restyles the shapes using it (see applyToSelection).
function selectStyle(id) {
  selectFeature(null);
  selectedStyleId = findStyle(id) ? id : null;
  renderFeatureList();
}

// Select its shapes (button in the style's card): the shown ones using it.
function selectStyleShapes(id) {
  const shapes = orderedShapes().filter((record) => record.styleId === id && !record.hidden && containerVisible(record));
  selectFeature(null);
  shapes.forEach((record) => selectedIds.add(record.id));
  selectedId = shapes.at(-1)?.id ?? null;
  syncSelectionClasses();
  renderFeatureList();
}

// Changes a control's tooltip text (the card's header buttons serve shapes and styles).
function setTip(el, text) {
  el.setAttribute("aria-label", text.replace(/\s*\([^()]*\)$/, ""));
  if (el._tippy) {
    el._tipText = text;
    el._tippy.setContent(tooltipContent(text));
  } else {
    el.title = text;
  }
}


function renderStyleItem(style, used) {
  const row = document.createElement("div");
  row.className = "layer style-item";
  row.classList.toggle("is-selected", style.id === selectedStyleId);
  row.classList.toggle("is-used", used.has(style.id));
  const inner = document.createElement("div");
  inner.className = "layer-row";
  inner.title = "Click to edit the style, double-click the name to rename";
  // A double-click is detected by hand: the first click re-renders the list (it selects shapes),
  // so the second click lands on a new row and the browser's dblclick never fires.
  inner.addEventListener("click", (event) => {
    const now = performance.now();
    const onName = event.target.classList?.contains("layer-name");
    if (onName && lastStyleClick.id === style.id && now - lastStyleClick.time < 500) {
      lastStyleClick = { id: null, time: 0 };
      renamingStyleId = style.id;
      renderFeatureList();
      return;
    }
    lastStyleClick = { id: style.id, time: now };
    selectStyle(style.id);
  });

  const icon = document.createElement("span");
  icon.className = "layer-icon";
  const swatch = document.createElement("span");
  swatch.className = "style-swatch";
  if (style.stroke) swatch.style.borderColor = style.color;
  if (style.fill) swatch.style.background = `color-mix(in srgb, ${style.fillColor} ${Math.round(style.fillOpacity * 100)}%, transparent)`;
  icon.append(swatch);

  let name;
  if (renamingStyleId === style.id) {
    name = document.createElement("input");
    name.className = "layer-name-input";
    name.type = "text";
    name.maxLength = 40;
    name.value = style.name;
    name.setAttribute("aria-label", "Style name");
    name.addEventListener("click", (event) => event.stopPropagation());
    name.addEventListener("keydown", (event) => {
      if (event.key === "Enter") finishStyleRename(style, name, false);
      if (event.key === "Escape") finishStyleRename(style, name, true);
    });
    name.addEventListener("blur", () => finishStyleRename(style, name, false));
  } else {
    name = document.createElement("span");
    name.className = "layer-name";
    name.textContent = style.name;
  }

  const count = document.createElement("span");
  count.className = "count";
  count.textContent = String([...records.values()].filter((record) => record.styleId === style.id).length);

  const remove = iconButton("layer-action danger", "Delete style (its shapes keep their look)", ICONS.trash, () => deleteStyle(style.id));
  inner.append(icon, name, count, remove);
  row.append(inner);
  return row;
}

function renderStyleList() {
  elements.styleList.querySelectorAll("*").forEach((el) => el._tippy?.destroy());
  const used = new Set(selectedRecords().map((record) => record.styleId).filter(Boolean));
  elements.styleList.replaceChildren(...namedStyles.map((style) => renderStyleItem(style, used)));
  if (namedStyles.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.innerHTML = "<span>Select a shape and press + to save its style under a name (e.g. Road). Shapes using a style change with it.</span>";
    elements.styleList.append(empty);
  }
  initTooltips(elements.styleList);
  const input = elements.styleList.querySelector(".layer-name-input");
  if (input) {
    input.focus();
    input.select();
  }
}

// The Style dropdown and the "differs" row.
function updateStyleControls(record, chosen) {
  const styleIds = new Set(chosen.map((other) => other.styleId ?? ""));
  elements.featureStyle.replaceChildren(
    ...(styleIds.size > 1 ? [new Option("Mixed", "__mixed")] : []),
    new Option("None", ""),
    ...namedStyles.map((style) => new Option(style.name, style.id)),
  );
  elements.featureStyle.value = styleIds.size > 1 ? "__mixed" : record.styleId ?? "";
  if (styleIds.size > 1) elements.featureStyle.options[0].disabled = true;

  const differing = chosen.filter((other) => {
    const style = findStyle(other.styleId);
    return style && !matchesStyle(other, style);
  });
  elements.styleModified.hidden = differing.length === 0;
  if (differing.length === 0) return;
  const single = chosen.length === 1;
  elements.styleModifiedText.textContent = single
    ? `Differs from "${findStyle(record.styleId).name}"`
    : `${differing.length} of ${chosen.length} differ from their style`;
  elements.updateStyleButton.hidden = !single; // a style is updated from one shape
}

function setStatus(message) {
  elements.saveStatus.textContent = message;
}

function setBasemap(name) {
  if (name === activeBasemap) return;
  map.removeLayer(basemaps[activeBasemap]);
  activeBasemap = name;
  if (basemapVisible) basemaps[activeBasemap].addTo(map);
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

// All shapes in list order (top first). A shape in a layer carries the layer's name as `mapLayer`
// (not `layer`, which OSM data uses for bridge / tunnel levels); the saved project also keeps the
// layer's id (null for a shape outside layers).
function getGeoJSON(forStorage = false) {
  return {
    type: "FeatureCollection",
    features: orderedShapes().map((record) => {
      const userLayer = findLayer(record.layerId);
      const feature = record.layer.toGeoJSON();
      feature.properties = { ...feature.properties };
      if (userLayer) feature.properties.mapLayer = userLayer.name;
      if (forStorage) {
        feature.properties.layerId = userLayer ? userLayer.id : null;
        if (record.hidden) feature.properties.mapHidden = true;
      }
      return feature;
    }),
  };
}

// Saves the map. `isEdit` false is for view changes (pan, zoom, Map / Background), which aren't
// undo steps.
// Everything about the map: what's saved in the browser, and what an exported map file holds
// (loadProject reads it back).
function projectState() {
  const center = map.getCenter();
  return {
    version: 2,
    basemap: activeBasemap,
    basemapVisible,
    basemapOpacity,
    backgroundColor,
    showLabels,
    labelStyle,
    defaultStyle,
    center: [center.lat, center.lng],
    zoom: map.getZoom(),
    layers: userLayers.map(({ id, name, visible, collapsed }) => ({ id, name, visible, collapsed })),
    root: rootOrder,
    styles: stylesState(),
    activeLayer: activeLayerId,
    features: getGeoJSON(true),
  };
}

// A save waits 250 ms (to batch a burst of changes); leaving or reloading the page saves at once,
// or the last change would be lost.
let pendingSave = null;
window.addEventListener("pagehide", () => pendingSave?.());

function saveProject(isEdit = true) {
  restoreFailed = false; // an edit: the user has moved on from the unreadable map (it's backed up)
  if (isEdit) scheduleHistory();
  window.clearTimeout(saveTimer);
  pendingSave = () => {
    window.clearTimeout(saveTimer);
    pendingSave = null;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(projectState()));
      setStatus("");
    } catch (error) {
      console.error("Could not save the map locally.", error);
      setStatus("Could not save locally. Export your shapes to avoid losing changes.");
    }
  };
  saveTimer = window.setTimeout(pendingSave, 250);
}

// --- Undo / redo ---
// Snapshots of the shapes and layers (not the view, selection, active layer, collapsed layers, or
// Map / Background), taken shortly after edits settle, so a slider drag or a burst of typing is one
// step. `history[historyIndex]` is the current state.
const HISTORY_LIMIT = 100;
const HISTORY_DELAY = 400; // ms
let history = [];
let historyIndex = -1;
let historyTimer;
let historyPending = false; // an edit not yet recorded

function modelSnapshot() {
  return JSON.stringify({
    layers: userLayers.map(({ id, name, visible }) => ({ id, name, visible })),
    root: rootOrder,
    styles: stylesState(),
    features: getGeoJSON(true),
  });
}

// The history starts over from the current state (after loading the map).
// An entry is { snapshot } (shapes and layers); a Clear map step also has
// settings: { before, after }, applied when undoing / redoing across it.
function resetHistory() {
  window.clearTimeout(historyTimer);
  historyPending = false;
  history = [{ snapshot: modelSnapshot() }];
  historyIndex = 0;
  updateHistoryButtons();
}

function scheduleHistory() {
  historyPending = true;
  window.clearTimeout(historyTimer);
  historyTimer = window.setTimeout(captureHistory, HISTORY_DELAY);
}

// Records the current state as a new step if it changed; a new step drops the redo steps.
function captureHistory() {
  window.clearTimeout(historyTimer);
  historyPending = false;
  const snapshot = modelSnapshot();
  if (snapshot === history[historyIndex].snapshot) return;
  pushHistory({ snapshot });
}

function pushHistory(entry) {
  history = history.slice(0, historyIndex + 1);
  history.push(entry);
  if (history.length > HISTORY_LIMIT) history.shift();
  historyIndex = history.length - 1;
  updateHistoryButtons();
}

function stepHistory(direction) {
  // An edit still waiting to be recorded comes first. Only then: a restored state's snapshot can
  // differ in form from the one it came from, and would be taken for an edit.
  if (historyPending) captureHistory();
  const target = historyIndex + direction;
  if (target < 0 || target >= history.length) return;
  if (interactionMode === null) setInteractionMode("select"); // stop drawing
  // Undoing a Clear map brings its settings back; redoing it resets them again.
  const step = direction < 0 ? history[historyIndex] : history[target];
  const side = direction < 0 ? "before" : "after";
  historyIndex = target;
  restoreSnapshot(history[historyIndex].snapshot);
  if (step.settings) applySettings(step.settings[side]);
  if (step.view) map.setView(step.view[side].center, step.view[side].zoom, { animate: false });
  updateHistoryButtons();
}

const undo = () => stepHistory(-1);
const redo = () => stepHistory(1);

// Puts the shapes and layers back as in a snapshot; keeps the selection (if the shape still
// exists), the active layer and which layers are collapsed.
function restoreSnapshot(json) {
  const state = JSON.parse(json);
  const collapsed = new Map(userLayers.map((userLayer) => [userLayer.id, userLayer.collapsed]));
  loadShapes(state.layers, state.features, state.root, activeLayerId, state.styles);
  userLayers.forEach((userLayer) => { userLayer.collapsed = collapsed.get(userLayer.id) ?? false; });
  pruneSelection(); // the selected shapes that still exist stay selected
  syncSelectionClasses();
  renderFeatureList();
  saveProject(false); // saved, but not a new undo step
}

function updateHistoryButtons() {
  elements.undoButton.disabled = historyIndex <= 0;
  elements.redoButton.disabled = historyIndex >= history.length - 1;
}

// --- Layers ---

const ICONS = {
  eye: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>',
  eyeOff: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /><path d="m4 4 16 16" /></svg>',
  trash: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4.5h6V7M6 7l1 13h10l1-13M10 11v5M14 11v5" /></svg>',
  map: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3V6Z" /><path d="M9 3v15m6-12v15" /></svg>',
  // The paint (lower half of the bucket, and the drop) is filled with the colour.
  bucket: '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="layer-swatch" stroke="none" d="M2 13h15l-6.6 6.6c-.8.8-2 .8-2.8 0l-5.2-5.2A2 2 0 0 1 2 13Z" /><path class="layer-swatch" d="M22 20a2 2 0 1 1-4 0c0-1.6 1.7-2.4 2-4 .3 1.6 2 2.4 2 4Z" /><path d="m19 11-8-8-8.6 8.6a2 2 0 0 0 0 2.8l5.2 5.2c.8.8 2 .8 2.8 0L19 11Z" /><path d="m5 2 5 5M2 13h15" /></svg>',
};

// The background map (tiles) as a toggleable row under the layers; it stays below all shapes.
function setBasemapVisible(visible) {
  if (basemapVisible === visible) return;
  basemapVisible = visible;
  if (visible) basemaps[activeBasemap].addTo(map);
  else map.removeLayer(basemaps[activeBasemap]);
  renderFeatureList();
  saveView();
}

// Applied to both backgrounds, so switching keeps it.
function setBasemapOpacity(opacity) {
  basemapOpacity = Math.min(1, Math.max(0, opacity));
  Object.values(basemaps).forEach((tiles) => tiles.setOpacity(basemapOpacity));
}

// The colour behind the map tiles (seen where the map is see-through or hidden).
function setBackgroundColor(color) {
  backgroundColor = isValidColor(color) ? color : DEFAULT_BACKGROUND;
  document.getElementById("map").style.background = backgroundColor;
}

// Selects the Map or Background row ("map" / "background"); its card shows instead of a shape's.
function selectBase(kind) {
  selectFeature(null);
  baseSelection = kind;
  renderFeatureList();
}

function layerSpacer() {
  const spacer = document.createElement("span"); // stands in for a missing button, keeping columns in line
  spacer.className = "layer-spacer";
  return spacer;
}

// A fixed row under the user layers: icon, name (and detail), then the eye / delete columns.
function baseRow(kind, icon, label, detailText, visibility) {
  const section = document.createElement("div");
  section.className = "layer base-layer";
  section.classList.toggle("is-selected", baseSelection === kind);

  const row = document.createElement("div");
  row.className = "layer-row";
  row.addEventListener("click", () => selectBase(kind));

  const name = document.createElement("span");
  name.className = "layer-name";
  name.textContent = label;
  if (detailText) {
    const detail = document.createElement("span");
    detail.className = "layer-detail";
    detail.textContent = detailText;
    name.append(" ", detail);
  }

  row.append(icon, name, visibility ?? layerSpacer(), layerSpacer());
  section.append(row);
  return section;
}

function renderBaseLayers() {
  const mapIcon = document.createElement("span");
  mapIcon.className = "layer-icon";
  mapIcon.innerHTML = ICONS.map;
  const mapVisibility = iconButton(
    "layer-action",
    basemapVisible ? "Hide map" : "Show map",
    basemapVisible ? ICONS.eye : ICONS.eyeOff,
    () => setBasemapVisible(!basemapVisible),
  );
  const mapRow = baseRow("map", mapIcon, "Map", activeBasemap === "satellite" ? "Satellite" : "Streets", mapVisibility);
  mapRow.classList.toggle("is-hidden", !basemapVisible);

  // A paint bucket whose drop shows the colour.
  const bucket = document.createElement("span");
  bucket.className = "layer-icon";
  bucket.innerHTML = ICONS.bucket;
  bucket.querySelectorAll(".layer-swatch").forEach((paint) => { paint.style.fill = backgroundColor; });
  const backgroundRow = baseRow("background", bucket, "Background", "", null); // nothing behind it to show

  return [mapRow, backgroundRow];
}

function findLayer(id) {
  return userLayers.find((userLayer) => userLayer.id === id);
}

function activeLayer() {
  return findLayer(activeLayerId) ?? userLayers[0];
}

// A layer's shapes, top first (their order in `records`).
function layerShapes(layerId) {
  return Array.from(records.values()).filter((record) => record.layerId === layerId);
}

// Every shape in list order: the top level (rootOrder), with each layer's shapes in its place.
function orderedShapes() {
  return rootOrder.flatMap((entry) => {
    if (entry.kind === "layer") return layerShapes(entry.id);
    return records.has(entry.id) ? [records.get(entry.id)] : [];
  });
}

// The Leaflet group a shape belongs in, and whether its container is shown.
function containerGroup(record) {
  return record.layerId ? findLayer(record.layerId)?.group : looseGroup;
}

function containerVisible(record) {
  return record.layerId ? findLayer(record.layerId)?.visible === true : true;
}

function rootIndex(kind, id) {
  return rootOrder.findIndex((entry) => entry.kind === kind && entry.id === id);
}

function removeFromRoot(kind, id) {
  rootOrder = rootOrder.filter((entry) => !(entry.kind === kind && entry.id === id));
}

function createLayer(name, { id = createId(), visible = true, collapsed = false } = {}) {
  const userLayer = { id, name, visible, collapsed, group: L.featureGroup() };
  if (visible) userLayer.group.addTo(map);
  userLayers.push(userLayer);
  rootOrder.push({ kind: "layer", id });
  return userLayer;
}

function nextLayerName() {
  const numbers = userLayers.map((userLayer) => Number(userLayer.name.match(/^Layer (\d+)$/)?.[1]) || 0);
  return `Layer ${Math.max(0, ...numbers) + 1}`;
}

function setActiveLayer(id) {
  const userLayer = findLayer(id);
  if (!userLayer) return;
  activeLayerId = id;
  map.pm.setGlobalOptions({ layerGroup: userLayer.group }); // Geoman adds drawn shapes here
  // Classes only, no re-render: a re-render between the clicks of a double-click (rename) would
  // swallow the double-click.
  elements.featureList.querySelectorAll(".layer").forEach((section) => {
    section.classList.toggle("is-active", section.dataset.layerId === id);
  });
}

function applyInteractionMode(leafletLayer) {
  if (interactionMode === "edit") leafletLayer.pm.enable();
  if (interactionMode === "move") leafletLayer.pm.enableLayerDrag();
}

function setLayerVisible(id, visible) {
  const userLayer = findLayer(id);
  if (!userLayer || userLayer.visible === visible) return;
  userLayer.visible = visible;
  if (visible) {
    userLayer.group.addTo(map);
    userLayer.group.eachLayer(applyInteractionMode);
  } else {
    map.removeLayer(userLayer.group);
    layerShapes(id).forEach((record) => deselect(record.id));
  }
  renderFeatureList();
  saveProject();
}

function addLayer() {
  const userLayer = createLayer(nextLayerName());
  renamingLayerId = userLayer.id; // name it right away
  renderFeatureList();
  setActiveLayer(userLayer.id);
  saveProject();
}

function deleteLayer(id) {
  const index = userLayers.findIndex((userLayer) => userLayer.id === id);
  if (index < 0 || userLayers.length === 1) return;
  const userLayer = userLayers[index];
  const shapes = layerShapes(id);
  if (shapes.length > 0 &&
    !window.confirm(`Delete layer "${userLayer.name}" and its ${shapes.length} shape${shapes.length === 1 ? "" : "s"}?`)) {
    return;
  }
  shapes.forEach((record) => {
    deselect(record.id);
    records.delete(record.id);
  });
  map.removeLayer(userLayer.group);
  userLayers.splice(index, 1);
  removeFromRoot("layer", id);
  renderFeatureList();
  if (activeLayerId === id) setActiveLayer(userLayers[Math.min(index, userLayers.length - 1)].id);
  saveProject();
}

// List order is drawing order: the top of the list is in front. Inside a layer, `records` keeps the
// order (a layer's shapes are its records in Map order); at the top level, `rootOrder` does.
// `index` is the position in that list without the shape itself (0 = top).
function placeRecord(record, layerId, index) {
  removeFromRoot("shape", record.id);
  if (!layerId) {
    rootOrder.splice(Math.max(0, Math.min(index, rootOrder.length)), 0, { kind: "shape", id: record.id });
    return;
  }
  const others = layerShapes(layerId).filter((other) => other !== record);
  const entries = Array.from(records.values()).filter((other) => other !== record);
  const anchor = others[index]; // goes before this one
  let at = anchor ? entries.indexOf(anchor) : entries.indexOf(others[others.length - 1]) + 1;
  if (!anchor && others.length === 0) at = entries.length;
  entries.splice(at, 0, record);
  records.clear();
  entries.forEach((entry) => records.set(entry.id, entry));
}

// Puts the shapes' SVG / marker stacking in list order (bottom of the list first, so the top ends in front).
function applyDrawOrder() {
  let rank = 0;
  [...orderedShapes()].reverse().forEach((record) => {
    rank += 1;
    if (record.layer instanceof L.Marker) record.layer.setZIndexOffset(rank * 10000);
    else if (map.hasLayer(record.layer)) {
      record.layer.bringToFront();
      const hit = record.layer._hitArea?.hit;
      if (hit) record.layer.getElement()?.after(hit); // a line's click area stays with it
    }
  });
}

// Moves a shape to a position (`index` in the target list; 0 = top) in a layer, or out of layers
// (`layerId` null: the top level).
function moveFeatureToLayer(featureId, layerId, index = 0) {
  const record = records.get(featureId);
  const target = layerId ? findLayer(layerId) : null;
  if (!record || (layerId && !target)) return;
  if (record.layerId !== (layerId || null)) {
    containerGroup(record)?.removeLayer(record.layer);
    record.layerId = layerId || null;
    if (!record.hidden) containerGroup(record).addLayer(record.layer);
    if (target && !target.visible) setLayerVisible(layerId, true); // show where it went
    if (!record.hidden) applyInteractionMode(record.layer);
    if (selectedIds.has(record.id)) record.layer.getElement()?.classList.add("is-selected-shape");
  }
  placeRecord(record, record.layerId, index);
  renderFeatureList();
  saveProject();
}

// A hidden shape stays in the list but is taken out of its layer's (or the loose) group: off the map.
function setFeatureVisible(id, visible) {
  const record = records.get(id);
  if (!record || record.hidden === !visible) return;
  record.hidden = !visible;
  if (visible) {
    containerGroup(record)?.addLayer(record.layer);
    if (containerVisible(record)) applyInteractionMode(record.layer);
  } else {
    deselect(id);
    containerGroup(record)?.removeLayer(record.layer);
  }
  renderFeatureList();
  saveProject();
}

function finishRename(userLayer, input, cancel) {
  if (renamingLayerId !== userLayer.id) return;
  renamingLayerId = null;
  if (!cancel) userLayer.name = input.value.trim().slice(0, 40) || userLayer.name;
  renderFeatureList();
  saveProject();
}

function iconButton(className, label, icon, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.setAttribute("aria-label", label);
  button.title = label;
  button.innerHTML = icon;
  button.addEventListener("click", (event) => {
    event.stopPropagation(); // not the row's click (make active)
    onClick();
  });
  return button;
}

function renderFeatureItem(record, userLayer) {
  const item = document.createElement("button");
  item.type = "button";
  item.className = `feature-item${selectedIds.has(record.id) ? " is-selected" : ""}`;
  item.setAttribute("aria-label", `Select ${record.name} (${record.kind})`);
  item.draggable = true;

  const iconContainer = document.createElement("span");
  iconContainer.className = "feature-icon";
  iconContainer.setAttribute("aria-hidden", "true");
  const icon = document.createElement("span");
  icon.className = `tool-icon tool-icon-${record.kind.toLowerCase()}`;
  icon.style.color = displayColor(record);
  iconContainer.append(icon);

  const name = document.createElement("span");
  name.className = "feature-item-name";
  name.textContent = record.name;

  item.append(iconContainer, name); // the icon shows the kind
  item.addEventListener("click", (event) => {
    // Selecting shows it, wherever it was hidden. Ctrl / Shift+click adds to the selection.
    if (userLayer && !userLayer.visible) setLayerVisible(userLayer.id, true);
    if (record.hidden) setFeatureVisible(record.id, true);
    selectFeature(record.id, true, selectionMode(event));
  });

  const visibility = iconButton(
    "layer-action feature-visibility",
    record.hidden ? "Show shape" : "Hide shape",
    record.hidden ? ICONS.eyeOff : ICONS.eye,
    () => setFeatureVisible(record.id, record.hidden),
  );

  const remove = iconButton("layer-action danger", "Delete shape", ICONS.trash, () => removeFeature(record.id));

  const row = document.createElement("div");
  row.className = `feature-row${record.hidden ? " is-hidden" : ""}`;
  row.draggable = true;
  row.append(item, visibility, remove); // same order as the layer row: eye, then delete
  row.addEventListener("dragstart", (event) => {
    draggedFeatureId = record.id;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", record.name);
    elements.featureList.classList.add("is-dragging"); // shows the "out of layers" drop area
  });
  row.addEventListener("dragend", () => {
    draggedFeatureId = null;
    elements.featureList.classList.remove("is-dragging");
    clearDropMarks();
  });

  // Drop on a shape: above or below it (by which half the pointer is in), in its layer or at the top level.
  const dropAfter = (event) => {
    const rect = row.getBoundingClientRect();
    return event.clientY > rect.top + rect.height / 2;
  };
  row.addEventListener("dragover", (event) => {
    if (!draggedFeatureId || draggedFeatureId === record.id) return;
    event.preventDefault();
    event.stopPropagation(); // the row shows where it goes, not the whole layer
    event.dataTransfer.dropEffect = "move";
    clearDropMarks();
    row.classList.add(dropAfter(event) ? "is-drop-after" : "is-drop-before");
  });
  row.addEventListener("drop", (event) => {
    if (!draggedFeatureId || draggedFeatureId === record.id) return;
    event.preventDefault();
    event.stopPropagation();
    const dragged = draggedFeatureId;
    const after = dropAfter(event) ? 1 : 0;
    clearDropMarks();
    if (userLayer) {
      const others = layerShapes(userLayer.id).filter((other) => other.id !== dragged);
      moveFeatureToLayer(dragged, userLayer.id, others.findIndex((other) => other.id === record.id) + after);
    } else {
      const others = rootOrder.filter((entry) => !(entry.kind === "shape" && entry.id === dragged));
      const at = others.findIndex((entry) => entry.kind === "shape" && entry.id === record.id) + after;
      moveFeatureToLayer(dragged, null, at);
    }
  });
  return row;
}

// Top-level position just before an item (`kind`, `id`), not counting the dragged shape.
function rootDropIndex(kind, id) {
  return rootOrder
    .filter((entry) => !(entry.kind === "shape" && entry.id === draggedFeatureId))
    .findIndex((entry) => entry.kind === kind && entry.id === id);
}

function clearDropMarks() {
  elements.featureList.querySelectorAll(".is-drop-target, .is-drop-before, .is-drop-after").forEach((el) => {
    el.classList.remove("is-drop-target", "is-drop-before", "is-drop-after");
  });
}

function renderLayer(userLayer) {
  const shapes = layerShapes(userLayer.id);
  const section = document.createElement("div");
  section.className = "layer";
  section.classList.toggle("is-active", userLayer.id === activeLayer()?.id);
  section.classList.toggle("is-hidden", !userLayer.visible);
  section.dataset.layerId = userLayer.id;

  const row = document.createElement("div");
  row.className = "layer-row";
  row.addEventListener("click", () => setActiveLayer(userLayer.id));

  const collapse = iconButton(
    `layer-collapse${userLayer.collapsed ? " is-collapsed" : ""}`,
    userLayer.collapsed ? "Expand layer" : "Collapse layer",
    "",
    () => {
      userLayer.collapsed = !userLayer.collapsed;
      renderFeatureList();
      saveProject();
    },
  );
  collapse.setAttribute("aria-expanded", String(!userLayer.collapsed));

  const visibility = iconButton(
    "layer-action",
    userLayer.visible ? "Hide layer" : "Show layer",
    userLayer.visible ? ICONS.eye : ICONS.eyeOff,
    () => setLayerVisible(userLayer.id, !userLayer.visible),
  );

  let name;
  if (renamingLayerId === userLayer.id) {
    name = document.createElement("input");
    name.className = "layer-name-input";
    name.type = "text";
    name.maxLength = 40;
    name.value = userLayer.name;
    name.setAttribute("aria-label", "Layer name");
    name.addEventListener("click", (event) => event.stopPropagation());
    name.addEventListener("keydown", (event) => {
      if (event.key === "Enter") finishRename(userLayer, name, false);
      if (event.key === "Escape") finishRename(userLayer, name, true);
    });
    name.addEventListener("blur", () => finishRename(userLayer, name, false));
  } else {
    name = document.createElement("span");
    name.className = "layer-name";
    name.textContent = userLayer.name;
    name.addEventListener("dblclick", () => {
      renamingLayerId = userLayer.id;
      renderFeatureList();
    });
  }

  const count = document.createElement("span");
  count.className = "count";
  count.textContent = String(shapes.length);

  const remove = iconButton("layer-action danger", "Delete layer", ICONS.trash, () => deleteLayer(userLayer.id));
  remove.disabled = userLayers.length === 1;

  row.append(collapse, name, count, visibility, remove); // in line with the shapes' eye and delete
  section.append(row);

  if (!userLayer.collapsed) {
    const list = document.createElement("div");
    list.className = "layer-shapes";
    if (shapes.length === 0) {
      const empty = document.createElement("p");
      empty.className = "layer-empty";
      empty.textContent = "No shapes";
      list.append(empty);
    }
    shapes.forEach((record) => list.append(renderFeatureItem(record, userLayer)));
    section.append(list);
  }

  // Drop a dragged shape on a layer (its row, an empty layer) to move it to the layer's top; on the
  // upper part of the layer's row, to put it out of layers, just above this layer.
  const aboveLayer = (event) => {
    const rect = row.getBoundingClientRect();
    return event.clientY >= rect.top && event.clientY < rect.top + rect.height * 0.35;
  };
  section.addEventListener("dragover", (event) => {
    if (!draggedFeatureId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    clearDropMarks();
    section.classList.add(aboveLayer(event) ? "is-drop-before" : "is-drop-target");
  });
  section.addEventListener("dragleave", (event) => {
    if (!section.contains(event.relatedTarget)) section.classList.remove("is-drop-target", "is-drop-before");
  });
  section.addEventListener("drop", (event) => {
    event.preventDefault();
    clearDropMarks();
    if (!draggedFeatureId) return;
    if (aboveLayer(event)) moveFeatureToLayer(draggedFeatureId, null, rootDropIndex("layer", userLayer.id));
    else moveFeatureToLayer(draggedFeatureId, userLayer.id, 0);
  });
  return section;
}

// Shown while dragging a shape: drop here to take it out of layers, at the bottom of the top level.
function renderRootDropZone() {
  const zone = document.createElement("div");
  zone.className = "root-drop";
  zone.textContent = "Drop here to take it out of layers";
  zone.addEventListener("dragover", (event) => {
    if (!draggedFeatureId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    clearDropMarks();
    zone.classList.add("is-drop-target");
  });
  zone.addEventListener("dragleave", () => zone.classList.remove("is-drop-target"));
  zone.addEventListener("drop", (event) => {
    event.preventDefault();
    clearDropMarks();
    if (draggedFeatureId) moveFeatureToLayer(draggedFeatureId, null, rootOrder.length);
  });
  return zone;
}

function renderRootItem(entry) {
  if (entry.kind === "layer") {
    const userLayer = findLayer(entry.id);
    return userLayer ? [renderLayer(userLayer)] : [];
  }
  const record = records.get(entry.id);
  return record ? [renderFeatureItem(record, null)] : [];
}

function renderFeatureList() {
  [elements.featureList, elements.baseLayers].forEach((list) => {
    list.querySelectorAll("*").forEach((el) => el._tippy?.destroy());
  });
  elements.featureList.replaceChildren(...rootOrder.flatMap(renderRootItem), renderRootDropZone());

  if (records.size === 0) {
    const emptyState = document.createElement("div");
    emptyState.className = "empty-state";
    emptyState.innerHTML =
      "<p>Your map is empty</p><span>Pick Point, Line or Area on the left. Shapes go into the highlighted layer.</span>";
    elements.featureList.append(emptyState);
  }
  // Map and Background: last (drawn below everything), outside the scrolling list so they always show.
  elements.baseLayers.replaceChildren(...renderBaseLayers());
  renderStyleList();

  applyDrawOrder(); // the map follows the list
  applyLabels();
  refreshSelectionOutline(); // after the restacking, so it's on top
  initTooltips(elements.featureList);
  initTooltips(elements.baseLayers);
  const input =elements.featureList.querySelector(".layer-name-input");
  if (input) {
    input.focus();
    input.select();
  }
  updateProperties();
}

function updateProperties() {
  elements.mapProperties.hidden = baseSelection !== "map";
  elements.backgroundProperties.hidden = baseSelection !== "background";
  elements.backgroundColor.value = backgroundColor;
  const percent = Math.round(basemapOpacity * 100);
  elements.mapOpacity.value = String(percent);
  elements.mapOpacityValue.textContent = `${percent}%`;

  const record = records.get(selectedId);
  const chosen = selectedRecords();
  const multiple = chosen.length > 1;
  elements.defaultFromSelected.disabled = !record; // Settings: New shapes, Copy selected
  const style = findStyle(selectedStyleId);
  elements.copyStyleButton.disabled = !style && chosen.length !== 1; // one shape (or the style)
  elements.pasteStyleButton.disabled = !copiedStyle || (!style && chosen.length === 0);
  elements.addStyleButton.disabled = !record; // Styles card: New style from the selected shape
  elements.properties.hidden = !record && !style;
  // The card edits shapes, or a named style: its name and style settings.
  elements.featureLayerRow.hidden = Boolean(style);
  elements.featureStyleRow.hidden = Boolean(style);
  elements.styleShapesRow.hidden = !style;
  setTip(elements.deleteFeatureButton, style ? "Delete style: its shapes keep their look (Del)" : "Delete shape (Del)");
  setTip(elements.pasteStyleButton, style ? "Paste style onto this style (Ctrl+Alt+V)" : "Paste style onto the selected shapes (Ctrl+Alt+V)");
  if (style) {
    elements.selectionTitle.textContent = "Style";
    elements.featureNameRow.hidden = false;
    elements.featureMeasurements.hidden = true;
    elements.styleModified.hidden = true;
    elements.featureName.maxLength = 40;
    if (document.activeElement !== elements.featureName) {
      elements.featureName.value = style.name;
      fitNameField();
    }
    updateStyleInputs(style);
    elements.featureNameLabel.textContent = "Name";
    elements.featureLabelRow.hidden = true; // names on the map are per shape
    const using = [...records.values()].filter((other) => other.styleId === style.id).length;
    elements.selectStyleShapesButton.textContent = `Select its shapes (${using})`;
    elements.selectStyleShapesButton.disabled = using === 0;
    return;
  }
  elements.featureName.maxLength = 200;
  if (!record) return;
  // Several shapes: their shared settings; the name and measurements are per shape.
  elements.selectionTitle.textContent = multiple ? `${chosen.length} shapes` : "Selected shape";
  elements.featureNameRow.hidden = multiple;
  elements.featureMeasurements.hidden = multiple;
  if (!multiple && document.activeElement !== elements.featureName) {
    elements.featureName.value = record.name;
    fitNameField();
  }
  updateStyleInputs(record, chosen);
  const labelled = chosen.filter((other) => other.kind !== "Text");
  elements.featureLabel.checked = labelled.length > 0 && labelled.every((other) => other.label);
  elements.featureLabel.indeterminate = labelled.some((other) => other.label) && !elements.featureLabel.checked;
  if (!multiple) updateMeasurements(record);
  const layerIds = new Set(chosen.map((other) => other.layerId ?? ""));
  elements.featureLayer.replaceChildren(
    ...(layerIds.size > 1 ? [new Option("Mixed", "__mixed")] : []),
    new Option("None", ""),
    ...userLayers.map((userLayer) => new Option(userLayer.name, userLayer.id)),
  );
  elements.featureLayer.value = layerIds.size > 1 ? "__mixed" : record.layerId ?? "";
  if (layerIds.size > 1) elements.featureLayer.options[0].disabled = true; // shown, not pickable
  updateStyleControls(record, chosen);
}

// Map padding that keeps framed shapes clear of the floating bars and cards.
function viewPadding() {
  const tools = document.querySelector(".tools").getBoundingClientRect();
  const toolbar = document.querySelector(".toolbar").getBoundingClientRect();
  const layersPanel = document.getElementById("layers-panel").getBoundingClientRect();
  const selectionCard = [elements.properties, elements.mapProperties, elements.backgroundProperties]
    .find((card) => !card.hidden);
  const selection = selectionCard?.getBoundingClientRect() ?? null;
  if (window.matchMedia("(max-width: 860px)").matches) {
    // Layers at the bottom; the Selected shape card under the top bar.
    return {
      paddingTopLeft: [tools.right + 16, Math.max(toolbar.bottom, selection?.bottom ?? 0) + 16],
      paddingBottomRight: [16, window.innerHeight - layersPanel.top + 16],
    };
  }
  const cardsLeft = Math.min(layersPanel.left + 12, selection?.left ?? Infinity); // the panel has 12px padding
  return {
    paddingTopLeft: [tools.right + 16, toolbar.bottom + 16],
    paddingBottomRight: [window.innerWidth - cardsLeft + 16, 32],
  };
}

// The Selected shape card sits level with the Layers card, unless the top bar reaches over its
// column (narrower windows): then it goes below the top bar.
function placeSelectionPanel() {
  const toolbar = document.querySelector(".toolbar").getBoundingClientRect();
  const column = document.getElementById("selection-panel").getBoundingClientRect();
  const overlaps = toolbar.right + 12 > column.left + 12;
  document.documentElement.style.setProperty("--selection-top", overlaps ? `${toolbar.bottom}px` : "0px");
}

// Zooms to show the given shapes (Leaflet layers); false if there are none.
function frameLayers(leafletLayers, maxZoom = 17) {
  const bounds = L.latLngBounds([]);
  leafletLayers.forEach((leafletLayer) => {
    bounds.extend(leafletLayer.getBounds ? leafletLayer.getBounds() : leafletLayer.getLatLng());
  });
  if (!bounds.isValid()) return false;
  map.fitBounds(bounds, { ...viewPadding(), maxZoom });
  return true;
}

// Focus (F): the selected shapes, else every shape in a visible layer.
function focusView() {
  const selected = selectedRecords();
  const shapes = selected.length > 0
    ? selected
    : Array.from(records.values()).filter((record) => !record.hidden && containerVisible(record));
  if (!frameLayers(shapes.map((record) => record.layer))) {
    showStatus(elements.locationStatus, "Nothing to focus on: there are no visible shapes.");
  }
}

// --- Selection: one or more shapes ---

// The selected shapes, in list order.
function selectedRecords() {
  return orderedShapes().filter((record) => selectedIds.has(record.id));
}

// Takes a shape out of the selection (deleted, hidden…); the last clicked one moves on.
function deselect(id) {
  if (!selectedIds.delete(id)) return;
  records.get(id)?.layer.getElement()?.classList.remove("is-selected-shape");
  if (selectedId === id) selectedId = [...selectedIds].at(-1) ?? null;
}

// Keeps the selection to shapes that still exist and are shown (after deleting, undo…).
function pruneSelection() {
  [...selectedIds].forEach((id) => {
    if (!records.has(id) || records.get(id).hidden || !containerVisible(records.get(id))) deselect(id);
  });
  if (!selectedIds.has(selectedId)) selectedId = [...selectedIds].at(-1) ?? null;
}

function syncSelectionClasses() {
  records.forEach((record) => {
    record.layer.getElement()?.classList.toggle("is-selected-shape", selectedIds.has(record.id));
  });
}

// Ctrl / Cmd / Shift held while clicking: add to (or take from) the selection.
function selectionMode(event) {
  return event && (event.ctrlKey || event.metaKey || event.shiftKey) ? "toggle" : "replace";
}

// `mode` "replace": just this shape (null: nothing); "toggle": add it, or take it out if selected.
function selectFeature(id, moveToFeature = false, mode = "replace") {
  baseSelection = null; // one selection at a time: shapes, the Map / Background row, or a style
  selectedStyleId = null;
  if (mode === "toggle" && records.has(id)) {
    if (selectedIds.has(id)) {
      deselect(id);
    } else {
      selectedIds.add(id);
      selectedId = id;
    }
  } else {
    if (id !== selectedId) elements.featureName.blur();
    selectedIds = new Set(records.has(id) ? [id] : []);
    selectedId = records.has(id) ? id : null;
  }
  syncSelectionClasses();
  const selectedLayer = findLayer(records.get(selectedId)?.layerId);
  if (selectedLayer) selectedLayer.collapsed = false; // show it in the list
  if (moveToFeature && selectedId && mode === "replace") {
    const layer = records.get(selectedId).layer;
    if (layer.getBounds) {
      frameLayers([layer], Math.max(map.getZoom(), 15));
    } else {
      map.flyTo(layer.getLatLng(), Math.max(map.getZoom(), 14));
    }
  }
  renderFeatureList();
}

// Adds a shape to a user layer: `layerId` null puts it out of layers (at the bottom of the top
// level); undefined or unknown means the active layer. `styleBase` fills in style the properties
// don't have: the built-in style for saved shapes, the New shapes default for drawn / imported ones.
function addFeature(layer, properties = {}, layerId = undefined, styleBase = BUILTIN_STYLE) {
  // Layer, visibility and style live on the record, not in the stored properties.
  const { layerId: _savedLayerId, mapLayer: _layerName, mapHidden, mapStyle, ...rest } = properties;
  // id / name / kind are record fields too; written back by updateFeatureProperties.
  const ownProperties = Object.fromEntries(Object.entries(rest)
    .filter(([key]) => !STYLE_KEYS.includes(key) && !["id", "name", "kind"].includes(key)));
  const hidden = mapHidden === true;
  const id = typeof properties.id === "string" ? properties.id : createId();
  const kind = featureType(layer);
  const style = kind === "Text"
    ? { ...styleFromProperties(properties, kind, styleBase), ...textStyleFrom(properties) }
    : styleFromProperties(properties, kind, styleBase);
  const name = typeof properties.name === "string" && properties.name.trim()
    ? properties.name.trim().slice(0, 200)
    : `${kind} ${++featureNumber}`;
  const userLayer = layerId === null ? null : findLayer(layerId) ?? activeLayer();

  featureNumber = Math.max(featureNumber, Number(name.match(/\d+$/)?.[0]) || 0);
  const label = properties.mapLabel !== false;
  const styleId = findStyle(mapStyle) ? mapStyle : null; // its named style, if this map has it
  const record = { id, kind, ...style, label, name, layer, layerId: userLayer?.id ?? null, hidden, styleId, properties: ownProperties };
  records.set(id, record);
  if (!userLayer) rootOrder.push({ kind: "shape", id });
  updateFeatureProperties(record);
  applyStyle(record);
  if (hidden) containerGroup(record).removeLayer(layer); // Geoman may have put a new shape there already
  else containerGroup(record).addLayer(layer);
  layer.on("click", (event) => selectFeature(id, false, selectionMode(event.originalEvent)));
  if (kind === "Line") attachLineHitArea(record); // easier to click than its thin stroke
  // Live measurements while the selected shape is reshaped or moved.
  layer.on("pm:edit pm:drag pm:markerdrag", () => {
    if (selectedId === id && selectedIds.size === 1) updateMeasurements(record);
  });
  layer.on("pm:edit pm:dragend pm:markerdragend", () => {
    refreshLabelPosition(record);
    saveProject();
  });
  if (containerVisible(record) && !hidden) applyInteractionMode(layer);
  renderFeatureList();
  return record;
}

// Deletes shapes (one render and save for all).
function removeFeatures(ids) {
  ids.forEach((id) => {
    const record = records.get(id);
    if (!record) return;
    deselect(id);
    containerGroup(record)?.removeLayer(record.layer);
    records.delete(id);
    removeFromRoot("shape", id);
  });
  renderFeatureList();
  saveProject();
}

function removeFeature(id) {
  removeFeatures([id]);
}

// Replaces all layers with the given saved ones (or one empty layer).
function resetLayers(savedLayers = []) {
  userLayers.forEach((userLayer) => map.removeLayer(userLayer.group));
  userLayers.length = 0;
  looseGroup.clearLayers();
  rootOrder = [];
  savedLayers.forEach((saved) => {
    if (typeof saved?.id !== "string" || typeof saved.name !== "string" || findLayer(saved.id)) return;
    createLayer(saved.name.slice(0, 40) || nextLayerName(), {
      id: saved.id,
      visible: saved.visible !== false,
      collapsed: saved.collapsed === true,
    });
  });
  if (userLayers.length === 0) createLayer("Layer 1");
}

// Replaces all layers, named styles and shapes (used for loading the map and for undo / redo).
// `root` is the saved top-level order; anything it misses keeps its place after.
function loadShapes(layers, features, root, activeId, styles) {
  records.clear();
  namedStyles = readNamedStyles(styles); // before the shapes, which link to them
  if (!findStyle(renamingStyleId)) renamingStyleId = null;
  if (!findStyle(selectedStyleId)) selectedStyleId = null;
  featureNumber = 0;
  resetLayers(layers);
  setActiveLayer(findLayer(activeId)?.id ?? userLayers[0].id);

  L.geoJSON(features, {
    pointToLayer,
    onEachFeature: (feature, layer) => addFeature(layer, feature.properties || {}, feature.properties?.layerId),
  });

  if (Array.isArray(root)) {
    const saved = [];
    root.forEach((entry) => {
      const known = entry?.kind === "layer" ? findLayer(entry.id)
        : entry?.kind === "shape" ? records.get(entry.id)?.layerId === null : false;
      if (known && !saved.some((other) => other.kind === entry.kind && other.id === entry.id)) {
        saved.push({ kind: entry.kind, id: entry.id });
      }
    });
    const rest = rootOrder.filter((entry) => !saved.some((other) => other.kind === entry.kind && other.id === entry.id));
    rootOrder = [...saved, ...rest];
  }
}

// --- Settings (Map, Background, Names on map, New shapes): not shapes, not the view ---
function settingsState() {
  return {
    basemap: activeBasemap,
    basemapVisible,
    basemapOpacity,
    backgroundColor,
    showLabels,
    labelStyle: { ...labelStyle },
    defaultStyle: { ...defaultStyle },
  };
}

// Applies saved settings (anything missing: its default). Saved with the view, not an undo step.
function applySettings(settings) {
  setBasemap(settings.basemap === "satellite" ? "satellite" : "streets");
  setBasemapVisible(settings.basemapVisible !== false);
  setBasemapOpacity(Number.isFinite(settings.basemapOpacity) ? settings.basemapOpacity : 1);
  setBackgroundColor(settings.backgroundColor);
  showLabels = settings.showLabels === true;
  labelStyle = readLabelStyle(settings.labelStyle);
  defaultStyle = readDefaultStyle(settings.defaultStyle);
  syncDefaultInputs();
  applyLabelStyle();
  applyLabels();
  renderFeatureList(); // the Map / Background rows
  saveView();
}

// Version 1 had no layers; its shapes go into one layer.
function loadProject(project) {
  if (!project || (project.version !== 1 && project.version !== 2) ||
    !project.features || !Array.isArray(project.features.features) ||
    (project.version === 2 && !Array.isArray(project.layers))) {
    throw new Error("The saved map has an invalid format.");
  }

  selectedId = null;
  selectedIds = new Set();
  loadShapes(project.layers, project.features, project.root, project.activeLayer, project.styles);
  applySettings(project);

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
    // Panning or zooming must not save the empty map over the unread one; only an edit does.
    restoreFailed = true;
    let backedUp = false;
    try {
      // Keep the first backup: a later failure (e.g. after an empty map was saved) would
      // otherwise replace the real data with nothing.
      if (saved && localStorage.getItem(BACKUP_KEY) === null) localStorage.setItem(BACKUP_KEY, saved);
      backedUp = localStorage.getItem(BACKUP_KEY) !== null;
    } catch (backupError) {
      console.error("Could not back up the unreadable saved map.", backupError);
    }
    setStatus(backedUp
      ? `Could not load the saved map. A copy is kept in browser storage as "${BACKUP_KEY}".`
      : "Could not load the saved map. Check browser storage before making changes.");
  }
}

// Saves the view (pan, zoom, background) unless the saved map couldn't be read.
function saveView() {
  if (!restoreFailed) saveProject(false);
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
    if (data?.type === "FeatureCollection" && data.mapmaker?.format === MAP_FILE_FORMAT) {
      openMapFile(data); // an exported map: opens it, with its layers and settings
      return;
    }
    // Plain GeoJSON: its shapes are added to the current map.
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
        pointToLayer,
      }).getLayers()[0];
      return { layer, properties: { ...feature.properties, id: createId() } };
    });

    // Shapes go into the layer named by `mapLayer` (made if missing, shown if hidden), else the active one.
    layers.forEach(({ layer, properties }) => {
      const layerName = typeof properties.mapLayer === "string" ? properties.mapLayer.trim().slice(0, 40) : "";
      let target = activeLayer();
      if (layerName) target = userLayers.find((userLayer) => userLayer.name === layerName) ?? createLayer(layerName);
      if (!target.visible) setLayerVisible(target.id, true);
      addFeature(layer, properties, target.id, defaultStyle);
    });
    frameLayers(layers.map(({ layer }) => layer)); // show what came in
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

// Export: the whole map in one file. Still a GeoJSON FeatureCollection, so other tools can read the
// shapes (with simplestyle and mapLayer), plus a `mapmaker` member with everything else
// (projectState without the features): layers, order, settings, view. Importing it opens the map.
const MAP_FILE_FORMAT = "mapmaker";

function exportGeoJSON() {
  const { features, ...settings } = projectState();
  const file = {
    type: "FeatureCollection",
    mapmaker: { format: MAP_FILE_FORMAT, exported: new Date().toISOString(), ...settings },
    features: features.features,
  };
  const data = new Blob([JSON.stringify(file, null, 2)], { type: "application/geo+json" });
  const url = URL.createObjectURL(data);
  const link = document.createElement("a");
  link.href = url;
  link.download = screenshotFileName().replace(/\.png$/, ".geojson"); // map-YYYY-MM-DD-HHMM.geojson
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Opens an exported map file as the map (after asking, if the current map has shapes). The undo
// history starts over from it, as after loading the page.
function openMapFile(data) {
  if (data.mapmaker.version !== 2 || !Array.isArray(data.mapmaker.layers)) {
    throw new Error("this map file is damaged, or from a newer version of the app.");
  }
  const features = Array.isArray(data.features) ? data.features : [];
  const valid = features.filter(validFeature);
  const skipped = features.length - valid.length;
  if (records.size > 0 && !window.confirm("Open this map? It replaces the current map: its layers, shapes and settings.")) {
    return;
  }
  loadProject({ ...data.mapmaker, features: { type: "FeatureCollection", features: valid } });
  restoreFailed = false;
  saveProject(false);
  resetHistory();
  showStatus(elements.fileStatus, `Opened the map: ${valid.length} shape${valid.length === 1 ? "" : "s"}.` +
    (skipped ? ` Skipped ${skipped} invalid feature${skipped === 1 ? "" : "s"}.` : ""));
}

function setInteractionMode(mode) {
  map.pm.disableDraw();
  placingText = false;
  map.getContainer().classList.remove("is-placing-text");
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
    setLayerVisible(activeLayer().id, true); // drawing into a hidden layer would show nothing
    if (button.dataset.mode === "Text") {
      // Our own tool (not Geoman's): the next click on the map places a text there.
      placingText = true;
      map.getContainer().classList.add("is-placing-text");
      return;
    }
    map.pm.enableDraw(button.dataset.mode, {
      continueDrawing: false,
      pathOptions: { // the preview while drawing: the New shapes style
        color: defaultStyle.color,
        opacity: defaultStyle.strokeOpacity,
        weight: defaultStyle.strokeWidth,
        fillColor: defaultStyle.fillColor,
        fillOpacity: defaultStyle.fill ? defaultStyle.fillOpacity : 0,
      },
    });
  });
});

map.on("pm:create", (event) => {
  const record = addFeature(event.layer, {}, undefined, defaultStyle);
  placeRecord(record, record.layerId, 0); // new shapes go on top (the top of the list)
  setInteractionMode("select");
  selectFeature(record.id);
  saveProject();
});

// Text tool: a new text where the map was clicked, selected, its text ready to type over.
function placeText(latlng) {
  const record = addFeature(textMarker(latlng), {}, undefined);
  placeRecord(record, record.layerId, 0); // on top, like drawn shapes
  setInteractionMode("select");
  selectFeature(record.id);
  saveProject();
  elements.featureName.focus();
  elements.featureName.select();
}

map.on("click", (event) => {
  if (placingText) {
    placeText(event.latlng);
    return;
  }
  const target = event.originalEvent.target;
  if (!target.closest?.(".leaflet-interactive, .leaflet-marker-icon")) selectFeature(null);
});

map.on("moveend", saveView);
map.on("zoomend", saveView);

// --- Box select ---
// Shift+drag on the map (starting anywhere but on a marker) draws a box; the shown shapes it touches become the
// selection (Ctrl / Cmd held too: added to it). Not while drawing. Replaces Leaflet's Shift+drag
// box zoom. A plain drag still pans.
map.boxZoom.disable();
let boxSelect = null; // { start, el } while dragging a box

// The shape's lines as lists of container points (an area's rings closed), flattened from
// Leaflet's nested latlngs (multi-lines, polygons with holes, multi-polygons).
function shapePointLists(record) {
  const lists = [];
  const walk = (latlngs) => {
    if (L.LineUtil.isFlat(latlngs)) {
      const points = latlngs.map((latlng) => map.latLngToContainerPoint(latlng));
      if (record.kind === "Area" && points.length > 2) points.push(points[0]);
      lists.push(points);
    } else {
      latlngs.forEach(walk);
    }
  };
  walk(record.layer.getLatLngs());
  return lists;
}

// Even-odd point in rings (an area's holes are left out).
function pointInRings(point, lists) {
  let inside = false;
  lists.forEach((ring) => {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i];
      const b = ring[j];
      if ((a.y > point.y) !== (b.y > point.y) &&
        point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    }
  });
  return inside;
}

// Whether a shape touches the box (container points): a point's / text's marker overlaps it, a
// path's line crosses or lies in it, or a filled area covers it.
function shapeTouchesBox(record, box) {
  const containerBox = map.getContainer().getBoundingClientRect();
  if (record.layer instanceof L.Marker) {
    const el = record.layer.getElement();
    const parts = el ? [el, ...el.querySelectorAll("*")] : [];
    return parts.some((part) => {
      const rect = part.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return false;
      const partBox = L.bounds([rect.left - containerBox.left, rect.top - containerBox.top],
        [rect.right - containerBox.left, rect.bottom - containerBox.top]);
      return partBox.intersects(box);
    });
  }
  const lists = shapePointLists(record);
  const crosses = lists.some((points) => points.some((point, index) => {
    if (box.contains(point)) return true;
    return index > 0 && L.LineUtil.clipSegment(points[index - 1], point, box, false) !== false;
  }));
  return crosses || (record.kind === "Area" && record.fill && pointInRings(box.getCenter(), lists));
}

function selectInBox(box, add) {
  const inBox = orderedShapes().filter((record) =>
    !record.hidden && containerVisible(record) && shapeTouchesBox(record, box));
  if (!add) selectFeature(null); // also ends a Map / Background / style selection
  baseSelection = null;
  selectedStyleId = null;
  inBox.forEach((record) => selectedIds.add(record.id));
  if (inBox.length > 0) selectedId = inBox.at(-1).id;
  syncSelectionClasses();
  renderFeatureList();
}

// Captured on the document, so Leaflet never sees the press (it would pan the map).
document.addEventListener("mousedown", (event) => {
  const container = map.getContainer();
  if (!event.shiftKey || event.button !== 0 || !container.contains(event.target)) return;
  if (interactionMode === null || placingText) return; // drawing
  // Also on a line or area (its click still reaches it, so Shift+click toggles it); not on a
  // marker (points, texts, Edit points handles) or the zoom buttons.
  if (event.target.closest(".leaflet-marker-icon, .leaflet-control")) return;
  event.preventDefault();
  event.stopPropagation();
  const rect = container.getBoundingClientRect();
  const el = document.createElement("div");
  el.className = "box-select";
  container.append(el);
  boxSelect = { start: L.point(event.clientX - rect.left, event.clientY - rect.top), end: null, el };
}, true);

document.addEventListener("mousemove", (event) => {
  if (!boxSelect) return;
  const rect = map.getContainer().getBoundingClientRect();
  boxSelect.end = L.point(event.clientX - rect.left, event.clientY - rect.top);
  const box = L.bounds(boxSelect.start, boxSelect.end);
  Object.assign(boxSelect.el.style, {
    left: `${box.min.x}px`,
    top: `${box.min.y}px`,
    width: `${box.max.x - box.min.x}px`,
    height: `${box.max.y - box.min.y}px`,
  });
});

document.addEventListener("mouseup", (event) => {
  if (!boxSelect) return;
  const { start, end, el } = boxSelect;
  boxSelect = null;
  el.remove();
  if (!end || start.distanceTo(end) < 4) return; // a Shift+click on the map: nothing
  // The click that follows the release would clear the selection (a click on the map).
  document.addEventListener("click", (click) => click.stopPropagation(), { capture: true, once: true });
  selectInBox(L.bounds(start, end), event.ctrlKey || event.metaKey);
});

// While Shift is held over the map: a crosshair, saying a drag draws a box.
["keydown", "keyup"].forEach((type) => {
  document.addEventListener(type, (event) => {
    if (event.key === "Shift") map.getContainer().classList.toggle("is-shift", type === "keydown");
  });
});
window.addEventListener("blur", () => map.getContainer().classList.remove("is-shift"));

// The name field grows with its lines (up to its CSS max-height, then it scrolls).
function fitNameField() {
  const field = elements.featureName;
  field.style.height = "auto";
  field.style.height = `${field.scrollHeight + 2}px`; // + the borders
}

// Names can have several lines (Enter); they show as lines in labels, run together in the list.
elements.featureName.addEventListener("input", () => {
  fitNameField();
  const style = findStyle(selectedStyleId);
  if (style) { // a style's name: one line
    style.name = elements.featureName.value.replace(/\s+/g, " ").trim().slice(0, 40) || style.name;
    renderFeatureList();
    saveProject();
    return;
  }
  const record = records.get(selectedId);
  if (!record) return;
  record.name = elements.featureName.value.trim() || record.kind;
  if (record.kind === "Text") applyStyle(record); // the text on the map is its name
  updateFeatureProperties(record);
  renderFeatureList();
  saveProject();
});

// Applies one changed control to every selected shape it's for: only that setting, so the
// shapes' other settings stay their own.
function applyToSelection(change) {
  // Editing a named style: the change goes to the style, and every shape using it follows.
  const style = findStyle(selectedStyleId);
  if (style) {
    const before = { ...style };
    if (change(style) !== false) restyleShapes(style, before);
    renderFeatureList();
    saveProject();
    return;
  }
  const chosen = selectedRecords();
  if (chosen.length === 0) return;
  chosen.forEach((record) => {
    if (change(record) === false) return; // not for this kind
    applyStyle(record);
    updateFeatureProperties(record);
  });
  renderFeatureList(); // list icon colours; also re-syncs the card
  saveProject();
}

// The Text section of the Selected shape card (texts only).
const TEXT_CONTROLS = {
  textColor: (record) => { record.color = elements.textColor.value; },
  textSize: (record) => { record.textSize = clampNumber(elements.textSize.value, 8, 48, TEXT_DEFAULTS.textSize); },
  textBold: (record) => { record.bold = elements.textBold.checked; },
  textHalo: (record) => { record.halo = elements.textHalo.checked; },
};
Object.entries(TEXT_CONTROLS).forEach(([key, change]) => {
  elements[key].addEventListener("input", () => applyToSelection((record) => {
    if (record.kind !== "Text") return false;
    return change(record);
  }));
});

// Right-click a colour picker: back to its default, applied like picking it (double-click can't be
// used: the first click opens the picker). A shape's colours go to the New shapes defaults.
const COLOR_DEFAULTS = {
  "feature-color": () => defaultStyle.color,
  "feature-point-color": () => defaultStyle.color,
  "feature-fill-color": () => defaultStyle.fillColor,
  "default-color": () => BUILTIN_STYLE.color,
  "default-fill-color": () => BUILTIN_STYLE.fillColor,
  "label-color": () => LABEL_DEFAULTS.color,
  "text-color": () => TEXT_DEFAULTS.color,
  "background-color": () => DEFAULT_BACKGROUND,
};

document.querySelectorAll('input[type="color"]').forEach((picker) => {
  picker.addEventListener("contextmenu", (event) => {
    const reset = COLOR_DEFAULTS[picker.id];
    if (!reset) return; // no default: keep the browser's menu
    event.preventDefault();
    if (picker.disabled || picker.matches(":disabled")) return; // e.g. its section is off
    picker.value = reset();
    picker.dispatchEvent(new Event("input", { bubbles: true }));
  });
});

// The colour picker's palette: the colours the map's shapes use (as shown: a stroke if on, an
// area's fill if on), most used first.
window.ColorPicker?.setPaletteSource(() => {
  const counts = new Map();
  const add = (color) => counts.set(color, (counts.get(color) ?? 0) + 1);
  records.forEach((record) => {
    if (record.kind !== "Area" || record.stroke) add(record.color);
    if (record.kind === "Area" && record.fill) add(record.fillColor);
  });
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([color]) => color);
});

// Copy buttons next to the colour pickers: take the other colour (applied like picking it).
// Each selected area takes its own other colour (not the card's), like picking it.
elements.strokeFromFill.addEventListener("click", () => applyToSelection((record) => {
  if (!isArea(record)) return false;
  record.color = record.fillColor;
  return undefined;
}));
elements.fillFromStroke.addEventListener("click", () => applyToSelection((record) => {
  if (!isArea(record)) return false;
  record.fillColor = record.color;
  return undefined;
}));

// Double-click a slider: back to its default (data-default), applied like a drag would be.
document.querySelectorAll('input[type="range"][data-default]').forEach((slider) => {
  slider.addEventListener("dblclick", () => {
    if (slider.matches(":disabled")) return; // also when its section (fieldset) is off
    slider.value = slider.dataset.default;
    slider.dispatchEvent(new Event("input", { bubbles: true }));
  });
});

// The wheel over a slider moves it a step per notch (Shift: 10), without clicking it first,
// applied like a drag would be. Same notch handling as the colour picker.
document.querySelectorAll('input[type="range"]').forEach((slider) => {
  slider.addEventListener("wheel", (event) => {
    if (slider.matches(":disabled")) return;
    event.preventDefault(); // the slider, not the card, scrolls
    const steps = window.ColorPicker?.wheelSteps(event) ?? -Math.sign(event.deltaY);
    if (!steps) return;
    const step = Number(slider.step) || 1;
    const value = Number(slider.value) + steps * step * (event.shiftKey ? 10 : 1);
    const clamped = Math.min(Number(slider.max), Math.max(Number(slider.min), value));
    if (clamped === Number(slider.value)) return;
    slider.value = String(clamped);
    slider.dispatchEvent(new Event("input", { bubbles: true }));
  }, { passive: false });
});

elements.mapOpacity.addEventListener("input", () => {
  setBasemapOpacity(Number(elements.mapOpacity.value) / 100);
  elements.mapOpacityValue.textContent = `${elements.mapOpacity.value}%`;
  saveView();
});

// A shape's own "Name on map" (an edit: undoable, saved with the shape).
elements.featureLabel.addEventListener("input", () => applyToSelection((record) => {
  if (record.kind === "Text") return false;
  record.label = elements.featureLabel.checked;
  return undefined;
}));

// Settings: names on the map for all shapes (a display setting, like Map / Background).
elements.showLabels.addEventListener("input", () => {
  showLabels = elements.showLabels.checked;
  applyLabels();
  applyLabelStyle();
  saveView();
});

// Settings: New shapes (a setting like the others: saved with the view, not an undo step).
function setDefaultStyle(style) {
  defaultStyle = readDefaultStyle(style);
  syncDefaultInputs();
  saveView();
}

[
  "defaultColor", "defaultStrokeWidth", "defaultStrokeOpacity",
  "defaultFill", "defaultFillColor", "defaultFillOpacity",
].forEach((key) => {
  elements[key].addEventListener("input", () => setDefaultStyle({
    color: elements.defaultColor.value,
    strokeWidth: elements.defaultStrokeWidth.value,
    strokeOpacity: Number(elements.defaultStrokeOpacity.value) / 100,
    fill: elements.defaultFill.checked,
    fillColor: elements.defaultFillColor.value,
    fillOpacity: Number(elements.defaultFillOpacity.value) / 100,
  }));
});

elements.defaultFromSelected.addEventListener("click", () => {
  const record = records.get(selectedId);
  if (record) setDefaultStyle(defaultStyleFrom(record));
});

elements.defaultReset.addEventListener("click", () => setDefaultStyle(BUILTIN_STYLE));

["labelSize", "labelColor", "labelBold", "labelHalo"].forEach((key) => {
  elements[key].addEventListener("input", () => {
    labelStyle = readLabelStyle({
      size: elements.labelSize.value,
      color: elements.labelColor.value,
      bold: elements.labelBold.checked,
      halo: elements.labelHalo.checked,
    });
    applyLabelStyle();
    saveView();
  });
});

elements.backgroundColor.addEventListener("input", () => {
  setBackgroundColor(elements.backgroundColor.value);
  elements.baseLayers.querySelectorAll(".layer-swatch").forEach((paint) => { paint.style.fill = backgroundColor; });
  saveView();
});

// Moves every selected shape there (on top, keeping their order).
elements.featureLayer.addEventListener("change", () => {
  const layerId = elements.featureLayer.value;
  if (layerId === "__mixed") return;
  selectedRecords().reverse().forEach((record) => moveFeatureToLayer(record.id, layerId));
});

elements.addLayerButton.addEventListener("click", (event) => {
  event.preventDefault(); // inside the card's <summary>: don't fold the card
  event.stopPropagation();
  addLayer();
});

elements.featureName.addEventListener("blur", () => {
  const record = records.get(selectedId) ?? findStyle(selectedStyleId);
  if (record) elements.featureName.value = record.name;
});

// Style controls in the Selected shape card, each for the kinds that have it. An area keeps at
// least one of stroke and fill.
const isPath = (record) => record.kind === "Line" || record.kind === "Area";
const isArea = (record) => record.kind === "Area";
const STYLE_CONTROLS = {
  featurePointColor: (record) => { record.color = elements.featurePointColor.value; }, // any kind
  featureColor: (record) => isPath(record) && void (record.color = elements.featureColor.value),
  featureStrokeWidth: (record) => isPath(record)
    && void (record.strokeWidth = clampNumber(elements.featureStrokeWidth.value, 1, 12, 3)),
  featureStrokeOpacity: (record) => isPath(record)
    && void (record.strokeOpacity = clampNumber(elements.featureStrokeOpacity.value, 0, 100, 90) / 100),
  featureStroke: (record) => isArea(record) && void (record.stroke = elements.featureStroke.checked || !record.fill),
  featureFill: (record) => isArea(record) && void (record.fill = elements.featureFill.checked || !record.stroke),
  featureFillColor: (record) => isArea(record) && void (record.fillColor = elements.featureFillColor.value),
  featureFillOpacity: (record) => isArea(record)
    && void (record.fillOpacity = clampNumber(elements.featureFillOpacity.value, 0, 100, 18) / 100),
};
Object.entries(STYLE_CONTROLS).forEach(([key, change]) => {
  elements[key].addEventListener("input", () => applyToSelection(change));
});

// --- Copy / paste style (one shape to any number of shapes) ---
// The copied style lasts for the page session. Pasting gives each shape what its kind can take:
// an area from an area: stroke and fill (with on / off); a line or area from a line or area: the
// stroke; a text from a text: colour, size, bold, outline; anything else: the colour.
let copiedStyle = null;

function copyStyle() {
  // From one shape, or from the style being edited.
  const record = findStyle(selectedStyleId) ?? (selectedIds.size === 1 ? records.get(selectedId) : null);
  if (!record) return;
  copiedStyle = styleOf(record);
  showStatus(elements.fileStatus, `Style copied from "${record.name.split("\n")[0]}". Select shapes and paste it.`);
  updateProperties(); // enables Paste
}

function pasteStyleOnto(record, style) {
  const fromPath = style.kind === "Line" || style.kind === "Area";
  record.color = style.color; // every kind takes the colour
  if (record.kind === "Text" && style.kind === "Text") {
    record.textSize = style.textSize;
    record.bold = style.bold;
    record.halo = style.halo;
  }
  if (isPath(record) && fromPath) {
    record.strokeWidth = style.strokeWidth;
    record.strokeOpacity = style.strokeOpacity;
  }
  if (isArea(record) && style.kind === "Line") record.stroke = true; // a line's stroke is always on
  if (isArea(record) && style.kind === "Area") {
    record.stroke = style.stroke;
    record.fill = style.fill;
    record.fillColor = style.fillColor;
    record.fillOpacity = style.fillOpacity;
  }
}

function pasteStyle() {
  if (copiedStyle) applyToSelection((record) => { pasteStyleOnto(record, copiedStyle); });
}

elements.copyStyleButton.addEventListener("click", copyStyle);
elements.pasteStyleButton.addEventListener("click", pasteStyle);

// Named styles: the Style dropdown links / unlinks the selected shapes; New style is in the
// Styles card's header (a <summary>: don't fold the card).
elements.featureStyle.addEventListener("change", () => {
  if (elements.featureStyle.value !== "__mixed") setSelectionStyle(elements.featureStyle.value || null);
});
elements.updateStyleButton.addEventListener("click", () => {
  const record = records.get(selectedId);
  if (record) updateStyleFrom(record);
});
elements.resetStyleButton.addEventListener("click", resetToStyle);
elements.addStyleButton.addEventListener("click", (event) => {
  event.preventDefault();
  event.stopPropagation();
  addStyle();
});

elements.deleteFeatureButton.addEventListener("click", () => {
  if (selectedStyleId) deleteStyle(selectedStyleId);
  else removeFeatures([...selectedIds]);
});

elements.selectStyleShapesButton.addEventListener("click", () => selectStyleShapes(selectedStyleId));

// Picking a background also shows the map if it was hidden.
elements.streetsButton.addEventListener("click", () => {
  setBasemap("streets");
  setBasemapVisible(true);
  renderFeatureList();
  saveView();
});

elements.satelliteButton.addEventListener("click", () => {
  setBasemap("satellite");
  setBasemapVisible(true);
  renderFeatureList();
  saveView();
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
elements.focusButton.addEventListener("click", focusView);
window.addEventListener("resize", refreshAllTips);
window.addEventListener("resize", placeSelectionPanel);
placeSelectionPanel();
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

// Download screenshot: the map (background, shapes, texts, labels, attribution) as a PNG,
// at the screen's pixel density. Not the floating panels (they aren't in the map), the zoom buttons
// or the selection outlines. Uses html-to-image; tiles are loaded with CORS so they can be read.
function screenshotFileName() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `map-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.png`;
}

const SHOT_PADDING = 40; // px of map around the shapes
const SHOT_MAX_SIDE = 8000; // px; past this the area is too large (tiles to load, canvas limits)
const SHOT_MAX_PIXELS = 200e6; // canvas pixels (browsers' canvas area limit is around 268M)

// The visible shapes' extent at the current zoom, in world pixels: paths (with half their stroke),
// point markers, texts and name labels. null without visible shapes.
function shapesPixelBounds() {
  const zoom = map.getZoom();
  const origin = map.getPixelBounds().min; // the view's top left, in world pixels
  const box = map.getContainer().getBoundingClientRect();
  const bounds = L.bounds([]);
  // An element and what's inside it (a text's anchor has no size; its text overflows it).
  const addElement = (el) => {
    if (!el) return;
    [el, ...el.querySelectorAll("*")].forEach((part) => {
      const rect = part.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;
      bounds.extend(origin.add([rect.left - box.left, rect.top - box.top]));
      bounds.extend(origin.add([rect.right - box.left, rect.bottom - box.top]));
    });
  };
  orderedShapes().forEach((record) => {
    if (record.hidden || !containerVisible(record)) return;
    if (record.layer instanceof L.Marker) {
      addElement(record.layer.getElement());
    } else {
      const latLngBounds = record.layer.getBounds();
      const half = record.stroke ? Math.ceil(record.strokeWidth / 2) : 0;
      bounds.extend(map.project(latLngBounds.getNorthWest(), zoom).subtract([half, half]));
      bounds.extend(map.project(latLngBounds.getSouthEast(), zoom).add([half, half]));
    }
    const label = record.layer.getTooltip(); // its name on the map, if shown
    if (label?.isOpen()) addElement(label.getElement());
  });
  return bounds.isValid() ? bounds : null;
}

// Waits for the background's tiles (gaps in the picture otherwise), at most `timeout` ms.
async function tilesLoaded(timeout) {
  const tiles = basemaps[activeBasemap];
  if (!basemapVisible || !tiles.isLoading()) return;
  await new Promise((resolve) => {
    tiles.once("load", resolve);
    window.setTimeout(resolve, timeout);
  });
}

// The map container as a PNG data URL, at the screen's pixel density (less if too large).
async function captureMap() {
  const size = map.getSize();
  const density = Math.min(
    window.devicePixelRatio || 1,
    16000 / size.x,
    16000 / size.y,
    Math.sqrt(SHOT_MAX_PIXELS / (size.x * size.y)),
  );
  // Zoom buttons: hidden by .is-capturing, not left out: the copy keeps their corner's height, so
  // without them the attribution would float up.
  const leaveOut = ["selection-outline", "line-hit-area"];
  return window.htmlToImage.toPng(map.getContainer(), {
    pixelRatio: density,
    filter: (node) => !leaveOut.some((name) => node.classList?.contains(name)),
  });
}

// Download screenshot. Click: every visible shape at the current zoom, cropped to them with
// SHOT_PADDING around, however much of it is on screen: the map container is enlarged (or shrunk)
// to exactly that area for the capture, then put back with the view. Shift+click, or no visible
// shapes: the map as shown.
async function downloadScreenshot(event) {
  if (!window.htmlToImage) {
    showStatus(elements.fileStatus, "Screenshots are unavailable: a library couldn't load. Check your connection.", true);
    return;
  }
  const shapes = event?.shiftKey ? null : shapesPixelBounds();
  let area = null;
  if (shapes) {
    const min = shapes.min.subtract([SHOT_PADDING, SHOT_PADDING]).floor();
    const max = shapes.max.add([SHOT_PADDING, SHOT_PADDING]).ceil();
    area = L.bounds(min, max);
    const size = area.getSize();
    if (size.x > SHOT_MAX_SIDE || size.y > SHOT_MAX_SIDE) {
      showStatus(elements.fileStatus, `The shapes span ${size.x} × ${size.y} px at this zoom, too large for a screenshot. Zoom out a little, or Shift+click for the view as shown.`, true);
      return;
    }
  }
  elements.screenshotButton.disabled = true;
  const container = map.getContainer();
  const view = { center: map.getCenter(), zoom: map.getZoom() };
  try {
    if (area) {
      showStatus(elements.fileStatus, "Taking the screenshot…");
      const size = area.getSize();
      Object.assign(container.style, { right: "auto", bottom: "auto", width: `${size.x}px`, height: `${size.y}px` });
      map.invalidateSize({ pan: false });
      map.setView(map.unproject(area.getCenter(), view.zoom), view.zoom, { animate: false });
      await new Promise((resolve) => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)));
    }
    await tilesLoaded(area ? 15000 : 5000);
    document.body.classList.add("is-capturing"); // no outlines on selected points / texts, tiles fully shown
    // Map hidden: no tiles in the picture, so no attribution either (only your drawing).
    document.body.classList.toggle("is-capturing-without-map", !basemapVisible);
    const dataUrl = await captureMap();
    const link = document.createElement("a");
    link.href = dataUrl;
    link.download = screenshotFileName();
    link.click();
    if (area) showStatus(elements.fileStatus, "Screenshot of all shapes saved. Shift+click for the view as shown.");
  } catch (error) {
    console.error("Could not take the screenshot.", error);
    showStatus(elements.fileStatus, "Could not take the screenshot. Try again once the map has finished loading.", true);
  } finally {
    document.body.classList.remove("is-capturing", "is-capturing-without-map");
    if (area) {
      ["right", "bottom", "width", "height"].forEach((name) => container.style.removeProperty(name));
      map.invalidateSize({ pan: false });
      map.setView(view.center, view.zoom, { animate: false });
    }
    elements.screenshotButton.disabled = false;
  }
}

elements.screenshotButton.addEventListener("click", downloadScreenshot);

// Clear map (like the 3D app's Clear scene), a clean slate: all shapes and layers go (one empty
// layer stays), the settings go back to their defaults and the view to the starting one. One undo
// step that also brings the settings and view back, so no confirm.
const DEFAULT_SETTINGS = {
  basemap: "streets",
  basemapVisible: true,
  basemapOpacity: 1,
  backgroundColor: DEFAULT_BACKGROUND,
  showLabels: false,
  labelStyle: { ...LABEL_DEFAULTS },
  defaultStyle: { ...BUILTIN_STYLE },
};

function clearMap() {
  if (interactionMode === null) setInteractionMode("select"); // stop drawing / placing text
  const before = settingsState();
  const center = map.getCenter();
  const viewBefore = { center: [center.lat, center.lng], zoom: map.getZoom() };
  const settingsChanged = JSON.stringify(before) !== JSON.stringify(DEFAULT_SETTINGS); // same key order
  const viewChanged = viewBefore.zoom !== DEFAULT_VIEW.zoom ||
    map.latLngToContainerPoint(DEFAULT_VIEW.center).distanceTo(map.latLngToContainerPoint(center)) > 1;
  if (records.size === 0 && userLayers.length === 1 && namedStyles.length === 0 && !settingsChanged && !viewChanged) return; // already a clean slate
  if (historyPending) captureHistory(); // an edit waiting to be recorded stays its own step
  selectedId = null;
  selectedIds = new Set();
  renamingLayerId = null;
  renamingStyleId = null;
  selectedStyleId = null;
  baseSelection = null;
  records.clear();
  namedStyles = [];
  resetLayers();
  setActiveLayer(userLayers[0].id);
  applySettings(DEFAULT_SETTINGS); // renders and saves
  map.setView(DEFAULT_VIEW.center, DEFAULT_VIEW.zoom, { animate: false });
  pushHistory({
    snapshot: modelSnapshot(),
    settings: { before, after: DEFAULT_SETTINGS },
    view: { before: viewBefore, after: DEFAULT_VIEW },
  });
  showStatus(elements.fileStatus, "Map cleared. Undo (Ctrl+Z) brings it back.");
}

elements.clearButton.addEventListener("click", clearMap);

document.addEventListener("keydown", (event) => {
  if (elements.aboutDialog.open) return;

  if (event.key === "Escape" && shownTips) {
    setAllTips(false);
    return;
  }

  if (event.key === "Escape") {
    if (interactionMode === null) setInteractionMode("select");
  }

  // In text fields, Ctrl+Z etc. stay the field's own text undo.
  if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) return;

  const key = event.key.toLowerCase();
  if ((event.ctrlKey || event.metaKey) && !event.altKey && (key === "z" || key === "y")) {
    event.preventDefault();
    if (key === "y" || event.shiftKey) redo();
    else undo();
    return;
  }

  if ((event.ctrlKey || event.metaKey) && event.altKey && (key === "c" || key === "v")) {
    event.preventDefault();
    if (key === "c") copyStyle();
    else pasteStyle();
    return;
  }

  if ((event.key === "Delete" || event.key === "Backspace") && selectedStyleId) {
    deleteStyle(selectedStyleId);
  } else if ((event.key === "Delete" || event.key === "Backspace") && selectedIds.size > 0) {
    removeFeatures([...selectedIds]);
  }

  if (event.key.toLowerCase() === "f" && !event.ctrlKey && !event.metaKey && !event.altKey) {
    focusView();
  }
});

elements.undoButton.addEventListener("click", undo);
elements.redoButton.addEventListener("click", redo);

// Like the interior-design app: middle-click or Ctrl/Cmd+click a card header to open or close
// every right card, following the clicked one. (Not via a button in the header, e.g. New layer.)
const foldingCards = [...document.querySelectorAll(".panel details.card")];

// Which cards are open is remembered per browser (like the 3D app), not in the map: { layers: true, … }.
const CARDS_KEY = "mapmaker.cards";
let cardState = {};
try {
  cardState = JSON.parse(window.localStorage.getItem(CARDS_KEY) ?? "{}") ?? {};
} catch (error) {
  cardState = {}; // storage unavailable or unreadable: all open, as in the HTML
}

// Restored without the open / close animation (it would show the cards folding on load): the
// animation is off until the restored state has been drawn.
document.documentElement.classList.add("cards-restoring");
window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
  document.documentElement.classList.remove("cards-restoring");
}));

foldingCards.forEach((card) => {
  const name = card.dataset.card;
  if (typeof cardState[name] === "boolean") card.open = cardState[name];
  card.addEventListener("toggle", () => {
    cardState[name] = card.open;
    try {
      window.localStorage.setItem(CARDS_KEY, JSON.stringify(cardState));
    } catch (error) {
      // not remembered: fine
    }
  });
});

foldingCards.forEach((card) => {
  const summary = card.querySelector("summary");
  const toggleAll = () => {
    const open = !card.open;
    foldingCards.forEach((other) => { other.open = open; });
  };
  const onHeader = (event) => !event.target.closest("button");
  summary.addEventListener("click", (event) => {
    if (!(event.ctrlKey || event.metaKey) || !onHeader(event)) return;
    event.preventDefault();
    toggleAll();
  });
  summary.addEventListener("mousedown", (event) => {
    if (event.button === 1) event.preventDefault(); // no autoscroll
  });
  summary.addEventListener("auxclick", (event) => {
    if (event.button !== 1 || !onHeader(event)) return;
    event.preventDefault();
    toggleAll();
  });
});

resetLayers();
setActiveLayer(userLayers[0].id);
renderFeatureList();
applyLabelStyle(); // defaults; a saved map replaces them
syncDefaultInputs();
restoreProject();
resetHistory(); // the loaded map is the first step
