// The video player's controls (video.html) talk only to video.js.
const { contextBridge, ipcRenderer } = require("electron");
const on = (ch) => (cb) => ipcRenderer.on(ch, (_e, v) => cb(v));
contextBridge.exposeInMainWorld("vp", {
  do: (what, ...args) => ipcRenderer.send("vp", what, ...args),
  hello: () => ipcRenderer.send("vp-hello"),
  onState: on("vp-state"),
  onNote: on("vp-note"),
  onLook: on("vp-look"),
  onPreview: on("vp-preview"),
  onHelp: on("vp-help"),
  onClosed: on("vp-closed")
});
