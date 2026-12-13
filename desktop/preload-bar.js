const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("player", {
  go: (what, value) => ipcRenderer.send("bar-do", what, value),
  hold: (on) => ipcRenderer.send("bar-hold", !!on),
  onState: (cb) => ipcRenderer.on("bar-state", (_e, s) => cb(s)),
  onLevels: (cb) => ipcRenderer.on("bar-levels", (_e, l) => cb(l)),
  onOpen: (cb) => ipcRenderer.on("bar-open", (_e, v) => cb(v))
});
