# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Running

No build step, package manager, linter or test suite. It is a static site: `index.html` loads `styles.css` and `app.js` plus CDN libraries (Leaflet 1.9.4, Leaflet-Geoman free 2.18.3, Popper 2.11.8, Tippy 6.3.7 from unpkg). Open `index.html` in a browser, or serve the folder (e.g. `npx serve .` or `python -m http.server`) so geolocation and fetch behave as they do on a real origin. Internet access is needed for libraries, map tiles and place search.

## Commits

Commit messages follow `git.md`: `(type) scope: description`, e.g. `(fix) import: skip unsupported features`. Types include `feat`, `fix`, `refactor`, `docs`, `ui`, `ux`, `deps` and `chore`. Use one commit per logical change.

## Architecture (current state)

All logic is in one script, `app.js`, run as a classic (non-module) script against the globals `L` and `tippy`.

- **Map and basemaps**: one `L.map("map")` in geographic CRS. `basemaps` holds OSM streets and Esri World Imagery; `setBasemap()` swaps them and syncs the toggle buttons.
- **Feature model**: every drawn or imported shape is a Leaflet layer in the shared `featureGroup`, tracked in the `records` Map (`id → { id, kind, color, name, layer, properties }`). `kind` is `Point` / `Line` / `Area` and comes from the layer class (`featureType`). `updateFeatureProperties()` mirrors record fields onto `layer.feature.properties`, so `featureGroup.toGeoJSON()` is the serialization of record state. **Any change to a record must call `updateFeatureProperties` (and `saveProject`), or export and persistence will go stale.**
- **Adding shapes**: everything goes through `addFeature(layer, properties)` (from Geoman `pm:create`, restore and import). It assigns id, name and color, attaches click/edit listeners, and enables edit or drag if that mode is on. Points use a `L.divIcon` (`markerIcon`), not the default marker image.
- **Interaction modes**: `interactionMode` is `"select"`, `"move"` (Geoman global drag), `"edit"` (Geoman global edit) or `null` while a draw tool is active. `setInteractionMode()` always turns off drawing and the previous global mode first. The draw buttons use `data-mode` (the Geoman shape names `Marker` / `Line` / `Polygon`), and the mode toggles use `data-interaction-mode`.
- **Layout**: the look follows the owner's interior-design app (`C:\Users\Noreh\Desktop\interior-design`): the map fills the window, with frosted floating panels on top of it, never a dashboard-style sidebar. The left `.tools` bar holds modes and draw tools, the top `.toolbar` holds file actions, search and the background switch, and the right `.panel` holds the cards. Every element with a `title` gets a Tippy tooltip from `initTooltips()`, and a trailing `(Key)` in the title is shown as a key badge. Transient messages go through `showStatus()`, which clears them itself.
- **UI rendering**: `renderFeatureList()` rebuilds the whole sidebar list and calls `updateProperties()`. It is called after every mutation; there is no diffing. DOM references are gathered once in `elements`.
- **Persistence**: `saveProject()` debounces (250 ms) a write to `localStorage["mapmaker.project.v1"]` with `{ version: 1, basemap, center, zoom, features }`. `restoreProject()` / `loadProject()` reject anything that is not `version === 1`.
- **GeoJSON import/export**: import validates strictly (`validGeometry`: Point, LineString and Polygon only, closed rings, lon/lat in range), gives each feature a fresh id and *adds* it to the current map. Export downloads `featureGroup.toGeoJSON()` as `mapmaker.geojson`.
- **Place search**: Nominatim (`jsonv2`, limit 1), throttled to 1 request per second through `lastPlaceSearchAt` to follow Nominatim's usage policy. `parseCoordinates` handles direct `lat, lon` input before any network call.

The help dialog in `index.html` holds the OSM/Nominatim and Esri attribution; keep it accurate if tile or search providers change.
