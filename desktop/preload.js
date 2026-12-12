const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("pulseDesktop", {
  version: (process.argv.find((a) => a.startsWith("--app-version=")) || "").slice(14),
  pickFiles: () => ipcRenderer.invoke("pick-files"),
  pickFolder: () => ipcRenderer.invoke("pick-folder"),
  scanFolder: (dir) => ipcRenderer.invoke("scan-folder", dir),
  readHead: (p) => ipcRenderer.invoke("read-head", p),
  readText: (p) => ipcRenderer.invoke("read-text", p),
  trashPlaylist: (p) => ipcRenderer.invoke("trash-playlist", p),
  setLook: (light, bg) => ipcRenderer.send("set-look", light, bg),
  compact: process.argv.includes("--compact"),
  setCompact: (on) => ipcRenderer.invoke("set-compact", on),
  getEdge: () => ipcRenderer.invoke("get-edge"),
  setEdge: (o) => ipcRenderer.invoke("set-edge", o),
  holdEdge: (on) => ipcRenderer.send("edge-hold", on),
  onEdge: (cb) => ipcRenderer.on("edge", (_e, info) => cb(info)),
  onMediaKey: (cb) => ipcRenderer.on("media-key", (_e, k) => cb(k))
});
