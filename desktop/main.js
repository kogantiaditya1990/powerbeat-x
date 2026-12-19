// Windows desktop shell for PowerBeat X. Loads the same index.html as the web version
// and gives it native file/folder access through preload.js.
const { app, BrowserWindow, ipcMain, dialog, globalShortcut, Menu, shell, nativeTheme, screen, clipboard, powerMonitor } = require("electron");
// One copy of the app at a time: opening a file while it runs hands the file to the running copy,
// which is told before anything else here loads, so the second copy quits at once.
const first = app.requestSingleInstanceLock();
if (!first) app.exit(0);
const path = require("path");
const fs = require("fs/promises");
const { readFileSync, writeFileSync } = require("fs");
const { pathToFileURL } = require("url");
const { createEdge, cleanEdge } = require("./edge");
const { createBar, cleanBar } = require("./bar");
const library = require("./library");
const online = require("./online");
const backup = require("./backup");
const videos = require("./videos");
const folders = require("./folders");
const video = require("./video");
const licence = require("./license");
const { checkLicense, machineCode } = require("./license-core");
const LICENCE_PUBLIC_KEY = require("./license-key");
const { initUpdates, checkForUpdates, installUpdate, updateStatus } = require("./updates");
const playlistFiles = require("./playlist-files");
const lyrics = require("./lyrics");
const tags = require("./tags");
const watch = require("./watch");
const radio = require("./radio");
const { createTaskbar } = require("./taskbar");
const { createRemote } = require("./remote");
const discord = require("./discord").createDiscord();

const AUDIO = /\.(mp3|m4a|aac|flac|ogg|oga|opus|wav|webm|mp4|weba|lrc|m3u8?)$/i; // music, lyrics and playlists
let win, edge;
const bar = createBar({ onClose: () => win && win.close() });

// Files opened from Explorer, "Open with" or the command line go to the music or the video side by their type.
const SONG = /\.(mp3|m4a|aac|flac|ogg|oga|opus|wav|weba|m3u8?|lrc)$/i;
const VIDEO = /\.(mp4|m4v|mkv|avi|wmv|mov|webm|ts|m2ts|mts|flv|f4v|3gp|3g2|vob|mpg|mpeg|ogv|asf|rm|rmvb|divx)$/i;
const SUBTITLE = /\.(srt|ass|ssa|vtt|sub|idx|sup)$/i;
const noFiles = () => ({ audio: [], video: [], subs: [] });
let waiting = noFiles(), pageReady = false;
// The file arguments of a start: everything after the app itself that is not a switch.
const fileArgs = (argv, cwd) => argv.slice(app.isPackaged ? 1 : 2).filter((a) => a && !a.startsWith("-")).map((a) => path.resolve(cwd || process.cwd(), a));
async function sortFiles(paths) {
  const out = noFiles();
  for (const p of paths) {
    let st;
    try { st = await fs.stat(p); } catch { continue; }
    if (!st.isFile()) continue;
    if (VIDEO.test(p)) out.video.push({ name: path.basename(p), path: p, size: st.size, mtime: Math.floor(st.mtimeMs) });
    else if (SONG.test(p)) out.audio.push(await fileItem(p));
    else if (SUBTITLE.test(p)) out.subs.push(p);
  }
  return out;
}
async function openPaths(paths) {
  const o = await sortFiles(paths);
  if (!o.audio.length && !o.video.length && !o.subs.length) return;
  if (pageReady && win) win.webContents.send("open-files", o); // the page decides where they go, also when the top bar is open
  else for (const k in o) waiting[k].push(...o[k]);
}
// The taskbar button's progress and buttons, and the tray icon (taskbar.js).
let quitting = false;
app.on("before-quit", () => { quitting = true; });
const taskbar = createTaskbar({ getWindow: () => win, send: (what) => win && win.webContents.send("media-do", what), toFront, quit: () => { quitting = true; app.quit(); } });
// The phone remote (remote.js): off until Settings > Phone remote turns it on.
const remote = createRemote({ file: path.join(app.getPath("userData"), "remote.json"), artRoot: app.getPath("userData"),
  send: (what, value) => win && win.webContents.send("media-do", what, value), page: readFileSync(path.join(__dirname, "remote.html"), "utf8") });
