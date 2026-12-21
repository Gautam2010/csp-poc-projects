const { app, BrowserWindow, ipcMain, dialog, clipboard, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { GisIoBridge } = require('./gisIoBridge');
const { getConfig } = require('./env');
require('./buildings');

let mainWindow;
let georefWindow = null;
const gisIo = new GisIoBridge();

// Broad, GDAL-backed format support (the bridge opens anything GDAL can
// read, by content); these filters are just dialog conveniences, not what
// decides whether a file can actually be opened.
const VECTOR_IMPORT_FILTERS = [
  { name: 'Vector files', extensions: ['shp', 'gpkg', 'geojson', 'json', 'kml', 'gml', 'dxf', 'tab'] },
  { name: 'All files', extensions: ['*'] },
];

const VECTOR_EXPORT_FILTERS = [
  { name: 'GeoPackage', extensions: ['gpkg'] },
  { name: 'ESRI Shapefile', extensions: ['shp'] },
  { name: 'GeoJSON', extensions: ['geojson'] },
  { name: 'KML', extensions: ['kml'] },
];

const VECTOR_DRIVER_BY_EXTENSION = {
  '.gpkg': 'GPKG',
  '.shp': 'ESRI Shapefile',
  '.geojson': 'GeoJSON',
  '.json': 'GeoJSON',
  '.kml': 'KML',
};

const RASTER_IMPORT_FILTERS = [
  { name: 'Raster files', extensions: ['tif', 'tiff', 'img', 'jp2', 'png', 'jpg', 'jpeg', 'asc', 'bil'] },
  { name: 'All files', extensions: ['*'] },
];

const GEOREF_IMAGE_FILTERS = [
  { name: 'Images', extensions: ['tif', 'tiff', 'png', 'jpg', 'jpeg', 'bmp'] },
  { name: 'All files', extensions: ['*'] },
];

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#2b2b2b',
    icon: path.join(__dirname, 'logo/logo.png'),
    // VS Code-style: no native title bar / menu; the app's own menu bar is
    // the title bar and Windows draws min / max / close in its right end.
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#2d2d2d', symbolColor: '#cccccc', height: 32 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'index.html'));

  // With no application menu, keep the handy shortcuts: F12 dev tools,
  // Ctrl+R reload, Ctrl+Shift+I dev tools.
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const key = input.key.toLowerCase();
    if (key === 'f12' || (input.control && input.shift && key === 'i')) {
      mainWindow.webContents.toggleDevTools();
      event.preventDefault();
    } else if (input.control && key === 'r') {
      mainWindow.webContents.reload();
      event.preventDefault();
    }
  });
}

function createGeoreferencerWindow() {
  if (georefWindow && !georefWindow.isDestroyed()) {
    georefWindow.focus();
    return;
  }

  georefWindow = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 700,
    minHeight: 500,
    title: 'Georeferencer',
    backgroundColor: '#2b2b2b',
    parent: mainWindow,
    webPreferences: {
      preload: path.join(__dirname, 'georeferencerPreload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  georefWindow.loadFile(path.join(__dirname, 'georeferencer.html'));
  georefWindow.on('closed', () => {
    georefWindow = null;
  });
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null); // removes the native File/Edit/View bar
  createWindow();
  gisIo.start().catch((err) => console.error(err.message));

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  gisIo.stop();
});

ipcMain.handle('app:getConfig', () => getConfig(app));
ipcMain.handle('app:getVersion', () => app.getVersion());

ipcMain.handle('app:copyToClipboard', (_event, text) => {
  clipboard.writeText(String(text));
});

ipcMain.handle('vector:import', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Import Vector Layer',
    filters: VECTOR_IMPORT_FILTERS,
    properties: ['openFile'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;

  const filePath = result.filePaths[0];
  const opened = await gisIo.call('open_vector', { path: filePath });
  return { filePath, name: path.basename(filePath), driver: opened.driver, layers: opened.layers };
});

ipcMain.handle('vector:export', async (_event, { suggestedName, geojson }) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Export Vector Layer',
    defaultPath: suggestedName || 'layer.gpkg',
    filters: VECTOR_EXPORT_FILTERS,
  });
  if (result.canceled || !result.filePath) return null;

  const ext = path.extname(result.filePath).toLowerCase();
  const driver = VECTOR_DRIVER_BY_EXTENSION[ext] || 'GPKG';

  const report = await gisIo.call('export_vector', {
    geojson,
    out_path: result.filePath,
    driver,
  });
  return { filePath: result.filePath, driver, report };
});

ipcMain.handle('raster:import', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Import Raster Layer',
    filters: RASTER_IMPORT_FILTERS,
    properties: ['openFile'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;

  const filePath = result.filePaths[0];
  const opened = await gisIo.call('open_raster', { path: filePath });
  return {
    filePath,
    name: path.basename(filePath),
    driver: opened.driver,
    width: opened.width,
    height: opened.height,
    georeferenced: opened.georeferenced,
    bounds: opened.bounds,
    pngDataUrl: `data:image/png;base64,${opened.png_base64}`,
  };
});

ipcMain.handle('georef:openWindow', () => {
  createGeoreferencerWindow();
});

