// The video player. mpv draws into a child window that covers the app's window (mpv.js); the controls (video.html)
// are a transparent window lying over it. Keys reach the player through the app's page, which stays focused.
// Where each video stopped and the player's settings are kept by videos.js.
const { BrowserWindow, ipcMain, screen, utilityProcess, powerSaveBlocker, app } = require("electron");
const path = require("path");
const fs = require("fs");
const { pathToFileURL } = require("url");
const mpv = require("./mpv");
const videos = require("./videos");

const ZOOMS = ["fit", "fill", "stretch", "100"];
const ASPECTS = ["-1", "16:9", "4:3", "21:9", "2.35:1", "1:1"];
const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];

let win = null, edge = null, surface = null, player = null, ui = null, uiReady = null;
let list = [], idx = 0, order = [], open = false, fullByUs = false, blocker = -1;
let st = {}, look = {}, lastSave = 0, eofDone = false, dropGuard = 0, fastOn = false, startAt = 0, resumeAsk = false;
const prefs = () => videos.getPrefs();

/* ---------- Windows ---------- */
function fit() {
  if (!open || !win || win.isDestroyed()) return;
  if (win.isMinimized()) { ui.hide(); return; }
  const c = win.getContentBounds(), k = screen.getDisplayMatching(c).scaleFactor;
  surface.place({ x: 0, y: 0, width: Math.round(c.width * k), height: Math.round(c.height * k) });
  ui.setBounds(c);
  if (!ui.isVisible()) ui.showInactive();
  if (st.full !== win.isFullScreen()) send({ full: win.isFullScreen() });
}
const FOLLOW = ["move", "resize", "maximize", "unmaximize", "restore", "minimize", "enter-full-screen", "leave-full-screen"];
function makeUi() {
  if (ui) return uiReady;
  ui = new BrowserWindow({
    parent: win, transparent: true, frame: false, resizable: false, movable: false, skipTaskbar: true, hasShadow: false, focusable: false,
    show: false, backgroundColor: "#00000000", thickFrame: false,
    webPreferences: { preload: path.join(__dirname, "preload-video.js"), contextIsolation: true }
  });
  ui.setMenu(null);
  ui.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  ui.webContents.on("will-navigate", (e) => e.preventDefault());
  uiReady = ui.loadFile(path.join(__dirname, "video.html")).catch(() => {});
  for (const e of FOLLOW) win.on(e, fit);
  return uiReady;
}
const send = (s) => { Object.assign(st, s); if (ui && !ui.isDestroyed()) ui.webContents.send("vp-state", s); };
const toPage = (what, data) => { if (win && !win.isDestroyed()) win.webContents.send("video", what, data); };

