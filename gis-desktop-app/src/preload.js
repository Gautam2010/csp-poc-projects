const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('gisAPI', {
  importVector: () => ipcRenderer.invoke('vector:import'),
  exportVector: (payload) => ipcRenderer.invoke('vector:export', payload),
  importRaster: () => ipcRenderer.invoke('raster:import'),
  exportRaster: (payload) => ipcRenderer.invoke('raster:export', payload),
  getConfig: () => ipcRenderer.invoke('app:getConfig'),
  georefOpenWindow: () => ipcRenderer.invoke('georef:openWindow'),
  onGeorefResult: (callback) => ipcRenderer.on('georef:addLayer', (_event, result) => callback(result)),
  exportGeoreferencedGeoTiff: (payload) => ipcRenderer.invoke('georef:exportGeoTiff', payload),
  // Used by the in-canvas rubber-sheet georeferencing flow (main map) —
  // reuses the same main-process handler the standalone Georeferencer
  // window used, just invoked directly from the main window instead of a
  // second BrowserWindow.
  openGeorefImage: () => ipcRenderer.invoke('georef:openImage'),
  copyToClipboard: (text) => ipcRenderer.invoke('app:copyToClipboard', text),
});
