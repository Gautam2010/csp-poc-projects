const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('georefAPI', {
  openImage: () => ipcRenderer.invoke('georef:openImage'),
  run: (payload) => ipcRenderer.invoke('georef:run', payload),
  submitResult: (result) => ipcRenderer.send('georef:completed', result),
});
