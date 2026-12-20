const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('codexBridge', {
  getInitState: () => ipcRenderer.invoke('app:getInitState'),
  updateUnlocked: (list) => ipcRenderer.invoke('state:updateUnlocked', list),
  updateSettings: (partial) => ipcRenderer.invoke('state:updateSettings', partial),

  getGsiStatus: () => ipcRenderer.invoke('gsi:getStatus'),
  installGsiConfig: () => ipcRenderer.invoke('gsi:installConfig'),
  removeGsiConfig: () => ipcRenderer.invoke('gsi:removeConfig'),
  simulatePayload: (payload) => ipcRenderer.invoke('gsi:simulatePayload', payload),
  clearSimulation: () => ipcRenderer.invoke('gsi:clearSimulation'),

  setWindowMode: (overlay) => ipcRenderer.invoke('window:setMode', overlay),
  setAlwaysOnTop: (pin) => ipcRenderer.invoke('window:setAlwaysOnTop', pin),
  setClickThrough: (enabled) => ipcRenderer.invoke('window:setClickThrough', enabled),
  hoverInteractiveZone: (hovering) => ipcRenderer.send('window:hoverInteractiveZone', hovering),

  minimize: () => ipcRenderer.send('window:minimize'),
  maximizeToggle: () => ipcRenderer.send('window:maximizeToggle'),
  close: () => ipcRenderer.send('window:close'),
  quitCompletely: () => ipcRenderer.send('app:quitCompletely'),
  showInFolder: (p) => ipcRenderer.send('shell:openPath', p),

  getScannerDisplays: () => ipcRenderer.invoke('scanner:getDisplays'),
  setScannerOverlay: (opts) => ipcRenderer.invoke('scanner:setOverlay', opts),
  pushScannerHits: (hits) => ipcRenderer.send('scanner:pushHits', hits),

  onGsiUpdate: (cb) => ipcRenderer.on('gsi:update', (_, data) => cb(data)),
  onProcessUpdate: (cb) => ipcRenderer.on('gsi:process', (_, data) => cb(data)),
  onModeChanged: (cb) => ipcRenderer.on('window:modeChanged', (_, data) => cb(data)),
  onClickThroughChanged: (cb) => ipcRenderer.on('window:clickThroughChanged', (_, data) => cb(data)),
  onSettingsUpdated: (cb) => ipcRenderer.on('state:settingsUpdated', (_, data) => cb(data)),
});
