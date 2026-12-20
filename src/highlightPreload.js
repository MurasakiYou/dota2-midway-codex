const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('highlightBridge', {
  onUpdateHits: (cb) => ipcRenderer.on('highlight:updateHits', (_, hits) => cb(hits)),
});
