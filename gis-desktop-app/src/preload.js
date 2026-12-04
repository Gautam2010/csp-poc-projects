const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('gisAPI', {
  importVector: () => ipcRenderer.invoke('vector:import'),
  exportVector: (payload) => ipcRenderer.invoke('vector:export', payload),
  importRaster: () => ipcRenderer.invoke('raster:import'),
  exportRaster: (payload) => ipcRenderer.invoke('raster:export', payload),
  getConfig: () => ipcRenderer.invoke('app:getConfig'),
  georefOpenWindow: () => ipcRenderer.invoke('georef:openWindow'),
  onGeorefResult: (callback) => ipcRenderer.on('georef:addLayer', (_event, result) => callback(result)),
  copyToClipboard: (text) => ipcRenderer.invoke('app:copyToClipboard', text),
});
