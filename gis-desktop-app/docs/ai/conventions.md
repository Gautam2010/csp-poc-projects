# gis-desktop-app: how to make changes

Branch off **`dev`** of `csp-poc-projects` and open PRs into **`dev`** (`main` is live and only changes through a `dev` → `main` PR), changing only files under `gis-desktop-app/` unless the task says otherwise.

## Follow the existing pattern

- **City API calls** only through `authFetch(path, options)` in `src/index.html`. Never write a city address.
- **File system, dialogs and native work** belong in the main process: add an `ipcMain.handle('area:action', …)` in `main.js`, expose it in `preload.js`, and call it from the page. The page never uses Node directly.
- **Heavy GIS conversions** belong in `gis-io-layer` (Python), called through `gisIoBridge.js`. Keep `gis_io/` free of any UI code.
- **No framework or bundler:** keep plain JavaScript. New features go in their own `src/<feature>.js` file where possible, not into `index.html`.

## Rules

1. **Every city:** never hard-code a city or API address. Cities come from `report-api…/cities`.
2. **API compatibility:** if a change needs new survey-back-end routes or fields, the back-end change goes out first (to every city), and the app should cope while a city doesn't have it yet.
3. **Windows only:** installers are built with `npm run dist` on Windows. Keep paths Windows-safe, and use `path.join`.
4. **Installer size:** don't bundle large files. Models are downloaded at first use, as `buildings.js` does.
5. **Never commit** `dist/`, `.env` files, downloaded models or user data.

## Before opening a PR

- `npm ci` and `npm start` start the app without errors in the console.
- If `gis-io-layer` changed: its pytest tests pass.
- Note in the PR any survey-back-end routes the change depends on.
- Update `docs/ai/` if you added features or IPC handlers.
