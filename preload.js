const { contextBridge, ipcRenderer } = require('electron');

// Expose a tiny, safe API to index.html.
// The web page can ask the main process to launch known dock targets,
// read basic system stats, but it cannot run arbitrary system commands.
contextBridge.exposeInMainWorld('dockApi', {
  launch: (target) => ipcRenderer.invoke('dock:launch', target),
  getIcons: () => ipcRenderer.invoke('dock:get-icons'),
  getSystemStats: () => ipcRenderer.invoke('dock:get-system-stats'),
  getAppStatus: () => ipcRenderer.invoke('dock:get-app-status'),
  getWifiStatus: () => ipcRenderer.invoke('dock:get-wifi-status'),
  getPlacement: () => ipcRenderer.invoke('dock:get-placement'),
  setMousePassthrough: (shouldPassthrough) => ipcRenderer.send('dock:set-mouse-passthrough', shouldPassthrough),
  getAppWindows: (appName) => ipcRenderer.invoke('dock:get-app-windows', appName),
  focusWindow: (handle) => ipcRenderer.invoke('dock:focus-window', handle),
  getMediaState: () => ipcRenderer.invoke('dock:get-media-state'),
  controlMedia: (action) => ipcRenderer.invoke('dock:media-control', action),
  onPlacementUpdated: (callback) => {
    ipcRenderer.on('dock:placement-updated', (_event, placement) => {
      callback(placement);
    });
  },
  onMediaUpdated: (callback) => {
    ipcRenderer.on('dock:media-updated', (_event, state) => {
      callback(state);
    });
  }
});
