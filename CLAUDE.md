# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Running

No build step, package manager, linter or test suite. It is a static site: `index.html` loads `styles.css` and `app.js` plus CDN libraries (Leaflet 1.9.4, Leaflet-Geoman free 2.18.3, Popper 2.11.8, Tippy 6.3.7 from unpkg). Open `index.html` in a browser, or serve the folder (e.g. `npx serve .` or `python -m http.server`) so geolocation and fetch behave as they do on a real origin. Internet access is needed for libraries, map tiles and place search.

## Commits

Commit messages follow `git.md`: `(type) scope: description`, e.g. `(fix) import: skip unsupported features`. Types include `feat`, `fix`, `refactor`, `docs`, `ui`, `ux`, `deps` and `chore`.

When to commit: if the work is a single change, **don't commit it**. Leave it in the working tree so the owner can try it and ask for adjustments, which then belong to the same change. If the work splits into several logical changes, commit each one separately.

## Architecture (current state)

All logic is in one script, `app.js`, run as a classic (non-module) script against the globals `L` and `tippy`.

- **Map and basemaps**: one `L.map("map")` in geographic CRS. `basemaps` holds OSM streets and Esri World Imagery; `setBasemap()` swaps them and syncs the toggle buttons.
- **Naming**: "layer" means two things. In code, `layer` / `leafletLayer` is a Leaflet layer (one shape), and `userLayer` is a layer the user sees in the Layers card.
- **User layers**: `userLayers` (list order) holds `{ id, name, visible, collapsed, group }`, where `group` is an `L.featureGroup` that is on the map only while the layer is visible. `activeLayerId` is where new shapes go: `setActiveLayer()` points Geoman's global `layerGroup` at that group, and only toggles CSS classes (a re-render would break double-click rename). Layers can be shown and hidden, renamed and deleted (with their shapes, after a confirm), but not reordered.
- **Feature model**: each shape is a Leaflet layer in its user layer's `group`, tracked in the `records` Map (`id → { id, kind, color, name, layer, layerId, hidden, properties }`). `kind` is `Point` / `Line` / `Area` and comes from the layer class (`featureType`). `updateFeatureProperties()` mirrors record fields onto `layer.feature.properties`, which is what `getGeoJSON()` serializes. **Any change to a record must call `updateFeatureProperties` (and `saveProject`), or export and persistence will go stale.** Move shapes between layers only with `moveFeatureToLayer()`, and hide or show them only with `setFeatureVisible()`: a hidden shape stays in `records` and in the list, but is taken out of its layer's group.
- **Adding shapes**: everything goes through `addFeature(layer, properties, layerId)` (from Geoman `pm:create`, restore and import). An unknown `layerId` means the active layer. It assigns id, name and color, attaches click/edit listeners, and applies the current edit or move mode (`applyInteractionMode`). Points use a `L.divIcon` (`markerIcon`), not the default marker image.
- **Interaction modes**: `interactionMode` is `"select"`, `"move"` (Geoman global drag), `"edit"` (Geoman global edit) or `null` while a draw tool is active. `setInteractionMode()` always turns off drawing and the previous global mode first. The draw buttons use `data-mode` (the Geoman shape names `Marker` / `Line` / `Polygon`), and the mode toggles use `data-interaction-mode`.
- **Layout**: the look follows the owner's interior-design app (`C:\Users\Noreh\Desktop\interior-design`): the map fills the window, with frosted floating panels on top of it, never a dashboard-style sidebar. The left `.tools` bar holds modes and draw tools, the top `.toolbar` holds file actions, search and the background switch, and the right `.panel` holds the cards. Every element with a `title` gets a Tippy tooltip from `initTooltips()`, and a trailing `(Key)` in the title is shown as a key badge. Transient messages go through `showStatus()`, which clears them itself.
- **UI rendering**: `renderFeatureList()` rebuilds the whole Layers card (layers with their shapes nested), re-runs `initTooltips` on it (destroying the old instances first) and calls `updateProperties()`. It is called after every mutation; there is no diffing. DOM references are gathered once in `elements`. Shape rows can be dragged onto a layer (`draggedFeatureId`, HTML5 drag and drop).
- **Persistence**: `saveProject()` debounces (250 ms) a write to `localStorage["mapmaker.project.v1"]` (the key keeps its old name) with `{ version: 2, basemap, center, zoom, layers, activeLayer, features }`. Each saved feature has `layerId`, and `mapHidden: true` if it is hidden (saved projects only, not export). `loadProject()` also reads version 1 (no layers), putting its shapes into one layer.
- **GeoJSON import/export**: import skips invalid features (`validFeature`: Point, LineString, Polygon and their Multi- forms, closed rings, lon/lat in range), gives each feature a fresh id and *adds* it to the current map. Export downloads `getGeoJSON()` as `mapmaker.geojson`. The user layer goes in the `mapLayer` property, not `layer`, because OSM data uses `layer` for bridge and tunnel levels. Import puts each shape into the layer named by `mapLayer` (creating it if needed), or else into the active layer.
- **Framing**: zoom to shapes with `frameLayers()`, not a bare `fitBounds`. It uses `viewPadding()`, which measures the floating bars and cards so shapes don't land behind them. Focus (button or F) frames the selected shape, or else every visible shape. Import frames what it added.
- **Place search**: Nominatim (`jsonv2`, limit 1), throttled to 1 request per second through `lastPlaceSearchAt` to follow Nominatim's usage policy. `parseCoordinates` handles direct `lat, lon` input before any network call.

The help dialog in `index.html` holds the OSM/Nominatim and Esri attribution; keep it accurate if tile or search providers change.
