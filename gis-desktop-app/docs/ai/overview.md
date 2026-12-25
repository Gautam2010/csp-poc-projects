# gis-desktop-app: overview

**Capital GIS Solution**, the Windows desktop GIS app (Electron) for map work on a city's survey data. It lives in the `gis-desktop-app/` folder of the `csp-poc-projects` repo, branch `master`. Version `0.1.0`.

## The system around it

```
gis-desktop-app ──► report-api…/cities        (database-reporting-tool-back-end: list of cities and their API addresses)
       └──────────► <city>-api…/v1            (survey-back-end, one per city, master-v2): sign-in, features, GIS tags
```

## How the city is chosen

- On the sign-in screen, the app loads the city list from `report-api…/cities` and shows each city's `nagarpalikaName`.
- The user picks a city and signs in at that city's `apiEndpoint` + `/auth/login`.
- The city address and login token are kept in `authState` (and `localStorage.RESOLVED_CITY_API_URL`). Every later call goes through `authFetch(path)` in `src/index.html`, which signs the user out on a 401.
- `src/env.js`: development and production both use the live `report-api.capitalsolutionpointpvtltd.in`. Override it with `REPORT_API_URL`.

## Calls it makes to the city API

Through `authFetch` in `src/index.html`:
- `/domain/info/WEB`, `/map-layer-config/`, `/questionnaire/getQuestionnaireListing`
- `/survey/getFeatures`, `/survey/getFeaturesInPolygon`
- `/survey/createNode`, `/survey/createPolygon`, `/survey/updateNodes`, `/survey/updateGISTagCoordinates`, `/survey/deleteFeature/:id`
- `/gis/update/:id`

These routes are in survey-back-end's `docs/ai/api.md`. Changing them there affects this app.

## What it does

- **Map** (Leaflet): city features and GIS tags. Draw and edit nodes and polygons, and save them to the city API.
- **Import and export:** vector files (GeoJSON, KML, Shapefile, GeoPackage…) and rasters (GeoTIFF through `georaster`), map export to image or PDF, **GeoPDF** import and export (`geoPdf.mjs`, `geoPdfImport.mjs`).
- **Geo-referencing** of scanned maps and images: its own window (`georeferencer.html`), with control points and polynomial or TPS fitting (`imageGeoref.js`, `vectorGeoref.js`).
- **Building and plot detection** from imagery: an ONNX model run with `onnxruntime-node` in a worker (`buildings.js`, `buildingWorker.js`, `buildingDetect.js`, `plotDetect.js`, `buildingOutlines.js`). The model is **downloaded on first use** from Hugging Face into the user's app-data folder.
- **Place search** through Photon (komoot), and area names.
- **gis-io-layer** (Python, GDAL/OGR and PROJ): heavier file conversions. Electron starts `gis_io_bridge.py` through `src/gisIoBridge.js`. It needs Python with GDAL installed (see `gis-io-layer/README.md`), and is bundled as an extra resource in the installer.

## Stack

- Electron, with plain JavaScript, HTML and CSS. There's **no framework and no bundler**: `src/index.html` (~6,700 lines) holds most of the screen code in `<script>` blocks.
- The main process is `src/main.js`. It provides file dialogs, import and export, geo-referencing and export through `ipcMain.handle(...)`, exposed to the page by `preload.js`.
- Leaflet, georaster, pdf-lib, pdfjs-dist, bootstrap-icons, onnxruntime-node.

## Running and building

| | |
|---|---|
| Install | `npm ci` (in `gis-desktop-app/`) |
| Run | `npm start`, or `npm run dev` / `start:dev` (`GIS_APP_ENV=development`) |
| Build | `npm run dist` → `dist/`: Windows **portable** and **NSIS installer** (electron-builder, appId `com.csp.gisdesktop`). Build it on Windows. |
| Python layer | `cd gis-io-layer` and follow its README. Tests are in `gis-io-layer/tests` (pytest). |
| Tests | Only the Python layer has tests |

The `npm` scripts use `set VAR=…&&`, so they work only in the Windows command prompt.