/* ---------- mpv ---------- */
function gpuName() {
  const g = prefs().gpu;
  if (g === "auto") return null;
  const vendors = gpus();
  if (g === "power") return vendors.includes("Intel") ? "Intel" : null;
  return vendors.find((v) => v !== "Intel") || null;
}
let gpuList = null;
function gpus() { return gpuList || []; }
async function findGpus() {
  try {
    const info = await app.getGPUInfo("basic");
    const names = { 0x10de: "NVIDIA", 0x1002: "AMD", 0x8086: "Intel" };
    gpuList = [...new Set((info.gpuDevice || []).map((d) => names[d.vendorId]).filter(Boolean))];
  } catch { gpuList = []; }
  return gpuList;
}
// Windows is asked for the graphics cards only when one was chosen; Automatic never waits for it.
async function gpusIfNeeded() { if (gpuList) return; if (prefs().gpu !== "auto") await findGpus(); else findGpus(); }
let made = "";
function makePlayer() {
  const p = prefs(), adapter = gpuName() || "";
  if (player && made === adapter) return player;
  if (player) { player.destroy(); player = null; }
  if (!surface) surface = mpv.createSurface(win);
  if (!surface) return null;
  made = adapter;
  player = mpv.createPlayer({
    options: {
      wid: surface.hwnd, vo: "gpu-next", hwdec: p.hw ? "auto-safe" : "no", "keep-open": "yes", idle: "yes", "sub-auto": "fuzzy",
      volume: p.volume, "volume-max": 100, mute: p.mute ? "yes" : "no", "input-default-bindings": "no", "input-vo-keyboard": "no",
      osc: "no", "osd-level": 0, "load-scripts": "no", config: "no", "cursor-autohide": "no", "audio-client-name": "PowerBeat X",
      "screenshot-directory": app.getPath("pictures"), ...(adapter ? { "d3d11-adapter": adapter } : {}),
      ...(process.env.POWERBEAT_NO_SOUND ? { ao: "null" } : {}) // for the app's own tests: mpv's sound doesn't go through Electron's mute
    },
    observe: {
      "time-pos": "DOUBLE", duration: "DOUBLE", pause: "FLAG", "eof-reached": "FLAG", "hwdec-current": "STRING", volume: "DOUBLE", mute: "FLAG",
      speed: "DOUBLE", "video-zoom": "DOUBLE", width: "INT64", height: "INT64", "paused-for-cache": "FLAG", "video-rotate": "INT64"
    },
    onProp, onEvent
  });
  fastOn = false;
  return player;
}
function onProp(n, v) {
  if (!open) return;
  if (n === "time-pos") { if (v != null) { send({ time: v }); if (Date.now() - lastSave > 5000) savePos(); } }
  else if (n === "duration") send({ dur: v || 0 });
  else if (n === "pause") { send({ pause: !!v }); keepAwake(!v); savePos(); }
  else if (n === "eof-reached") { if (v && !eofDone && st.ready) { eofDone = true; ended(); } }
  else if (n === "hwdec-current") send({ hwdec: v && v !== "no" ? v : "" });
  else if (n === "volume") { if (v != null) { send({ volume: Math.round(v) }); videos.setPrefs({ volume: Math.round(v) }); } }
  else if (n === "mute") { send({ mute: !!v }); videos.setPrefs({ mute: !!v }); }
  else if (n === "speed") send({ speed: v || 1 });
  else if (n === "video-zoom") send({ zoom: v || 0 });
  else if (n === "width" || n === "height") send({ [n === "width" ? "w" : "h"]: v || 0 });
  else if (n === "paused-for-cache") send({ buffering: !!v });
  else if (n === "video-rotate") send({ rotate: v || 0 });
}
function onEvent(id, info) {
  if (!open) return;
  if (id === mpv.EVENT.FILE_LOADED) { send({ loaded: true, error: "" }); applyLook(); }
  else if (id === mpv.EVENT.PLAYBACK_RESTART) send({ ready: true });
  else if (id === mpv.EVENT.END_FILE && info && info.error && info.reason === 4) {
    send({ error: "This file can't be played." });
    if (order.length > 1) setTimeout(() => { if (open && st.error) next(1, true); }, 2500);
  }
}
// Weaker graphics can't scale 4K at 60 fps in the best quality: after dropped frames, the fast settings take over.
function watchDrops(on) {
  clearInterval(dropGuard);
  if (!on || fastOn) return;
  let last = null;
  dropGuard = setInterval(() => {
    if (!player || st.pause) { last = null; return; }
    const d = Number(player.get("frame-drop-count")) || 0;
    if (last !== null && d - last > 5) { fastOn = true; player.command("apply-profile", "fast"); clearInterval(dropGuard); }
    last = d;
  }, 1000);
}
function keepAwake(on) {
  if (on && open && blocker < 0) blocker = powerSaveBlocker.start("prevent-display-sleep");
  else if (!on && blocker >= 0) { powerSaveBlocker.stop(blocker); blocker = -1; }
}