app.on("before-quit", () => remote.stop());
ipcMain.on("taskbar", (_e, what, data) => { if (what === "state") { taskbar.update(data); remote.update(data); discord.update(data); } else if (what === "tray") taskbar.setMode(data); else if (what === "discord") discord.setOn(data); });
ipcMain.on("discord-available", (e) => { e.returnValue = discord.available; });
app.on("before-quit", () => discord.setOn(false));
ipcMain.handle("remote", (_e, what) => (what === "start" ? remote.start() : what === "stop" ? (remote.stop(), { on: false }) : what === "renew" ? remote.renew() : remote.info()));

function toFront() {
  if (!win || bar.isOpen()) return;
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}
app.on("second-instance", (_e, argv, cwd) => { toFront(); openPaths(fileArgs(argv, cwd)); });

// Size and date show later whether a file was changed.
async function fileItem(p) {
  const s = await fs.stat(p);
  return { name: path.basename(p), path: p, url: pathToFileURL(p).href, size: s.size, mtime: Math.floor(s.mtimeMs) };
}
const MAX_HEAD = 32 * 1024 * 1024; // upper limit for one file's tags; FLACs with large scans reach 17 MB
async function tagLength(read) {
  const h = await read(0, 10);
  if (h.length === 10 && h.toString("latin1", 0, 3) === "ID3") { // MP3: the header states the tag size
    const size = ((h[6] & 127) << 21) | ((h[7] & 127) << 14) | ((h[8] & 127) << 7) | (h[9] & 127);
    return Math.min(MAX_HEAD, size + 10 + 4096);
  }
  if (h.toString("latin1", 0, 4) === "fLaC") { // FLAC: walk the metadata blocks up to the last one
    let pos = 4;
    while (pos < MAX_HEAD) {
      const b = await read(pos, 4);
      if (b.length < 4) break;
      pos += 4 + b.readUIntBE(1, 3);
      if (b[0] & 128) break;
    }
    return Math.min(MAX_HEAD, pos + 4096);
  }
  return 2 * 1024 * 1024; // MP4 and others: tags sit near the start
}

// Compact mode: a phone-sized window. The mode and both window positions are kept in window.json.
const FULL = { width: 1320, height: 840 }, SMALL = { width: 400, height: 820 };
const stateFile = () => path.join(app.getPath("userData"), "window.json");
let state = {};
function loadState() {
  let s = {};
  try { s = JSON.parse(readFileSync(stateFile(), "utf8")) || {}; } catch {}
  const bounds = (b) => (b && ["x", "y", "width", "height"].every((k) => Number.isInteger(b[k])) ? b : undefined); // ignore damaged values
  state = { compact: s.compact === true, maximized: s.maximized === true, small: bounds(s.small), full: bounds(s.full), edge: cleanEdge(s.edge), bar: s.bar === true, barHow: cleanBar(s.barHow) };
}
const saveState = () => { try { writeFileSync(stateFile(), JSON.stringify(state)); } catch {} };
// Keeps a window inside the screen it is on, also when that screen changed or was unplugged.
function onScreen(b) {
  const a = screen.getDisplayMatching(b).workArea, width = Math.min(b.width, a.width), height = Math.min(b.height, a.height);
  return { width, height, x: Math.min(Math.max(b.x, a.x), a.x + a.width - width), y: Math.min(Math.max(b.y, a.y), a.y + a.height - height) };
}
function setLimits(compact) {
  win.setMinimumSize(...(compact ? [360, 620] : [420, 600]));
  win.setMaximumSize(...(compact ? [560, 10000] : [0, 0])); // 0: no limit
  win.setMaximizable(!compact);
}
function setCompact(on) {
  if (!win || on === !!state.compact) return;
  if (on) {
    if (win.isFullScreen()) win.setFullScreen(false);
    state.maximized = win.isMaximized();
    state.full = win.getNormalBounds();
    if (state.maximized) win.unmaximize();
    const f = state.full;
    setLimits(true);
    win.setBounds(onScreen(state.small || { ...SMALL, x: f.x + f.width - SMALL.width, y: f.y })); // first time: at the right edge, where the player was
  } else {
    edge.stop();
    state.small = win.getBounds();
    setLimits(false);
    const s = state.small;
    win.setBounds(onScreen(state.full || { ...FULL, x: s.x + s.width - FULL.width, y: s.y }));
    if (state.maximized) win.maximize();
  }
  state.compact = on;
  if (on) edge.start();
  saveState();
}

