const { contextBridge, ipcRenderer } = require('electron');

// Expose a tiny, safe API to index.html.
// The web page can ask the main process to launch known dock targets,
// read basic system stats, but it cannot run arbitrary system commands.
contextBridge.exposeInMainWorld('dockApi', {
  launch: (target) => ipcRenderer.invoke('dock:launch', target),
  getIcons: () => ipcRenderer.invoke('dock:get-icons'),
  getSystemStats: () => ipcRenderer.invoke('dock:get-system-stats'),
  setDockMode: (mode) => ipcRenderer.invoke('dock:set-mode', mode),
  getAppWindows: (appName) => ipcRenderer.invoke('dock:get-app-windows', appName),
  focusWindow: (handle) => ipcRenderer.invoke('dock:focus-window', handle),
  getMediaState: () => ipcRenderer.invoke('dock:get-media-state'),
  controlMedia: (action) => ipcRenderer.invoke('dock:media-control', action),
  onMediaUpdated: (callback) => {
    ipcRenderer.on('dock:media-updated', (_event, state) => {
      callback(state);
    });
  }
});