/* ---------- Playing ---------- */
const cur = () => list[order[idx]];
// Only once the video has really started, so the place it was left at is never overwritten by the start of the next one.
function savePos(done) {
  const v = cur();
  if (!open || !v || !(st.dur > 0) || (!done && (!st.ready || resumeAsk))) return;
  lastSave = Date.now();
  const t = st.time || 0, watched = done || t > st.dur * 0.95 || st.dur - t < 10;
  videos.setState(v.path, { pos: watched || t < 5 ? 0 : t, dur: st.dur, watched: watched || !!videos.getState(v.path)?.watched, last: Date.now() });
}
function makeOrder(start) {
  order = list.map((_, i) => i);
  if (prefs().shuffle) { const first = order.splice(start, 1)[0]; for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; } order.unshift(first); idx = 0; }
  else idx = start;
}
function load(fromStart) {
  const v = cur();
  if (!v) return;
  eofDone = false; resumeAsk = false;
  const p = prefs(), s = videos.getState(v.path);
  startAt = !fromStart && p.resume !== "off" && s && s.pos > 0 && !s.watched ? s.pos : 0;
  if (startAt && p.resume === "ask") { resumeAsk = true; }
  player.set("start", startAt && !resumeAsk ? String(startAt) : "none");
  player.set("pause", resumeAsk ? "yes" : "no");
  player.set("loop-file", p.loop === "one" ? "inf" : "no");
  // A new video starts with its own picture: no zoom, pan, turn, mirror or forced shape. The zoom mode stays.
  for (const [k, val] of [["video-zoom", "0"], ["video-pan-x", "0"], ["video-pan-y", "0"], ["video-rotate", "0"], ["video-aspect-override", "-1"], ["vf", ""], ["speed", "1"]]) player.set(k, val);
  setZoom(p.zoom, true);
  st = { ...st, time: 0, dur: v.dur || 0, ended: false, error: "", loaded: false, ready: false, w: 0, h: 0, aspect: "-1", mirror: false };
  send({ title: v.name.replace(/\.[^.]+$/, ""), path: v.path, pos: idx + 1, count: order.length, resume: startAt ? { at: startAt, ask: resumeAsk } : null, aspect: "-1", mirror: false, preview: null, ...flags() });
  // mpv reports a value only when it changes, so the controls are told the starting ones here.
  send({ pause: resumeAsk, speed: 1, zoom: 0, rotate: 0, volume: Math.round(Number(player.get("volume")) || p.volume), mute: player.get("mute") === "yes", hwdec: st.hwdec || "" });
  player.command("loadfile", v.path);
  win.setTitle(v.name + " - PowerBeat X");
  toPage("playing", { path: v.path });
  watchDrops(true);
}
const flags = () => { const p = prefs(); return { loop: p.loop, shuffle: p.shuffle, zoomMode: p.zoom, hw: p.hw, next: idx < order.length - 1 || p.loop === "all", prev: idx > 0 || st.time > 3 }; };
function ended() {
  savePos(true);
  const p = prefs();
  if (p.loop === "one") return;
  if (p.next && (idx < order.length - 1 || p.loop === "all")) next(1, true);
  else send({ ended: true });
}
// Previous goes back to the start of the video first, as in MX, when more than 3 seconds have played.
function next(step, auto) {
  if (!order.length) return;
  if (step < 0 && !auto && st.time > 3) { player.command("seek", "0", "absolute"); return; }
  let i = idx + step;
  if (i < 0 || i >= order.length) {
    if (prefs().loop === "all") i = (i + order.length) % order.length;
    else if (step < 0) i = 0;
    else { note("This is the last video"); return; }
  }
  savePos();
  const same = i === idx;
  idx = i;
  send({ ended: false });
  load(same);
}
function setZoom(mode, quiet) {
  if (!ZOOMS.includes(mode)) mode = "fit";
  player.set("keepaspect", mode === "stretch" ? "no" : "yes");
  player.set("panscan", mode === "fill" ? "1.0" : "0");
  player.set("video-unscaled", mode === "100" ? "yes" : "no");
  videos.setPrefs({ zoom: mode });
  send({ zoomMode: mode });
  if (!quiet) note({ fit: "Fit", fill: "Fill (crop)", stretch: "Stretch", 100: "100 %" }[mode]);
}
const note = (text) => { if (ui && !ui.isDestroyed()) ui.webContents.send("vp-note", text); };
// The app's colours for the controls.
function applyLook() { if (ui && !ui.isDestroyed()) ui.webContents.send("vp-look", look); }