// The top bar (bar.js) takes the place of the window, which goes on playing while it is hidden.
function setBar(on, how) {
  if (!win) return;
  if (how) state.barHow = cleanBar(how);
  if (on && !bar.isOpen()) {
    if (win.isFullScreen()) win.setFullScreen(false);
    if (state.compact) { state.small = edge.isActive() ? edge.rest() : win.getBounds(); edge.stop(); }
    win.webContents.setBackgroundThrottling(false);
    bar.open(state.barHow, win.getBounds(), () => win && win.hide());
  } else if (!on && bar.isOpen()) {
    win.show(); win.focus();
    bar.close();
    win.webContents.setBackgroundThrottling(true);
    if (state.compact) edge.start();
  } else if (on) bar.set(state.barHow);
  state.bar = on;
  saveState();
}

function createWindow() {
  loadState();
  if (!proOk) { state.bar = false; state.edge = { ...state.edge, side: null }; } // the trial is over: no top bar or auto-hide
  const compact = !!state.compact;
  win = new BrowserWindow({
    ...(compact ? (state.small ? onScreen(state.small) : SMALL) : FULL), minWidth: compact ? 360 : 420, minHeight: compact ? 620 : 600, show: !state.bar,
    backgroundColor: "#0a0b0e", title: "PowerBeat X", icon: path.join(__dirname, "..", "icons", "icon.ico"), autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      additionalArguments: ["--app-version=" + app.getVersion()],
      contextIsolation: true,
      // Local file:// audio must feed the Web Audio graph (EQ, visualizer).
      // Chromium treats each file:// URL as cross-origin, which would mute it, so web security is off.
      // The window only ever loads this app's own local index.html.
      webSecurity: false
    }
  });
  if (compact) setLimits(true);
  edge = createEdge({
    win, options: state.edge,
    getRest: () => onScreen(state.small || win.getBounds()),
    setRest: (b) => { state.small = b; },
    onChange: () => { state.edge = edge.options(); saveState(); win.webContents.send("edge", edge.info()); }
  });
  if (compact && !state.bar) edge.start();
  win.on("close", (e) => { if (!quitting && taskbar.keepInTray()) { e.preventDefault(); return; } if (state.compact) { state.small = edge.isActive() ? edge.rest() : win.getBounds(); saveState(); } });
  win.on("show", () => taskbar.reshow());
  win.on("closed", () => { bar.destroy(); taskbar.destroy(); win = null; });
  if (state.bar) win.webContents.once("did-finish-load", () => setBar(true));
  else win.webContents.once("did-finish-load", () => setTimeout(() => { if (win && !bar.isOpen()) bar.prepare(); }, 4000)); // ready before it is wanted
  Menu.setApplicationMenu(null);
  win.webContents.on("did-start-loading", () => { pageReady = false; });
  win.loadFile(path.join(__dirname, "..", "index.html"));
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
}