ipcMain.handle('georef:openImage', async (event) => {
  const ownerWindow = BrowserWindow.fromWebContents(event.sender) || mainWindow;
  const result = await dialog.showOpenDialog(ownerWindow, {
    title: 'Open Image to Georeference',
    filters: GEOREF_IMAGE_FILTERS,
    properties: ['openFile'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;

  const filePath = result.filePaths[0];
  const preview = await gisIo.call('open_image_preview', { path: filePath });
  return {
    filePath,
    name: path.basename(filePath),
    width: preview.width,
    height: preview.height,
    pngDataUrl: `data:image/png;base64,${preview.png_base64}`,
  };
});

// Any drawing or picture the page can't read by itself. Problems come back as
// { error }, worded for the user.
ipcMain.handle('georef:openSource', async (_event, filePath) => {
  if (!gisIo.proc) return { error: 'this format needs QGIS installed on this computer. Install QGIS, then restart the app' };
  try {
    return await gisIo.call('open_georef_source', { path: filePath });
  } catch (err) {
    console.error('Georeferencing source not opened', err);
    if (/\.dwg$/i.test(filePath)) return { error: 'this DWG version is not supported. In your CAD program, save it as DXF and try again' };
    if (/UnsupportedFormatError/.test(err.message)) return { error: 'the format is not supported, or the file is damaged' };
    return { error: err.message.replace(/^\w+(Error|Exception): /, '') };
  }
});

ipcMain.handle('georef:run', async (_event, { filePath, gcps, order }) => {
  const result = await gisIo.call('georeference_image', { path: filePath, gcps, order });
  return {
    width: result.width,
    height: result.height,
    bounds: result.bounds,
    pngDataUrl: `data:image/png;base64,${result.png_base64}`,
  };
});

// Relayed from the Georeferencer window's renderer once a result is ready,
// forwarded here to the main window so it can drop the layer on the map.
ipcMain.on('georef:completed', (_event, result) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('georef:addLayer', result);
  }
});

ipcMain.handle('georef:exportTiff', async (_event, { suggestedName, pngBase64, gcps, tps }) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Export Georeferenced GeoTIFF',
    defaultPath: suggestedName || 'georeferenced.tif',
    filters: [{ name: 'GeoTIFF', extensions: ['tif', 'tiff'] }],
  });
  if (result.canceled || !result.filePath) return null;
  return gisIo.call('export_georef_tiff', { png_base64: pngBase64, gcps, tps, out_path: result.filePath });
});

// rect and pageWidth are in the page's CSS pixels.
ipcMain.handle('raster:export', async (event, { suggestedName, rect, pageWidth }) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Export Current Screen',
    defaultPath: suggestedName || 'map-export.png',
    filters: [{ name: 'PNG Image', extensions: ['png'] }],
  });
  if (result.canceled || !result.filePath) return null;

  // Cut the map out of a picture of the whole window: capturePage(rect)
  // occasionally ignores the rect and returns the whole window anyway.
  const page = await event.sender.capturePage();
  const size = page.getSize();
  const scale = size.width / pageWidth;
  const x = Math.round(rect.x * scale);
  const y = Math.round(rect.y * scale);
  const image = page.crop({
    x,
    y,
    width: Math.min(Math.round(rect.width * scale), size.width - x),
    height: Math.min(Math.round(rect.height * scale), size.height - y),
  });
  if (image.isEmpty()) throw new Error('the screen could not be captured');
  await fs.promises.writeFile(result.filePath, image.toPNG());
  return { filePath: result.filePath };
});

const EXPORT_KINDS = {
  kml: { title: 'Export Loaded Vectors', filter: { name: 'KML', extensions: ['kml'] } },
  png: { title: 'Export Vectors Only', filter: { name: 'PNG Image', extensions: ['png'] } },
};

// Saves a file the page has already built: KML text or PNG bytes.
ipcMain.handle('export:save', async (_event, { kind, suggestedName, data }) => {
  const { title, filter } = EXPORT_KINDS[kind];
  const result = await dialog.showSaveDialog(mainWindow, { title, defaultPath: suggestedName, filters: [filter] });
  if (result.canceled || !result.filePath) return null;
  await fs.promises.writeFile(result.filePath, data);
  return { filePath: result.filePath };
});

// ---------- Dev live-reload (never runs in a packaged build) ----------
// Saving index.html / styles.css / georeferencer.html / preload scripts
// reloads the open windows; saving a main-process file (main.js, env.js,
// gisIoBridge.js) restarts the whole app.
if (!app.isPackaged) {
  const MAIN_PROCESS_FILES = new Set(['main.js', 'env.js', 'gisIoBridge.js', 'buildings.js']);
  let reloadTimer = null;
  fs.watch(__dirname, { recursive: true }, (_event, filename) => {
    if (!filename) return;
    const base = path.basename(filename);
    clearTimeout(reloadTimer); // editors often fire several events per save
    reloadTimer = setTimeout(() => {
      if (MAIN_PROCESS_FILES.has(base)) {
        app.relaunch();
        app.exit(0);
      } else {
        BrowserWindow.getAllWindows().forEach((w) => w.webContents.reloadIgnoringCache());
      }
    }, 150);
  });
}