async function play(items, at, lookNow) {
  if (!win || !items || !items.length) return { error: "Nothing to play." };
  if (!mpv.available()) return { error: "The video engine is missing." };
  if (lookNow) look = lookNow;
  await gpusIfNeeded();
  await makeUi();
  if (!makePlayer()) return { error: "The video window couldn't be made." };
  if (open) savePos();
  list = items.map((v) => ({ path: v.path, name: v.name || path.basename(v.path), dur: v.dur || 0 }));
  makeOrder(Math.min(Math.max(0, at | 0), list.length - 1));
  if (!open) {
    open = true;
    if (edge) edge.hold(true);
    if (win.isMinimized()) win.restore();
    win.focus();
  }
  send({ locked: "", ended: false });
  applyLook();
  fit();
  load();
  return { ok: true };
}
function close() {
  if (!open) return;
  savePos();
  open = false;
  clearInterval(dropGuard);
  keepAwake(false);
  if (player) { player.command("stop"); }
  if (surface) surface.hide();
  if (ui && !ui.isDestroyed()) { ui.hide(); ui.webContents.send("vp-closed"); }
  if (fullByUs && win.isFullScreen()) win.setFullScreen(false);
  fullByUs = false;
  if (edge) edge.hold(false);
  win.setTitle("PowerBeat X");
  toPage("closed", {});
}
function full(on) {
  if (on === undefined) on = !win.isFullScreen();
  if (on && !win.isFullScreen()) fullByUs = true;
  win.setFullScreen(on);
}

