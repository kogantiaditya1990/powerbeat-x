// The video player's controls (video.html) talk only to video.js.
const { contextBridge, ipcRenderer, webUtils } = require("electron");
const on = (ch) => (cb) => ipcRenderer.on(ch, (_e, v) => cb(v));
contextBridge.exposeInMainWorld("vp", {
  do: (what, ...args) => ipcRenderer.send("vp", what, ...args),
  hello: () => ipcRenderer.send("vp-hello"),
  onState: on("vp-state"),
  onNote: on("vp-note"),
  onLook: on("vp-look"),
  onPreview: on("vp-preview"),
  onHelp: on("vp-help"),
  onClosed: on("vp-closed"),
  onFound: on("vp-found"),
  // A file dropped on the player: its path on disk.
  pathOf: (file) => { try { return webUtils.getPathForFile(file); } catch { return ""; } }
});