ipcMain.handle("pick-files", async () => {
  const r = await edge.during(() => dialog.showOpenDialog(win, {
    properties: ["openFile", "multiSelections"],
    filters: [{ name: "Audio", extensions: ["mp3", "m4a", "aac", "flac", "ogg", "oga", "opus", "wav", "webm", "weba", "mp4", "lrc", "m3u", "m3u8"] }]
  }));
  if (r.canceled) return null;
  return (await Promise.all(r.filePaths.map((p) => fileItem(p).catch(() => null)))).filter(Boolean);
});
ipcMain.handle("pick-folder", async () => {
  const r = await edge.during(() => dialog.showOpenDialog(win, { properties: ["openDirectory"] }));
  if (r.canceled) return null;
  return { folder: r.filePaths[0] }; // the page scans it next, so it can show a message first
});
folders.register(ipcMain, { audio: AUDIO, item: fileItem });
online.register(ipcMain, { allowed: () => proOk });
videos.register(ipcMain, { getWindow: () => win, during: (fn) => edge.during(fn) });
backup.register(ipcMain, { during: (fn) => edge.during(fn), getWindow: () => win, setEdge: (o) => setEdge(o) });
lyrics.register(ipcMain);
radio.register(ipcMain);
watch.register(ipcMain, { audio: AUDIO, getWindow: () => win });
tags.register(ipcMain, { dialog, getWindow: () => win, during: (fn) => edge.during(fn) });
playlistFiles.register(ipcMain, { during: (fn) => edge.during(fn), getWindow: () => win });
ipcMain.handle("load-library", () => library.load());
ipcMain.handle("save-library", (_e, tracks) => library.save(tracks));
ipcMain.handle("save-cover", (_e, bytes, type) => library.saveCover(bytes, type));
ipcMain.handle("load-session", () => library.loadSession());
ipcMain.handle("save-session", (_e, text) => library.saveSession(text));
ipcMain.handle("save-position", (_e, text) => library.savePosition(text));
ipcMain.handle("missing-files", (_e, paths) => library.missing(paths));
ipcMain.on("save-now", (e, tracks, session, position) => { library.saveNow(tracks, session, position); e.returnValue = true; });
ipcMain.handle("read-head", async (_e, p) => {
  // Returns only the part of the file that holds the tags, not the audio after it.
  const fh = await fs.open(p, "r");
  try {
    const read = async (pos, len) => { const b = Buffer.allocUnsafeSlow(len); const { bytesRead } = await fh.read(b, 0, len, pos); return b.subarray(0, bytesRead); };
    return await read(0, await tagLength(read));
  } finally { await fh.close(); }
});
// A sample of a song for measuring its loudness: a few pieces from all through it (MP3 and FLAC can be cut anywhere),
// or the whole file for other formats. Null when the file is too big to read whole.
const PIECE = 256 * 1024;
// Where FLAC audio frames begin in a piece: a sync code whose header checksum (CRC-8) is right.
function crc8(b, from, to) { let c = 0; for (let i = from; i < to; i++) { c ^= b[i]; for (let k = 0; k < 8; k++) c = c & 128 ? ((c << 1) ^ 7) & 255 : (c << 1) & 255; } return c; }
function flacFrame(b, i) {
  if (b[i] !== 0xff || (b[i + 1] & 0xfe) !== 0xf8 || i + 16 > b.length) return false;
  const bs = b[i + 2] >> 4, sr = b[i + 2] & 15, ch = b[i + 3] >> 4, ss = (b[i + 3] >> 1) & 7;
  if (!bs || sr === 15 || ch > 10 || ss === 3 || ss === 7 || b[i + 3] & 1) return false;
  let j = i + 4, n = b[j], extra = 0; // frame number in UTF-8 style
  while (n & 128 && extra < 7) { extra++; n <<= 1; }
  if (extra === 1 || extra > 7) return false;
  j += extra ? extra : 1;
  j += bs === 6 ? 1 : bs === 7 ? 2 : 0;
  j += sr === 12 ? 1 : sr === 13 || sr === 14 ? 2 : 0;
  return j < b.length && crc8(b, i, j) === b[j];
}
function flacFrames(b) { // from the first frame start to the last one, so only whole frames are kept
  let a = -1, z = -1;
  for (let i = 0; i < b.length - 16; i++) if (flacFrame(b, i)) { if (a < 0) a = i; z = i; }
  return a >= 0 && z > a ? b.subarray(a, z) : Buffer.alloc(0);
}
ipcMain.handle("read-sample", async (_e, p) => {
  const fh = await fs.open(p, "r");
  try {
    const size = (await fh.stat()).size;
    const read = async (pos, len) => { const b = Buffer.alloc(len); const { bytesRead } = await fh.read(b, 0, len, pos); return b.subarray(0, bytesRead); };
    const head = await read(0, 10);
    let start = -1, keep = Buffer.alloc(0);
    if (head.toString("latin1", 0, 3) === "ID3") start = 10 + (((head[6] & 127) << 21) | ((head[7] & 127) << 14) | ((head[8] & 127) << 7) | (head[9] & 127));
    else if (head.toString("latin1", 0, 4) === "fLaC") { // keep the stream description, skip the other blocks (covers can be large)
      const info = await read(4, 38);
      let pos = 4;
      for (;;) { const b = await read(pos, 4); if (b.length < 4) break; pos += 4 + b.readUIntBE(1, 3); if (b[0] & 128) break; }
      if (info.length === 38 && (info[0] & 127) === 0) { info[0] = 128; info[4 + 13] &= 0xf0; info.fill(0, 4 + 14, 4 + 34); keep = Buffer.concat([Buffer.from("fLaC"), info]); start = pos; } // length and checksum unknown now
    }
    else if (/\.mp3$/i.test(p) && head[0] === 0xff && (head[1] & 0xe0) === 0xe0) start = 0; // MP3 without tags: starts with a frame
    const PIECES = keep.length ? 9 : 5; // FLAC holds fewer seconds per piece
    if (start >= 0 && size - start > PIECES * PIECE * 2) {
      const n = size - start, parts = [keep];
      for (let i = 0; i < PIECES; i++) { const b = await read(start + Math.floor(n * (i + 0.5) / PIECES - PIECE / 2), PIECE); parts.push(keep.length ? flacFrames(b) : b); }
      return Buffer.concat(parts);
    }
    return size <= 60 * 1024 * 1024 ? await read(0, size) : null;
  } finally { await fh.close(); }
});
ipcMain.handle("read-text", async (_e, p) => {
  const b = await fs.readFile(p);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(b); } catch { return new TextDecoder("windows-1252").decode(b); } // older .m3u and .lrc files
});