/* ---------- Commands from the controls and keys ---------- */
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
// Short jumps land exactly; a minute jumps to the nearest keyframe, which is quicker.
function seekBy(s) { if (!player) return; player.command("seek", String(s), Math.abs(s) <= 10 ? "relative+exact" : "relative"); note((s > 0 ? "+" : "−") + Math.abs(s) + " s"); }
function speedStep(d) { const i = SPEEDS.findIndex((x) => x >= (st.speed || 1) - 0.001); const j = clamp((i < 0 ? 3 : i) + d, 0, SPEEDS.length - 1); setSpeed(SPEEDS[j]); }
function setSpeed(v) { player.set("speed", String(clamp(v, 0.25, 4))); note(clamp(v, 0.25, 4) + "×"); }
function volume(d) { const v = clamp(Math.round((st.volume ?? prefs().volume) + d), 0, 100); player.set("volume", String(v)); if (st.mute) player.set("mute", "no"); note("Volume " + v + " %"); }
const DO = {
  toggle: () => { if (st.ended) { send({ ended: false }); player.command("seek", "0", "absolute"); player.set("pause", "no"); return; } if (resumeAsk) { DO.resume(true); return; } player.command("cycle", "pause"); },
  seek: (s) => seekBy(+s || 0),
  seekTo: (t, exact) => { player.command("seek", String(Math.max(0, +t || 0)), exact ? "absolute+exact" : "absolute"); if (st.ended) send({ ended: false }); },
  seekFrac: (f) => { if (st.dur > 0) DO.seekTo(st.dur * clamp(+f, 0, 1)); },
  next: () => next(1), prev: () => next(-1), close,
  full: (on) => full(on),
  volume: (d) => volume(+d || 0), setVolume: (v) => { player.set("volume", String(clamp(+v, 0, 100))); if (st.mute) player.set("mute", "no"); },
  mute: () => { player.command("cycle", "mute"); note(st.mute ? "Sound on" : "Muted"); },
  speed: (v) => setSpeed(+v || 1), speedStep: (d) => speedStep(+d || 0),
  zoomMode: (m) => setZoom(m), zoomCycle: () => setZoom(ZOOMS[(ZOOMS.indexOf(prefs().zoom) + 1) % ZOOMS.length]),
  aspect: (a) => { if (!ASPECTS.includes(a)) a = "-1"; player.set("video-aspect-override", a); send({ aspect: a }); note(a === "-1" ? "Original shape" : a); },
  aspectCycle: () => DO.aspect(ASPECTS[(ASPECTS.indexOf(st.aspect || "-1") + 1) % ASPECTS.length]),
  zoom: (d) => { const z = clamp((st.zoom || 0) + (+d || 0), -1.5, 3); player.set("video-zoom", z.toFixed(3)); if (z <= 0) { player.set("video-pan-x", "0"); player.set("video-pan-y", "0"); } note("Zoom " + Math.round(2 ** z * 100) + " %"); },
  zoomReset: () => { for (const k of ["video-zoom", "video-pan-x", "video-pan-y"]) player.set(k, "0"); note("Zoom 100 %"); },
  pan: (dx, dy) => { for (const [k, d] of [["video-pan-x", dx], ["video-pan-y", dy]]) { const v = clamp((Number(player.get(k)) || 0) + (+d || 0), -2, 2); player.set(k, v.toFixed(4)); } },
  rotate: () => { const r = ((st.rotate || 0) + 90) % 360; player.set("video-rotate", String(r)); note("Turned " + r + "°"); },
  mirror: () => { const m = !st.mirror; player.set("vf", m ? "hflip" : ""); send({ mirror: m }); note(m ? "Mirrored" : "Not mirrored"); },
  loop: (m) => { const order3 = ["off", "all", "one"]; if (!order3.includes(m)) m = order3[(order3.indexOf(prefs().loop) + 1) % 3]; videos.setPrefs({ loop: m }); player.set("loop-file", m === "one" ? "inf" : "no"); send(flags()); note({ off: "Repeat off", all: "Repeat all", one: "Repeat this video" }[m]); },
  shuffle: () => { const on = !prefs().shuffle; videos.setPrefs({ shuffle: on }); const keep = order[idx]; makeOrder(keep); if (!on) idx = keep; send({ ...flags(), pos: idx + 1 }); note(on ? "Shuffle on" : "Shuffle off"); },
  hw: () => { const on = !prefs().hw; videos.setPrefs({ hw: on }); player.set("hwdec", on ? "auto-safe" : "no"); send({ hw: on }); note(on ? "Hardware decoding" : "Software decoding"); },
  lock: (kind) => send({ locked: kind === "kids" ? "kids" : kind ? "on" : "" }),
  resume: (yes) => { resumeAsk = false; send({ resume: null }); if (yes && startAt) player.command("seek", String(startAt), "absolute"); else if (!yes) player.command("seek", "0", "absolute"); player.set("pause", "no"); },
  startOver: () => { send({ resume: null }); player.command("seek", "0", "absolute"); player.set("pause", "no"); },
  sub: () => { player.command("cycle", "sub"); setTimeout(() => note(player.get("current-tracks/sub/title") || player.get("current-tracks/sub/lang") || (player.get("sid") === "no" ? "Subtitles off" : "Subtitles " + player.get("sid"))), 150); },
  audio: () => { player.command("cycle", "audio"); setTimeout(() => note(player.get("current-tracks/audio/title") || player.get("current-tracks/audio/lang") || "Audio track " + player.get("aid")), 150); },
  preview: (t) => preview(+t),
  focus: () => { if (win && !win.isFocused()) win.focus(); }
};
// Keys from the app's page while the player is open: VLC's keys where they make sense.
function key(k) {
  const { key: K, ctrl, shift } = k, lower = (K || "").toLowerCase();
  if (st.locked) { if (K === "Escape" && st.locked === "on") send({ locked: "" }); return; }
  if (K === " " || lower === "k" || K === "MediaPlayPause") return DO.toggle();
  if (K === "ArrowLeft" || K === "ArrowRight") return seekBy((K === "ArrowLeft" ? -1 : 1) * (ctrl ? 60 : shift ? 3 : 10));
  if (K === "ArrowUp" || K === "ArrowDown") return volume(K === "ArrowUp" ? 5 : -5);
  if (K === "Escape") return win.isFullScreen() ? full(false) : close();
  if (K === "Backspace" || (ctrl && lower === "w")) return close();
  if (lower === "f" || K === "F11" || K === "Enter") return full();
  if (lower === "m") return DO.mute();
  if (K === "[" || K === "-") return speedStep(-1);
  if (K === "]" || K === "+") return speedStep(1);
  if (K === "=") return setSpeed(1);
  if (lower === "n" || K === "PageDown" || K === "MediaTrackNext") return next(1);
  if (lower === "p" || K === "PageUp" || K === "MediaTrackPrevious") return next(-1);
  if (lower === "a") return DO.aspectCycle();
  if (lower === "z") return DO.zoomCycle();
  if (lower === "r") return DO.rotate();
  if (lower === "l") return DO.loop();
  if (lower === "d") return DO.hw();
  if (lower === "v") return DO.sub();
  if (lower === "b") return DO.audio();
  if (K === "Home") return DO.seekTo(0);
  if (/^[0-9]$/.test(K)) return DO.seekFrac(+K / 10);
  if (K === "?" || K === "F1") return ui && ui.webContents.send("vp-help");
}

