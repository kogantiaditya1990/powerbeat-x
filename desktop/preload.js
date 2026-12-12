const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("pulseDesktop", {
  pickFiles: () => ipcRenderer.invoke("pick-files"),
  pickFolder: () => ipcRenderer.invoke("pick-folder"),
  scanFolder: (dir) => ipcRenderer.invoke("scan-folder", dir),
  readHead: (p) => ipcRenderer.invoke("read-head", p),
  readText: (p) => ipcRenderer.invoke("read-text", p),
  onMediaKey: (cb) => ipcRenderer.on("media-key", (_e, k) => cb(k))
});