// Moves a playlist file to the Recycle Bin. Playlist files only, never music.
// The duplicate finder moves the copies not kept to the Recycle Bin, one by one.
ipcMain.handle("trash-songs", async (_e, paths) => {
  const out = [];
  for (const p of Array.isArray(paths) ? paths.slice(0, 5000) : []) {
    if (typeof p !== "string" || !path.isAbsolute(p) || !AUDIO.test(p) || /\.(lrc|m3u8?)$/i.test(p)) { out.push({ path: p, ok: false, error: "Not a song file." }); continue; }
    try { await shell.trashItem(path.normalize(p)); out.push({ path: p, ok: true }); }
    catch (e) { out.push({ path: p, ok: false, error: /ENOENT|not found|cannot find/i.test(String(e && e.message)) ? "The file isn't there any more." : "The file is in use or can't be moved." }); }
  }
  return out;
});
ipcMain.handle("trash-playlist", async (_e, p) => {
  if (!path.isAbsolute(p) || !/\.m3u8?$/i.test(p)) throw new Error("Not a playlist file");
  try { await fs.access(p); } catch (e) { if (e.code === "ENOENT") return "missing"; throw e; }
  await shell.trashItem(path.normalize(p));
  return "deleted";
});

// Matches the title bar and window color to the theme picked in the app.
ipcMain.on("set-look", (_e, light, bg) => {
  nativeTheme.themeSource = light === null ? "system" : light ? "light" : "dark"; // null: the app follows Windows
  if (win && /^#[0-9a-f]{6}$/i.test(bg)) win.setBackgroundColor(bg);
});

ipcMain.handle("set-bar", (_e, on, how) => (on && !proOk ? false : setBar(!!on, how)));
ipcMain.on("is-bar", (e) => { e.returnValue = !!state.bar; });
ipcMain.on("bar-show", (_e, what, data) => { if (what === "state" || what === "levels") bar.send("bar-" + what, data); }); // from the player to the bar
ipcMain.on("bar-do", (_e, what, value) => { if (!win) return; if (what === "close") win.close(); else win.webContents.send("bar-do", what, value); }); // and back
ipcMain.on("bar-hold", (_e, on) => bar.hold(on));

ipcMain.handle("set-compact", (_e, on) => setCompact(!!on));
// Auto-hide at a screen edge, see edge.js. It works in compact mode only.
function setEdge(o) {
  if (edge.isActive()) state.small = edge.rest();
  else if (state.compact) state.small = win.getBounds();
  const info = edge.set(o || {}, !!state.compact && !bar.isOpen());
  state.edge = edge.options();
  saveState();
  return info;
}
ipcMain.handle("set-edge", (_e, o) => setEdge(proOk ? o : { ...o, side: null }));
ipcMain.on("is-compact", (e) => { e.returnValue = !!state.compact; });
ipcMain.handle("get-edge", () => edge.info());
ipcMain.on("edge-hold", (_e, on) => edge.hold(on));

ipcMain.handle("take-opened", () => { pageReady = true; const o = waiting; waiting = noFiles(); return o; }); // the page is ready for opened files
ipcMain.handle("default-apps", () => shell.openExternal("ms-settings:defaultapps"));

// ---------- Licence (paid edition) ----------
// license.js runs the trial and the keys. This is a second, separate check, with its own reading of the PC code,
// and the page makes a third (guard.js) with what pageGuard() sends it, so patching one of them isn't enough.
// Once the trial is over without a licence, the music keeps playing but the extras stop: the top bar and auto-hide
// close here, the video player and Last.fm refuse (video.js, online.js), and the page turns off the Audio screen.
let guardPc = null, proOk = true, lastLicence = "";
const readReg = (args) => new Promise((res) => require("child_process").execFile("reg", args, { windowsHide: true }, (err, out) => res(err ? "" : String(out))));
async function readMachineId() {
  const m = /MachineGuid\s+REG_SZ\s+(\S+)/.exec(await readReg(["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"]));
  return m ? m[1] : `${require("os").hostname()}|${require("os").userInfo().username}`;
}
function pageGuard() {
  if (licence.EDITION !== "paid") return null;
  const d = licence.licenceData();
  return { until: d.trialStart + licence.TRIAL_MS, key: d.key, pc: guardPc, revoked: d.revoked };
}
function guardAllows(g) {
  if (!g || Date.now() < g.until) return true;
  const r = checkLicense(g.key, LICENCE_PUBLIC_KEY, g.pc, licence.KEY_FORMAT);
  return r.ok && !g.revoked.includes(r.record.id);
}
const licenceInfo = () => ({ ...licence.licenseStatus(), guard: pageGuard(), update: updateStatus() });
// Every minute, and whenever the licence or an update changes. The page hears about it when anything it shows changed.
function refreshLicence() {
  const ok = !licence.licenseLocked() && guardAllows(pageGuard());
  if (ok !== proOk) {
    proOk = ok;
    if (!ok && win) { if (state.bar) setBar(false); if (edge.options().side) setEdge({ side: null }); video.close(); }
  }
  const now = JSON.stringify(licenceInfo());
  if (now !== lastLicence) { lastLicence = now; if (win) win.webContents.send("licence", licenceInfo()); }
}
ipcMain.on("licence-edition", (e) => { e.returnValue = licence.EDITION; });
ipcMain.handle("licence-status", () => { licence.refreshRevocations(); return licenceInfo(); }); // Settings › Licence opened: look at the withdrawn list now
ipcMain.handle("licence-activate", (_e, key) => { const r = licence.activateLicense(key); if (r.ok) { refreshLicence(); setTimeout(checkForUpdates, 3000); } return r; });
ipcMain.handle("licence-contact", (_e, kind) => shell.openExternal(licence.contactLink(["pay", "whatsapp"].includes(kind) ? kind : "email")));
ipcMain.handle("licence-copy-pc", () => clipboard.writeText(licence.licenseStatus().pc || ""));
ipcMain.handle("licence-update-install", () => installUpdate());
ipcMain.handle("licence-update-check", () => checkForUpdates());

// The video controls are a transparent window over mpv's; left idle, Chromium decided it was covered and stopped taking input.
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
app.whenReady().then(async () => {
  if (!first) return;
  await licence.initLicense(refreshLicence);
  if (licence.EDITION === "paid") {
    guardPc = machineCode(await readMachineId(), licence.PRODUCT);
    proOk = !licence.licenseLocked() && guardAllows(pageGuard());
    setInterval(refreshLicence, 60000);
    powerMonitor.on("resume", refreshLicence);
  }
  lastLicence = JSON.stringify(licenceInfo());
  initUpdates(refreshLicence);
  createWindow();
  video.register({ win, edge, allowed: () => proOk });
  openPaths(fileArgs(process.argv));
  win.webContents.once("did-finish-load", () => setTimeout(videos.start, 1500)); // video folders are looked through after the music
  const send = (k) => { if (video.isOpen()) video.key({ key: { play: "MediaPlayPause", next: "MediaTrackNext", prev: "MediaTrackPrevious" }[k] }); else if (win) win.webContents.send("media-key", k); };
  globalShortcut.register("MediaPlayPause", () => send("play"));
  globalShortcut.register("MediaNextTrack", () => send("next"));
  globalShortcut.register("MediaPreviousTrack", () => send("prev"));
});
app.on("will-quit", () => globalShortcut.unregisterAll());
app.on("window-all-closed", () => app.quit());
