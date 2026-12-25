# gis-desktop-app (Capital GIS Solution)

The Windows Electron desktop GIS app of the property survey system. The user picks a city from `report-api…/cities` (database-reporting-tool-back-end) and signs in to that city's survey-back-end (`main`). All city calls go through `authFetch` in `src/index.html`.

**Branches:** `main` is live: servers and app builds use it. All work happens on `dev`: branch off `dev` and open PRs into `dev`. Changes reach `main` only through a `dev` → `main` PR. Never push to `main` directly.

Read `docs/ai/` first: `overview.md` (what it does, the API calls it makes), `modules.md` (which file does what), `conventions.md` (**read before editing**).

Rules: no hard-coded city or API address; native work through `ipcMain` in `main.js` plus `preload.js`; GDAL work in `gis-io-layer` (Python); plain JavaScript, no framework. Commands: `npm ci`, `npm start`, `npm run dist` (on Windows).