/* ---------- Pictures over the seek bar ---------- */
let pv = null, pvBusy = false, pvWant = null, pvN = 0;
function preview(t) {
  const v = cur();
  if (!v || !(t >= 0)) return;
  pvWant = { path: v.path, t };
  if (!pvBusy) pvNext();
}
function pvNext() {
  if (!pvWant || !open) { pvBusy = false; return; }
  const job = pvWant; pvWant = null; pvBusy = true;
  if (!pv) {
    pv = utilityProcess.fork(path.join(__dirname, "thumbs.js"), [], { serviceName: "PowerBeat X previews" });
    pv.on("message", (m) => {
      clearTimeout(pv && pv.stuck);
      if (m && m.thumb && open && pvJob) { ui.webContents.send("vp-preview", { t: pvJob.t, url: pathToFileURL(pvJob.out).href + "?" + pvN }); }
      pvBusy = false; pvNext();
    });
    pv.on("exit", () => { pv = null; pvBusy = false; });
  }
  const dir = path.join(videos.thumbs(), ".preview");
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  pvN++;
  pvJob = { t: job.t, out: path.join(dir, "p" + (pvN % 3) + ".jpg") };
  pv.stuck = setTimeout(() => { if (pv) pv.kill(); }, 8000);
  pv.postMessage({ path: job.path, out: pvJob.out, dir: videos.thumbs(), start: job.t.toFixed(2), width: 320 });
}
let pvJob = null;

/* ---------- Set-up ---------- */
function register(opts) {
  win = opts.win; edge = opts.edge || null;
  ipcMain.handle("video-play", (_e, items, at, lk) => play(items, at, lk));
  ipcMain.handle("video-gpus", async () => (gpuList || (await findGpus())));
  ipcMain.on("video-key", (_e, k) => { if (open && k) key(k); });
  ipcMain.on("video-look", (_e, lk) => { look = lk || {}; applyLook(); });
  ipcMain.on("video-close", () => close());
  ipcMain.on("vp", (e, what, ...args) => { if (!ui || e.sender !== ui.webContents || !open || !player) return; const f = DO[what]; if (f) f(...args); });
  ipcMain.on("vp-hello", (e) => { if (ui && e.sender === ui.webContents) { applyLook(); e.sender.send("vp-state", { ...st, ...flags() }); } });
  ipcMain.handle("video-is-open", () => open);
  // The Video side was opened: load mpv and the controls now, so the first video starts sooner.
  ipcMain.on("video-prepare", async () => { try { if (!mpv.available() || !win || open) return; await gpusIfNeeded(); await makeUi(); makePlayer(); } catch (e) { console.warn("video-prepare:", e.message); } });
  win.on("closed", () => {
    if (open) savePos();
    open = false; keepAwake(false); clearInterval(dropGuard);
    if (pv) pv.kill();
    if (player) player.destroy();
    player = null; surface = null; ui = null; win = null;
  });
  // A new graphics card choice is used from the next video on.
  ipcMain.on("video-prefs-changed", () => { if (!open && player && made !== (gpuName() || "")) { player.destroy(); player = null; } });
}

// Saves the current picture, with subtitles, to a file. Used by the tests now, and by the snapshot button later (phase 5).
// "subtitles": the video at its own size; "window": as shown, with zoom and crop.
function snapshot(file, how = "subtitles") { if (!open || !player) return false; return player.command("screenshot-to-file", file, how) >= 0; }

module.exports = { register, isOpen: () => open, close, key, snapshot };
