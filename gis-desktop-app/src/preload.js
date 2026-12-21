const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('gisAPI', {
  importVector: () => ipcRenderer.invoke('vector:import'),
  exportVector: (payload) => ipcRenderer.invoke('vector:export', payload),
  importRaster: () => ipcRenderer.invoke('raster:import'),
  exportRaster: (payload) => ipcRenderer.invoke('raster:export', payload),
  saveExport: (payload) => ipcRenderer.invoke('export:save', payload),
  hasBuildingModel: () => ipcRenderer.invoke('buildings:hasModel'),
  downloadBuildingModel: () => ipcRenderer.invoke('buildings:downloadModel'),
  fetchMapTile: (url) => ipcRenderer.invoke('buildings:fetchTile', url),
  detectBuildings: (picture) => ipcRenderer.invoke('buildings:detect', picture),
  cancelBuildings: () => ipcRenderer.invoke('buildings:cancel'),
  onBuildingProgress: (callback) => ipcRenderer.on('buildings:progress', (_event, p) => callback(p)),
  getConfig: () => ipcRenderer.invoke('app:getConfig'),
  georefOpenWindow: () => ipcRenderer.invoke('georef:openWindow'),
  onGeorefResult: (callback) => ipcRenderer.on('georef:addLayer', (_event, result) => callback(result)),
  openGeorefSource: (file) => ipcRenderer.invoke('georef:openSource', webUtils.getPathForFile(file)),
  exportGeorefTiff: (payload) => ipcRenderer.invoke('georef:exportTiff', payload),
  copyToClipboard: (text) => ipcRenderer.invoke('app:copyToClipboard', text),
  getAppVersion: () => ipcRenderer.invoke('app:getVersion'),
});
