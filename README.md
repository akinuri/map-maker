# Map Maker

A simple map drawing tool that runs in the browser. Draw points, lines and areas on a real map, style them, group them in layers, and export them as GeoJSON.

**Try it:** https://akinuri.github.io/map-maker/

## Features

- **Draw** points, lines and areas, then move them or drag their corners.
- **Text**: place free text anywhere on the map (multi-line), with its own colour, size, weight and outline.
- **Style** each shape: stroke colour, width and opacity, and fill colour and opacity for areas. Stroke and fill can each be turned off. New shapes start with a default style you set in Settings (or copy from a shape).
- **Named styles**: save a shape's style under a name (Road, Building…) and give it to other shapes. Edit the style (or update it from a shape) and every shape using it follows.
- **Layers**: group shapes into layers, or keep them outside any layer. Show or hide them, rename them, and drag shapes to reorder them. The list order is the drawing order: the top of the list is drawn in front.
- **Measurements**: an area's size and perimeter, a line's length, a point's coordinates; live while you reshape.
- **Names on the map**: show shape names as labels (Settings: Names on map), set their size, colour, weight and outline, and turn them off for single shapes.
- **Background**: street map or satellite imagery, with adjustable opacity and a background colour behind it.
- **Find a place** by name or by `lat, lon`, or jump to your own location.
- **Focus** (F) zooms to the selected shape, or to all shapes.
- **Undo / redo** (Ctrl+Z, Ctrl+Shift+Z) for shape and layer edits.
- **Screenshot** (camera button): a PNG of all your shapes at the current zoom, cropped to them with a margin, even when they don't fit on screen. Shift+click for the map as shown.
- **Export and import the whole map** in one file: shapes, layers, settings and the view. The file is GeoJSON, so other tools can read its shapes (styles use the common [simplestyle](https://github.com/mapbox/simplestyle-spec) properties, and each shape's layer is saved as `mapLayer`). Importing other GeoJSON adds its shapes to your map.

## Your data

Your map is saved automatically in this browser's local storage. It isn't uploaded anywhere, and it won't follow you to another browser or device. To keep a copy or move it, use **Export**, then **Import** the file elsewhere: the map opens exactly as it was.

## Running it locally

There is no build step. Serve the folder with any static file server (e.g. `npx serve .` or `python -m http.server`) and open it. Opening `index.html` directly also works, except for "find my location", which needs `http(s)`. An internet connection is needed for the map tiles, place search and the libraries, which load from a CDN.

Built with [Leaflet](https://leafletjs.com/), [Leaflet-Geoman](https://geoman.io/) and [Tippy.js](https://atomiks.github.io/tippyjs/).

## Credits

Map data and place search © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), search via [Nominatim](https://nominatim.org/). Satellite imagery © [Esri](https://www.esri.com/): Esri, Vantor, Earthstar Geographics, and the GIS User Community.

## Screenshot

![Map Maker with a park area selected (its measurements and stroke and fill settings in the card), a text and name labels on the map, two layers plus loose shapes in the Layers card, and the Settings card open](docs/screenshot.webp)
