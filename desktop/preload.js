const { contextBridge, ipcRenderer, webUtils } = require("electron");
const { pathToFileURL } = require("url");
contextBridge.exposeInMainWorld("pulseDesktop", {
  version: (process.argv.find((a) => a.startsWith("--app-version=")) || "").slice(14),
  pickFiles: () => ipcRenderer.invoke("pick-files"),
  pickFolder: () => ipcRenderer.invoke("pick-folder"),
  scanFolder: (dir, rules, from) => ipcRenderer.invoke("scan-folder", dir, rules, from),
  subfolders: (dir) => ipcRenderer.invoke("list-subfolders", dir),
  loadLibrary: () => ipcRenderer.invoke("load-library"),
  saveLibrary: (tracks) => ipcRenderer.invoke("save-library", tracks),
  saveCover: (bytes, type) => ipcRenderer.invoke("save-cover", bytes, type),
  loadSession: () => ipcRenderer.invoke("load-session"),
  saveSession: (text) => ipcRenderer.invoke("save-session", text),
  savePosition: (text) => ipcRenderer.invoke("save-position", text),
  saveNow: (tracks, session, position) => ipcRenderer.sendSync("save-now", tracks, session, position),
  missingFiles: (paths) => ipcRenderer.invoke("missing-files", paths),
  // A dropped file with its place on disk, so it can be found again at the next start.
  droppedFile: (f) => { const p = webUtils.getPathForFile(f); return p ? { name: f.name, path: p, url: pathToFileURL(p).href, size: f.size, mtime: Math.floor(f.lastModified) } : null; },
  // Export and import (backup.js). Each answers { ok } or { error }.
  backup: (what, ...args) => (["save", "open", "prepare", "apply"].includes(what) ? ipcRenderer.invoke("backup-" + what, ...args) : null),
  // Import and export of single playlists (playlist-files.js). open(library), save(options, playlists).
  // The taskbar and the tray (taskbar.js): taskbar("state", {has, playing, cur, dur, title, artist}) or taskbar("tray", "off" | "on" | "close").
  taskbar: (what, data) => (["state", "tray", "discord"].includes(what) ? ipcRenderer.send("taskbar", what, data) : null),
  discordAvailable: ipcRenderer.sendSync("discord-available"), // the build has a Discord application ID (discord.js)
  onMedia: (cb) => ipcRenderer.on("media-do", (_e, what, value) => cb(what, value)),
  // The phone remote (remote.js): "start", "stop", "renew" (a new secret link) or "info".
  remote: (what) => (["start", "stop", "renew", "info"].includes(what) ? ipcRenderer.invoke("remote", what) : null),
  // Internet radio (radio.js): find("top" | "country" | "search" | "tags", arg), click(station id).
  radio: (what, ...args) => (["find", "click"].includes(what) ? ipcRenderer.invoke("radio-" + what, ...args) : null),
  // The library updates itself (watch.js): the music folders to watch, and a call when something in them changed.
  watchFolders: (dirs) => ipcRenderer.invoke("watch-folders", dirs),
  onLibraryChanged: (cb) => ipcRenderer.on("library-changed", () => cb()),
  // The tag editor (tags.js): read(paths), write(paths, changes, cover), pickCover().
  tags: (what, ...args) => (["read", "write", "pick-cover"].includes(what) ? ipcRenderer.invoke("tags-" + what, ...args) : null),
  // Lyrics from LRCLIB (lyrics.js): find(song, {save}), wrong(song).
  lyrics: (what, ...args) => (["find", "wrong"].includes(what) ? ipcRenderer.invoke("lyrics-" + what, ...args) : null),
  playlists: (what, ...args) => (["open", "save"].includes(what) ? ipcRenderer.invoke("playlists-" + what, ...args) : null),
  // Online extras (online.js). Each answers { ok } or { error }.
  findCovers: (words) => ipcRenderer.invoke("find-covers", words),
  getCover: (url) => ipcRenderer.invoke("get-cover", url),
  headphones: () => ipcRenderer.invoke("headphones"),
  headphoneEq: (path) => ipcRenderer.invoke("headphone-eq", path),
  lastfm: (what, ...args) => (["state", "start", "finish", "forget", "now", "play", "page"].includes(what) ? ipcRenderer.invoke("fm-" + what, ...args) : null),
  readSample: (path) => ipcRenderer.invoke("read-sample", path),
  readHead: (p) => ipcRenderer.invoke("read-head", p),
  readText: (p) => ipcRenderer.invoke("read-text", p),
  trashPlaylist: (p) => ipcRenderer.invoke("trash-playlist", p),
  trashSongs: (paths) => ipcRenderer.invoke("trash-songs", paths),
  setLook: (light, bg) => ipcRenderer.send("set-look", light, bg),
  compact: ipcRenderer.sendSync("is-compact"),
  setCompact: (on) => ipcRenderer.invoke("set-compact", on),
  // The thin bar at the top of the screen (bar.js).
  bar: ipcRenderer.sendSync("is-bar"),
  setBar: (on, how) => ipcRenderer.invoke("set-bar", on, how),
  toBar: (what, data) => ipcRenderer.send("bar-show", what, data),
  onBar: (cb) => ipcRenderer.on("bar-do", (_e, what, value) => cb(what, value)),
  getEdge: () => ipcRenderer.invoke("get-edge"),
  setEdge: (o) => ipcRenderer.invoke("set-edge", o),
  holdEdge: (on) => ipcRenderer.send("edge-hold", on),
  onEdge: (cb) => ipcRenderer.on("edge", (_e, info) => cb(info)),
  onMediaKey: (cb) => ipcRenderer.on("media-key", (_e, k) => cb(k)),
  takeOpened: () => ipcRenderer.invoke("take-opened"),
  onOpenFiles: (cb) => ipcRenderer.on("open-files", (_e, o) => cb(o)),
  defaultApps: () => ipcRenderer.invoke("default-apps"),
  // The video library (videos.js). get, rescan, add-folder, remove-folder(dir), hide(dir, on); and for one video show, rename, trash.
  videos: (what, ...args) => (["get", "rescan", "add-folder", "remove-folder", "hide", "prefs", "set-prefs", "set-key", "key-page", "forget", "add-share", "open-share", "link-check", "link-forget", "servers", "browse", "ytdl", "ytdl-get", "ytdl-update", "ytdl-remove"].includes(what) ? ipcRenderer.invoke("videos-" + what, ...args) : null),
  video: (what, ...args) => (["show", "rename", "trash"].includes(what) ? ipcRenderer.invoke("video-" + what, ...args) : null),
  onVideosChanged: (cb) => ipcRenderer.on("videos-changed", () => cb()),
  // The video player (video.js). look: the app's colours for its controls.
  playVideo: (items, at, look) => ipcRenderer.invoke("video-play", items, at, look),
  videoKey: (k) => ipcRenderer.send("video-key", k),
  videoSound: (snd) => ipcRenderer.send("video-sound", snd),
  prepareVideo: () => ipcRenderer.send("video-prepare"),
  videoLook: (look) => ipcRenderer.send("video-look", look),
  closeVideo: () => ipcRenderer.send("video-close"),
  videoGpus: () => ipcRenderer.invoke("video-gpus"),
  videoPrefsChanged: () => ipcRenderer.send("video-prefs-changed"),
  onVideo: (cb) => ipcRenderer.on("video", (_e, what, data) => cb(what, data)),
  // Licensing (license.js): "personal" or "paid"; the status, activate(key), contact(kind), copy-pc, update-install, update-check.
  edition: ipcRenderer.sendSync("licence-edition"),
  licence: (what, ...args) => (["status", "activate", "contact", "copy-pc", "update-install", "update-check"].includes(what) ? ipcRenderer.invoke("licence-" + what, ...args) : null),
  onLicence: (cb) => ipcRenderer.on("licence", (_e, s) => cb(s))
});
