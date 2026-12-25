# gis-desktop-app: where things are

| File | Contents |
|---|---|
| `src/main.js` | The Electron main process: windows, file dialogs, IPC handlers (`app:*`, `vector:import/export`, `raster:import/export`, `georef:*`, `export:save`) |
| `src/preload.js`, `src/georeferencerPreload.js` | What the main window and the geo-referencer window can call in the main process |
| `src/env.js` | Development and production settings (`reportApiUrl`) |
| `src/index.html` | **The main screen and most of the app logic**: sign-in and city picker (around line 3,700), `authFetch` (around line 1,320), map, layers, drawing and editing, saving to the API, panels. Search it by function name. |
| `src/styles.css`, `src/layout.js` | Styling and layout |
| `src/georeferencer.html`, `src/imageGeoref.js`, `src/vectorGeoref.js` | The geo-referencing window and its maths |
| `src/buildings.js`, `buildingWorker.js`, `buildingDetect.js`, `buildingOutlines.js`, `plotDetect.js` | Building and plot detection with the ONNX model |
| `src/geoPdf.mjs`, `src/geoPdfImport.mjs`, `src/mapExport.js` | GeoPDF and map export, GeoPDF import |
| `src/placeSearch.js`, `src/areaNames.js` | Place search (Photon), area names |
| `src/gisIoBridge.js` | Starts and talks to the Python `gis-io-layer` |
| `gis-io-layer/` | Python GDAL/OGR layer: `gis_io/` (vector, raster, export, CRS, detect, drivers), `gis_io_bridge.py`, `tests/`, `SUPPORT_MATRIX.md` |
| `sample-data/` | Sample GIS files for testing imports |
| `src/img`, `src/gif`, `src/logo` | Images |
