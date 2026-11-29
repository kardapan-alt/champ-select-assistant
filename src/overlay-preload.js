const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('overlay', {
  onBadges: cb => ipcRenderer.on('overlay-badges', (_e, badges) => cb(badges)),
});
