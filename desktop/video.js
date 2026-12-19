// The video player. mpv draws into a child window that covers the app's window (mpv.js); the controls (video.html)
// are a transparent window lying over it. Keys reach the player through the app's page, which stays focused.
// Where each video stopped and the player's settings are kept by videos.js.
const { BrowserWindow, ipcMain, screen, utilityProcess, powerSaveBlocker, app, dialog, shell, powerMonitor } = require("electron");
const path = require("path");
const fs = require("fs");
const { pathToFileURL } = require("url");
const mpv = require("./mpv");
const net = require("./net");
const ytdl = require("./ytdl");
const { createCaster } = require("./castctl");
const videos = require("./videos");
const subs = require("./subs");
const whisper = require("./whisper");

const ZOOMS = ["fit", "fill", "stretch", "100"];
const ASPECTS = ["-1", "16:9", "4:3", "21:9", "2.35:1", "1:1"];
const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
const FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]; // the Music side's equalizer bands

let win = null, edge = null, surface = null, player = null, ui = null, uiReady = null;
let list = [], idx = 0, order = [], open = false, fullByUs = false, blocker = -1;
let st = {}, look = {}, lastSave = 0, eofDone = false, dropGuard = 0, fastOn = false, startAt = 0, resumeAsk = false;
const prefs = () => videos.getPrefs();

/* ---------- Windows ---------- */
const host = () => (pip && !pip.isDestroyed() ? pip : win);
function fit() {
  const h = host();
  if (!open || !h || h.isDestroyed()) return;
  if (h.isMinimized()) { ui.hide(); minimized(true); return; }
  minimized(false);
  // Controls taken back from picture in picture while the app was minimized get their owner when they show again:
  // owned by a minimized window, Windows left them unpainted.
  if (uiOrphan && h === win) { uiOrphan = false; ui.setParentWindow(win); }
  const c = h.getContentBounds(), k = screen.getDisplayMatching(c).scaleFactor;
  surface.place({ x: 0, y: 0, width: Math.round(c.width * k), height: Math.round(c.height * k) });
  ui.setBounds(c);
  if (!ui.isVisible()) ui.showInactive();
  if (st.full !== win.isFullScreen()) send({ full: win.isFullScreen() });
  refit360();
}
// Minimized: the video pauses, unless "Keep playing when minimized" is on. It goes on when the window comes back.
let pausedByMin = false;
function minimized(on) {
  if (!player) return;
  if (on && !pausedByMin && !prefs().bgPlay && !st.pause && !pip) { pausedByMin = true; player.set("pause", "yes"); }
  else if (!on && pausedByMin) { pausedByMin = false; player.set("pause", "no"); }
}
const FOLLOW = ["move", "resize", "maximize", "unmaximize", "restore", "minimize", "enter-full-screen", "leave-full-screen"];
function makeUi() {
  if (ui) return uiReady;
  ui = new BrowserWindow({
    parent: win, transparent: true, frame: false, resizable: false, movable: false, skipTaskbar: true, hasShadow: false, focusable: false,
    show: false, backgroundColor: "#00000000", thickFrame: false,
    webPreferences: { preload: path.join(__dirname, "preload-video.js"), contextIsolation: true, backgroundThrottling: false } // the controls never pause, even when Windows thinks they're covered
  });
  ui.setMenu(null);
  ui.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  ui.webContents.on("will-navigate", (e) => e.preventDefault());
  uiReady = ui.loadFile(path.join(__dirname, "video.html")).catch(() => {});
  for (const e of FOLLOW) win.on(e, fit);
  // Safety net: left idle, the controls could stop answering the mouse until a fullscreen toggle re-laid the windows.
  // Re-assert their place and stacking now and then, and when the PC wakes or unlocks.
  const refresh = () => {
    if (!open || !ui || ui.isDestroyed() || !win || win.isDestroyed() || win.isMinimized() || pip) return;
    try { fit(); ui.moveTop(); } catch {}
  };
  setInterval(refresh, 20000).unref();
  for (const e of ["resume", "unlock-screen"]) powerMonitor.on(e, () => setTimeout(refresh, 500));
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
      wid: surface.hwnd, vo: "gpu-next", hwdec: hwdec(), "keep-open": "yes", idle: "yes", "sub-auto": "fuzzy",
      volume: p.volume, "volume-max": 200, alang: langs(p.audioLang), slang: langs(p.subLang), "sub-codepage": p.subCp || "auto", mute: p.mute ? "yes" : "no", "input-default-bindings": "no", "input-vo-keyboard": "no",
      osc: "no", "osd-level": 0, "load-scripts": "no", config: "no", "cursor-autohide": "no", "audio-client-name": "PowerBeat X",
      ytdl: "no", "network-timeout": "20", "cache-secs": "60", // yt-dlp is switched on below, only once the user has got it
      "screenshot-directory": app.getPath("pictures"), ...(adapter ? { "d3d11-adapter": adapter } : {}),
      ...(process.env.POWERBEAT_NO_SOUND ? { ao: "null" } : {}) // for the app's own tests: mpv's sound doesn't go through Electron's mute
    },
    observe: {
      "time-pos": "DOUBLE", duration: "DOUBLE", pause: "FLAG", "eof-reached": "FLAG", "hwdec-current": "STRING", volume: "DOUBLE", mute: "FLAG",
      speed: "DOUBLE", "video-zoom": "DOUBLE", width: "INT64", height: "INT64", "paused-for-cache": "FLAG", "video-rotate": "INT64",
      "track-list": "STRING", aid: "STRING", sid: "STRING", "secondary-sid": "STRING", "audio-delay": "DOUBLE", "sub-delay": "DOUBLE", "sub-visibility": "FLAG",
      "chapter-list": "STRING", chapter: "INT64", "ab-loop-a": "STRING", "ab-loop-b": "STRING", "media-title": "STRING"
    },
    onProp, onEvent
  });
  fastOn = false; afNow = null; vfNow = null;
  applySubLook(); applyPicture(); ytdlOpts();
  return player;
}
function onProp(n, v) {
  if (!open) return;
  if (caster.following() && (n === "time-pos" || n === "pause" || n === "paused-for-cache" || n === "eof-reached")) return; // the TV's own come instead
  if (n === "time-pos") { if (v != null) { send({ time: v }); if (Date.now() - lastSave > 5000) savePos(); } }
  else if (n === "duration") send({ dur: v || 0 });
  else if (n === "pause") { send({ pause: !!v }); keepAwake(!v); savePos(); }
  else if (n === "eof-reached") { if (v && !eofDone && st.ready) { eofDone = true; ended(); } }
  else if (n === "hwdec-current") send({ hwdec: v && v !== "no" ? v : "" });
  else if (n === "volume") { if (v != null) { send({ volume: Math.round(v) }); videos.setPrefs({ volume: Math.round(v) }); } }
  else if (n === "mute") { send({ mute: !!v }); videos.setPrefs({ mute: !!v }); }
  else if (n === "speed") send({ speed: v || 1 });
  else if (n === "video-zoom") send({ zoom: v || 0 });
  else if (n === "width" || n === "height") { send({ [n === "width" ? "w" : "h"]: v || 0 }); st[n === "width" ? "w" : "h"] = v || 0; auto360(); }
  else if (n === "paused-for-cache") send({ buffering: !!v });
  else if (n === "video-rotate") send({ rotate: v || 0 });
  else if (n === "track-list") send({ tracks: tracksFrom(v) });
  else if (n === "media-title") linkTitle(v);
  else if (n === "aid" || n === "sid" || n === "secondary-sid") send({ [n === "secondary-sid" ? "sid2" : n]: v || "no" });
  else if (n === "audio-delay") send({ adelay: v || 0 });
  else if (n === "sub-delay") send({ sdelay: v || 0 });
  else if (n === "sub-visibility") send({ subVis: v !== false });
  else if (n === "chapter-list") { let c = []; try { c = JSON.parse(v || "[]"); } catch {} send({ chapters: c.map((x, i) => ({ t: x.time || 0, name: x.title || "Chapter " + (i + 1) })) }); }
  else if (n === "chapter") send({ chapter: v == null ? -1 : v });
  else if (n === "ab-loop-a" || n === "ab-loop-b") { const x = Number(v); send({ [n === "ab-loop-a" ? "abA" : "abB"]: v && v !== "no" && isFinite(x) ? x : null }); }
}
function onEvent(id, info) {
  if (!open) return;
  if (id === mpv.EVENT.FILE_LOADED) {
    send({ loaded: true, error: "" }); applyLook(); restoreTracks(); checkLive(); caster.loaded();
    const v = cur(); if (v && net.isUrl(v.path) && ytdl.isPage(v.path)) ytdl.updateIfDue().then((n) => { if (n) ytdlOpts(); }); // sites change: a newer yt-dlp once a week
  }
  else if (id === mpv.EVENT.PLAYBACK_RESTART) send({ ready: true });
  else if (id === mpv.EVENT.END_FILE && info && info.error && info.reason === 4) {
    const p = (cur() || {}).path, page = net.isUrl(p) && ytdl.isPage(p);
    if (page && !ytdl.have()) send({ error: "This link is a web page, not a video. Videos on YouTube and other sites play with yt-dlp, a free tool.", needYtdl: true });
    else if (page) send({ error: "The site's video couldn't be opened. It may be private, need a sign-in, or the site may have changed: a newer yt-dlp can help.", ytdlFailed: true });
    else send({ error: net.isUrl(p) ? "This link can't be played. Is the address right, and is the stream on?" : "This file can't be played." });
    if (page) return;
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
  if (!open || !v || !(st.dur > 0) || st.live || (!done && (!st.ready || resumeAsk))) return;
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
  player.set("loop-file", p.loop === "one" && !sleepEnd ? "inf" : "no");
  // A new video starts with its own picture: no zoom, pan, turn, mirror or forced shape. The zoom mode stays.
  for (const [k, val] of [["video-zoom", "0"], ["video-pan-x", "0"], ["video-pan-y", "0"], ["video-rotate", "0"], ["video-aspect-override", "-1"], ["vf", ""], ["speed", "1"], ["audio-delay", "0"], ["sub-delay", "0"], ["secondary-sid", "no"], ["sub-visibility", "yes"], ["ab-loop-a", "no"], ["ab-loop-b", "no"], ["vid", "auto"]]) player.set(k, val);
  st.mirror = false; st.v360 = false; vfNow = null; applyPicture();
  applyAf();
  setZoom(p.zoom, true);
  st = { ...st, time: 0, dur: v.dur || 0, ended: false, error: "", loaded: false, ready: false, w: 0, h: 0, aspect: "-1", mirror: false, v360: false, look: { ...LOOK0 }, auto360: false, live: false };
  if (net.isUrl(v.path)) videos.addLink(v.path, v.name);
  if (net.isUrl(v.path) && ytdl.isPage(v.path) && ytdl.have()) setTimeout(() => { if (cur() === v && !st.loaded && !st.error) note("Asking the site for the video…"); }, 600);
  send({ title: net.isUrl(v.path) ? v.name : v.name.replace(/\.[^.]+$/, ""), path: v.path, pos: idx + 1, count: order.length, resume: startAt ? { at: startAt, ask: resumeAsk } : null, needYtdl: false, ytdlFailed: false, ytdlBusy: null, aspect: "-1", mirror: false, v360: false, live: false, link: net.isUrl(v.path), preview: null, tracks: [], chapters: [], chapter: -1, abA: null, abB: null, audioOnly: false, marks: marksOf(v), q: subs.cleanQuery(v.name), ...flags() });
  // mpv reports a value only when it changes, so the controls are told the starting ones here.
  send({ pause: resumeAsk, speed: 1, zoom: 0, rotate: 0, volume: Math.round(Number(player.get("volume")) || p.volume), mute: player.get("mute") === "yes", hwdec: st.hwdec || "" });
  player.command("loadfile", v.path);
  win.setTitle(v.name + " - PowerBeat X");
  if (pip && !pip.isDestroyed()) pip.setTitle(v.name);
  toPage("playing", { path: v.path });
  watchDrops(true);
}
const flags = () => {
  const p = prefs();
  return { loop: p.loop, shuffle: p.shuffle, zoomMode: p.zoom, hw: p.hw, next: idx < order.length - 1 || p.loop === "all", prev: idx > 0 || st.time > 3,
    boost: p.boost, eq: p.eq, level: p.level, subLook: p.sub, subCp: p.subCp, hasKey: !!p.osKey, subLang: firstLang(p.subLang),
    adjust: p.adjust, deint: p.deint, sharpen: p.sharpen, bgPlay: p.bgPlay, sleepAt, sleepEnd, pip: !!pip };
};
function ended() {
  savePos(true);
  const p = prefs();
  if (sleepEnd) { sleepNow(); send({ ended: true }); return; } // the sleep timer was set to the end of this video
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
  list = items.filter((v) => v && typeof v.path === "string").map((v) => ({ path: v.path, name: v.name || (net.isUrl(v.path) ? net.nameOf(v.path) : path.basename(v.path)), dur: v.dur || 0 }));
  if (!list.length) return { error: "Nothing to play." };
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
  searchOpen(false);
  if (pip) pipOff(false);
  setSleep(0, true);
  pausedByMin = false;
  caster.close();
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
const maxVol = () => (prefs().boost ? 200 : 100);
function volume(d) { const v = clamp(Math.round((st.volume ?? prefs().volume) + d), 0, maxVol()); player.set("volume", String(v)); if (st.mute) player.set("mute", "no"); note("Volume " + v + " %" + (v > 100 ? " · boost" : "")); }
const DO = {
  toggle: () => { if (st.ended) { send({ ended: false }); player.command("seek", "0", "absolute"); player.set("pause", "no"); return; } if (resumeAsk) { DO.resume(true); return; } player.command("cycle", "pause"); },
  seek: (s) => seekBy(+s || 0),
  seekTo: (t, exact) => { player.command("seek", String(Math.max(0, +t || 0)), exact ? "absolute+exact" : "absolute"); if (st.ended) send({ ended: false }); },
  seekFrac: (f) => { if (st.dur > 0) DO.seekTo(st.dur * clamp(+f, 0, 1)); },
  next: () => next(1), prev: () => next(-1), close,
  full: (on) => full(on),
  volume: (d) => volume(+d || 0), setVolume: (v) => { player.set("volume", String(clamp(+v, 0, maxVol()))); if (st.mute) player.set("mute", "no"); },
  mute: () => { player.command("cycle", "mute"); note(st.mute ? "Sound on" : "Muted"); },
  speed: (v) => setSpeed(+v || 1), speedStep: (d) => speedStep(+d || 0),
  zoomMode: (m) => setZoom(m), zoomCycle: () => setZoom(ZOOMS[(ZOOMS.indexOf(prefs().zoom) + 1) % ZOOMS.length]),
  aspect: (a) => { if (!ASPECTS.includes(a)) a = "-1"; player.set("video-aspect-override", a); send({ aspect: a }); note(a === "-1" ? "Original shape" : a); },
  aspectCycle: () => DO.aspect(ASPECTS[(ASPECTS.indexOf(st.aspect || "-1") + 1) % ASPECTS.length]),
  zoom: (d) => { const z = clamp((st.zoom || 0) + (+d || 0), -1.5, 3); player.set("video-zoom", z.toFixed(3)); if (z <= 0) { player.set("video-pan-x", "0"); player.set("video-pan-y", "0"); } note("Zoom " + Math.round(2 ** z * 100) + " %"); },
  zoomReset: () => { for (const k of ["video-zoom", "video-pan-x", "video-pan-y"]) player.set(k, "0"); note("Zoom 100 %"); },
  pan: (dx, dy) => { for (const [k, d] of [["video-pan-x", dx], ["video-pan-y", dy]]) { const v = clamp((Number(player.get(k)) || 0) + (+d || 0), -2, 2); player.set(k, v.toFixed(4)); } },
  rotate: () => { const r = ((st.rotate || 0) + 90) % 360; player.set("video-rotate", String(r)); note("Turned " + r + "°"); },
  mirror: () => { const m = !st.mirror; st.mirror = m; applyPicture(); send({ mirror: m }); note(m ? "Mirrored" : "Not mirrored"); },
  loop: (m) => { const order3 = ["off", "all", "one"]; if (!order3.includes(m)) m = order3[(order3.indexOf(prefs().loop) + 1) % 3]; videos.setPrefs({ loop: m }); player.set("loop-file", m === "one" ? "inf" : "no"); send(flags()); note({ off: "Repeat off", all: "Repeat all", one: "Repeat this video" }[m]); },
  shuffle: () => { const on = !prefs().shuffle; videos.setPrefs({ shuffle: on }); const keep = order[idx]; makeOrder(keep); if (!on) idx = keep; send({ ...flags(), pos: idx + 1 }); note(on ? "Shuffle on" : "Shuffle off"); },
  hw: () => { const on = !prefs().hw; videos.setPrefs({ hw: on }); player.set("hwdec", hwdec()); send({ hw: on }); note(on ? "Hardware decoding" : "Software decoding"); },
  lock: (kind) => send({ locked: kind === "kids" ? "kids" : kind ? "on" : "" }),
  resume: (yes) => { resumeAsk = false; send({ resume: null }); if (yes && startAt) player.command("seek", String(startAt), "absolute"); else if (!yes) player.command("seek", "0", "absolute"); player.set("pause", "no"); },
  startOver: () => { send({ resume: null }); player.command("seek", "0", "absolute"); player.set("pause", "no"); },
  sub: () => { player.command("cycle", "sub"); afterPick("sub", "sid"); },
  audio: () => { player.command("cycle", "audio"); afterPick("audio", "aid"); },
  setAudio: (id) => pick("audio", "aid", id), setSub: (id) => pick("sub", "sid", id), setSub2: (id) => pick("sub", "secondary-sid", id),
  subVis: () => { const on = !(st.subVis !== false); player.set("sub-visibility", on ? "yes" : "no"); note(on ? "Subtitles shown" : "Subtitles hidden"); },
  audioDelay: (d, abs) => delay("audio-delay", "ad", d, abs), subDelay: (d, abs) => delay("sub-delay", "sd", d, abs),
  subLine: (dir) => { player.command("sub-seek", dir < 0 ? "-1" : "1"); },
  loadSub: async () => {
    const v = cur(); if (!v) return;
    const r = await dialog.showOpenDialog(win, { title: "Choose a subtitle file", defaultPath: net.isUrl(v.path) ? undefined : path.dirname(v.path), properties: ["openFile", "multiSelections"],
      filters: [{ name: "Subtitles", extensions: ["srt", "ass", "ssa", "vtt", "sub", "idx", "sup", "smi"] }, { name: "All files", extensions: ["*"] }] });
    if (!r.canceled) for (const f of r.filePaths) addSub(f);
  },
  addSubFile: (f) => { if (typeof f === "string" && videos.SUBTITLE.test(f)) addSub(f); else note("Drop a subtitle file here"); },
  sound: (patch) => {
    const keep = {}; for (const k of ["boost", "eq", "level"]) if (patch && k in patch) keep[k] = !!patch[k];
    videos.setPrefs(keep);
    if ("boost" in keep && !keep.boost && (st.volume || 0) > 100) player.set("volume", "100");
    applyAf(); send(flags());
    if ("boost" in keep) note(keep.boost ? "Volume up to 200 %" : "Volume up to 100 %");
    if ("level" in keep) note(keep.level ? "Volume leveling on" : "Volume leveling off");
    if ("eq" in keep) note(keep.eq ? "Equalizer on" : "Equalizer off");
  },
  look: (patch) => { videos.setPrefs({ sub: patch || {} }); applySubLook(); send(flags()); },
  lookReset: () => { videos.setPrefs({ sub: { size: 1, color: "#ffffff", border: "thin", box: false, shadow: true, bold: false, pos: 100, font: "", force: false } }); applySubLook(); send(flags()); note("Subtitle look reset"); },
  subCp: (cp) => {
    videos.setPrefs({ subCp: cp || "auto" }); player.set("sub-codepage", cp || "auto");
    for (const t of (st.tracks || []).filter((t) => t.type === "sub" && t.ext)) player.command("sub-reload", String(t.id));
    send(flags());
  },
  // Room for the bottom controls: mpv measures subtitle margins on a 720-line-high frame.
  subRoom: (px, h) => { room = { px: +px || 0, h: +h || 0 }; placeSubs(); },
  searchOpen: (on) => searchOpen(on),
  ab: () => abLoop(),
  abClear: () => { player.set("ab-loop-a", "no"); player.set("ab-loop-b", "no"); note("Part repeat off"); },
  sleep: (min) => setSleep(+min || 0),
  chapter: (d) => { if (!(st.chapters || []).length) return note("No chapters in this video"); player.command("add", "chapter", String(d < 0 ? -1 : 1)); setTimeout(() => { const c = (st.chapters || [])[st.chapter]; if (c) note(c.name); }, 150); },
  chapterGo: (i) => { const c = (st.chapters || [])[+i]; if (c) { player.command("seek", String(c.t), "absolute+exact"); note(c.name); } },
  mark: () => addMark(), markGo: (i) => { const m = (st.marks || [])[+i]; if (m) { player.command("seek", String(m.t), "absolute+exact"); note("Bookmark " + fmtT(m.t)); } },
  markDel: (i) => { const v = cur(), list = marksOf(v).filter((_, j) => j !== +i); videos.setState(v.path, { marks: list }); send({ marks: list }); },
  frame: (d) => { player.command(+d < 0 ? "frame-back-step" : "frame-step"); note(+d < 0 ? "◂ One frame back" : "One frame on ▸"); },
  snapshot: () => snap(),
  snapFolder: () => { const d = snapDir(); fs.mkdirSync(d, { recursive: true }); shell.openPath(d); },
  adjust: (k, v) => { if (!(k in ADJ)) return; videos.setPrefs({ adjust: { [k]: v } }); player.set(k, String(prefs().adjust[k])); send({ adjust: prefs().adjust }); },
  adjustReset: () => { videos.setPrefs({ adjust: { ...ADJ } }); for (const k of Object.keys(ADJ)) player.set(k, "0"); send({ adjust: prefs().adjust }); note("Picture reset"); },
  deint: (m) => { if (!["auto", "yes", "no"].includes(m)) return; videos.setPrefs({ deint: m }); applyPicture(); send(flags()); note({ auto: "Deinterlace: automatic", yes: "Deinterlace: on", no: "Deinterlace: off" }[m]); },
  sharpen: (m) => { if (!SHARP[m] && m !== "off") return; videos.setPrefs({ sharpen: m }); applyPicture(); send(flags()); note({ off: "Sharpen off", light: "Sharpen: light", strong: "Sharpen: strong" }[m]); },
  audioOnly: () => { const on = !st.audioOnly; player.set("vid", on ? "no" : "auto"); send({ audioOnly: on }); note(on ? "Sound only" : "Picture back"); },
  bgPlay: () => { const on = !prefs().bgPlay; videos.setPrefs({ bgPlay: on }); send(flags()); note(on ? "Keeps playing when minimized" : "Pauses when minimized"); },
  pip: (on) => (on === false || (on === undefined && pip) ? pipOff(true) : pipOn()),
  pipMove: (dx, dy) => { if (!pip) return; const [x, y] = pip.getPosition(); pip.setPosition(Math.round(x + (+dx || 0)), Math.round(y + (+dy || 0))); },
  pipSize: (w) => pipSize(+w),
  key: (k) => { if (k && typeof k === "object") key(k); },
  v360: (on) => set360(on === undefined ? !st.v360 : !!on),
  view: (dx, dy) => turnView(+dx || 0, +dy || 0, 0),
  castFind: () => caster.find(),
  castTo: (id) => caster.start(String(id || "")),
  castStop: () => caster.stop(),
  ytdlGet: () => ytdlGet(false),
  ytdlUpdate: () => ytdlGet(true),
  viewZoom: (d) => turnView(0, 0, (+d || 0) * 8),
  viewReset: () => { if (st.v360) { st.look = { ...LOOK0 }; vfNow = null; applyPicture(); note("View reset"); } },
  search: (q, lang) => findSubs(q, lang),
  whisper: (what, opt) => speech(what, opt),
  getSub: (fileId, lang) => getSub(fileId, lang),
  preview: (t) => preview(+t),
  focus: () => { if (!searching && win && !win.isFocused()) win.focus(); }
};
// Keys from the app's page while the player is open: VLC's keys where they make sense.
for (const k of ["toggle", "seek", "seekTo", "seekFrac", "volume", "setVolume", "mute"]) { const f = DO[k]; DO[k] = (...a) => (caster.routes(k) ? caster.run(k, ...a) : f(...a)); }
function key(k) {
  const { key: K, ctrl, shift } = k, lower = (K || "").toLowerCase();
  if (st.locked) { if (K === "Escape" && st.locked === "on") send({ locked: "" }); return; }
  if (K === " " || lower === "k" || K === "MediaPlayPause") return DO.toggle();
  if ((K === "ArrowLeft" || K === "ArrowRight") && !k.alt) return seekBy((K === "ArrowLeft" ? -1 : 1) * (ctrl ? 60 : shift ? 3 : 10));
  if (K === "ArrowUp" || K === "ArrowDown") return volume(K === "ArrowUp" ? 5 : -5);
  if (K === "Escape") return pip ? pipOff(true) : win.isFullScreen() ? full(false) : close();
  if (K === "Backspace" || (ctrl && lower === "w")) return close();
  if (lower === "f" || K === "F11" || K === "Enter") { if (pip) pipOff(true); return full(); }
  if (shift && lower === "l") return abLoop();
  if (shift && (lower === "n" || lower === "p")) return DO.chapter(lower === "n" ? 1 : -1);
  if (K === "." || lower === "e") return DO.frame(1);
  if (K === ",") return DO.frame(-1);
  if (shift && lower === "s") return snap();
  if (ctrl && lower === "b") return addMark();
  if (lower === "i") return DO.pip();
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
  if (lower === "v") return shift ? DO.subVis() : DO.sub();
  if (lower === "g" || lower === "h") return (shift ? DO.audioDelay : DO.subDelay)(lower === "g" ? -0.1 : 0.1);
  if (k.alt && (K === "ArrowLeft" || K === "ArrowRight")) return DO.subLine(K === "ArrowLeft" ? -1 : 1);
  if (lower === "b") return DO.audio();
  if (K === "Home") return DO.seekTo(0);
  if (/^[0-9]$/.test(K)) return DO.seekFrac(+K / 10);
  if (K === "?" || K === "F1") return ui && ui.webContents.send("vp-help");
}

/* ---------- Audio and subtitle tracks ---------- */
const LANG3 = { eng: "en", fre: "fr", fra: "fr", ger: "de", deu: "de", spa: "es", ita: "it", por: "pt", rus: "ru", jpn: "ja", chi: "zh", zho: "zh", kor: "ko", ara: "ar",
  hin: "hi", tel: "te", tam: "ta", mal: "ml", kan: "kn", ben: "bn", mar: "mr", dut: "nl", nld: "nl", swe: "sv", nor: "no", dan: "da", fin: "fi", pol: "pl", tur: "tr", heb: "he",
  gre: "el", ell: "el", cze: "cs", ces: "cs", hun: "hu", rum: "ro", ron: "ro", tha: "th", vie: "vi", ind: "id", may: "ms", msa: "ms", ukr: "uk", per: "fa", fas: "fa" };
const TO3 = Object.fromEntries(Object.entries(LANG3).map(([a, b]) => [b, a]));
let names = null;
function langName(code) {
  if (!code) return "";
  const c = LANG3[code.toLowerCase()] || code;
  try { names = names || new Intl.DisplayNames(["en"], { type: "language" }); const n = names.of(c); return n && n !== c ? n : code; } catch { return code; }
}
// "en, fr" → mpv's list, with the three-letter codes some files use.
const langs = (s) => String(s || "").split(/[\s,]+/).filter(Boolean).flatMap((c) => [c, TO3[c.toLowerCase()] || LANG3[c.toLowerCase()]]).filter(Boolean).join(",");
const firstLang = (s) => { const c = String(s || "").split(/[\s,]+/).filter(Boolean)[0]; return (c && (LANG3[c.toLowerCase()] || c.toLowerCase())) || (app.getLocale() || "en").slice(0, 2); };
const CH = { 1: "Mono", 2: "Stereo", 6: "5.1", 8: "7.1" };
function tracksFrom(json) {
  let t; try { t = JSON.parse(json || "[]"); } catch { t = []; }
  return t.filter((x) => (x.type === "audio" || x.type === "sub") && !x.albumart).map((x) => {
    const ext = !!x.external, file = x["external-filename"] || "", ch = x["demux-channel-count"] || x["audio-channels"] || 0;
    const lang = langName(x.lang || "");
    const name = ext ? [lang, path.basename(file)].filter(Boolean).join(" · ") : x.title && x.title !== x.lang ? [x.title, lang].filter(Boolean).join(" · ") : lang || (x.type === "audio" ? "Track " : "Subtitle ") + x.id;
    const info = x.type === "audio" ? [String(x.codec || "").toUpperCase(), CH[ch] || (ch ? ch + " ch" : "")].filter(Boolean).join(" ") : [String(x.codec || "").toUpperCase().replace("SUBRIP", "SRT"), x.forced ? "forced" : "", x["hearing-impaired"] ? "SDH" : ""].filter(Boolean).join(" · ");
    return { type: x.type, id: x.id, name, info, ext, file, sel: !!x.selected };
  });
}
const nowTracks = () => tracksFrom(player && player.get("track-list"));
// A choice is kept per video: embedded tracks by number, files by their path (numbers change as files come and go).
const ref = (t) => (!t ? "no" : t.ext ? { file: t.file } : { id: t.id });
function findTrack(type, r, list) {
  if (r === "no") return "no";
  const ts = list.filter((t) => t.type === type), t = r && (r.file ? ts.find((x) => x.ext && x.file.toLowerCase() === r.file.toLowerCase()) : ts.find((x) => !x.ext && x.id === r.id));
  return t ? t.id : null;
}
const trOf = (v) => (v && (videos.getState(v.path) || {}).tr) || {};
function remember(patch) { const v = cur(); if (v) videos.setState(v.path, { tr: { ...trOf(v), ...patch } }); }
function restoreTracks() {
  const v = cur(), tr = trOf(v);
  if (!v || !player) return;
  let list = nowTracks();
  for (const f of tr.subs || []) if (fs.existsSync(f) && !list.some((t) => t.ext && t.file.toLowerCase() === f.toLowerCase())) player.command("sub-add", f, "auto");
  if ((tr.subs || []).length) list = nowTracks();
  for (const [prop, type, key] of [["aid", "audio", "aid"], ["sid", "sub", "sid"], ["secondary-sid", "sub", "sid2"]]) {
    if (tr[key] === undefined) continue;
    const id = findTrack(type, tr[key], list);
    if (id != null) player.set(prop, String(id));
  }
  if (tr.ad) player.set("audio-delay", String(tr.ad));
  if (tr.sd) player.set("sub-delay", String(tr.sd));
}
function pick(type, prop, id) {
  const list = nowTracks(), t = id === "no" || id == null ? null : list.find((x) => x.type === type && x.id === +id);
  if (id !== "no" && !t) return;
  if (prop === "secondary-sid" && t && String(t.id) === String(st.sid)) player.set("sid", "no"); // one track can't be shown twice
  if (prop === "sid" && t && String(t.id) === String(st.sid2)) player.set("secondary-sid", "no");
  player.set(prop, t ? String(t.id) : "no");
  remember({ [prop === "secondary-sid" ? "sid2" : prop]: ref(t) });
  note(t ? (prop === "secondary-sid" ? "Second subtitle: " : "") + t.name : type === "audio" ? "No sound" : prop === "secondary-sid" ? "No second subtitle" : "Subtitles off");
}
function afterPick(type, prop) {
  setTimeout(() => {
    if (!player) return;
    const id = player.get(prop), t = nowTracks().find((x) => x.type === type && String(x.id) === String(id));
    remember({ [prop]: ref(t) });
    note(t ? t.name : type === "audio" ? "No sound" : "Subtitles off");
  }, 120);
}
function delay(prop, key, d, abs) {
  const now = prop === "audio-delay" ? st.adelay || 0 : st.sdelay || 0;
  const v = Math.round(clamp(abs ? +d || 0 : now + (+d || 0), -60, 60) * 1000) / 1000;
  player.set(prop, String(v));
  remember({ [key]: v });
  note((prop === "audio-delay" ? "Sound " : "Subtitles ") + (v === 0 ? "in sync" : (v > 0 ? "later by " : "earlier by ") + Math.abs(v).toFixed(1) + " s"));
}
// A subtitle file added by hand. One next to the video, named after it, loads by itself next time; others are remembered.
function addSub(file) {
  const v = cur();
  if (!v || !file || !player) return false;
  const have = nowTracks().find((t) => t.type === "sub" && t.ext && t.file.toLowerCase() === file.toLowerCase());
  if (have) { pick("sub", "sid", have.id); return true; }
  if (player.command("sub-add", file, "select") < 0) { note("This subtitle file can't be read"); return false; }
  const stem = path.basename(v.path, path.extname(v.path)).toLowerCase();
  const auto = path.dirname(file).toLowerCase() === path.dirname(v.path).toLowerCase() && path.basename(file).toLowerCase().startsWith(stem);
  const list = (trOf(v).subs || []).slice();
  if (!auto && !list.some((x) => x.toLowerCase() === file.toLowerCase())) list.push(file);
  remember({ subs: list, sid: { file } });
  note("Subtitle added");
  return true;
}

/* ---------- Sound: boost, the Music side's equalizer, leveling ---------- */
let sound = null, afNow = null;
function buildAf() {
  const p = prefs(), s = sound || {}, parts = [], r = (x) => Math.round(x * 10) / 10;
  if (p.eq && s.eqOn) {
    if (Math.abs(s.preamp || 0) > 0.05) parts.push(`volume=volume=${r(s.preamp)}dB`);
    (s.gains || []).forEach((g, i) => {
      if (!(Math.abs(g) >= 0.05) || !FREQS[i]) return;
      parts.push(i === 0 ? `lowshelf=f=${FREQS[i]}:g=${r(g)}` : i === 9 ? `highshelf=f=${FREQS[i]}:g=${r(g)}` : `equalizer=f=${FREQS[i]}:t=q:w=1.1:g=${r(g)}`);
    });
  }
  if (p.eq && s.toneOn) {
    const b = ((s.bass ?? 50) - 50) / 50 * 12, t = ((s.treble ?? 50) - 50) / 50 * 12;
    if (Math.abs(b) >= 0.05) parts.push(`lowshelf=f=110:g=${r(b)}`);
    if (Math.abs(t) >= 0.05) parts.push(`highshelf=f=7000:g=${r(t)}`);
  }
  if (p.level) parts.push("dynaudnorm=f=250:g=15:m=8");
  if (parts.length) parts.push("alimiter=limit=0.97:level=0"); // boosted bands can't clip
  return parts.length ? `lavfi=[${parts.join(",")}]` : "";
}
function applyAf() {
  if (!player) return;
  const a = buildAf();
  if (a === afNow) return;
  afNow = a;
  if (player.set("af", a) < 0) { afNow = null; console.warn("video sound filters not accepted:", a); }
}

/* ---------- Subtitle look ---------- */
// mpv measures the margin on a 720-line frame and grows it with the subtitle size, so both are taken out here.
let room = { px: 0, h: 0 };
function placeSubs() {
  if (!player) return;
  const size = clamp(+prefs().sub.size || 1, 0.4, 3), { px, h } = room;
  player.set("sub-margin-y", String(px > 0 && h > 0 ? Math.round(Math.min(px, h * 0.45) * 720 / h / size) : Math.round(22 / size)));
}
function applySubLook() {
  if (!player) return;
  const l = prefs().sub;
  const set = (k, v) => player.set(k, String(v));
  set("sub-scale", clamp(+l.size || 1, 0.4, 3));
  set("sub-color", /^#[0-9a-f]{6}$/i.test(l.color) ? l.color : "#ffffff");
  set("sub-border-color", "#000000");
  set("sub-border-size", { none: 0, thin: 2.5, thick: 5 }[l.border] ?? 2.5);
  set("sub-shadow-offset", l.shadow ? 1.5 : 0);
  set("sub-shadow-color", "#A0000000");
  set("sub-back-color", "#B0000000");
  set("sub-border-style", l.box ? "background-box" : "outline-and-shadow");
  set("sub-bold", l.bold ? "yes" : "no");
  set("sub-pos", clamp(+l.pos || 100, 40, 100));
  set("sub-font", l.font || "sans-serif");
  set("sub-ass-override", l.force ? "force" : "scale"); // styled (ASS) subtitles keep their own look unless asked
  placeSubs();
}

/* ---------- Finding subtitles online ---------- */
let searching = false;
// Typing a search needs the controls window to take the keyboard for a while.
function searchOpen(on) {
  searching = !!on;
  if (!ui || ui.isDestroyed()) return;
  ui.setFocusable(searching);
  if (searching) ui.focus(); else if (win && !win.isDestroyed() && open) win.focus();
}
const found = (m) => { if (ui && !ui.isDestroyed()) ui.webContents.send("vp-found", m); };
// Subtitles for a link go to the app's own subtitles folder, named after the video.
const subFor = (v) => (net.isUrl(v.path) ? path.join(app.getPath("userData"), "subtitles", (v.name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").slice(0, 80) || "video") + ".mkv") : v.path);
// Subtitles from speech (whisper.js): made on this PC, then added like a subtitle file.
function speech(what, opt) {
  if (what === "state") return found({ whisper: { state: whisper.state() } });
  if (what === "stop") return whisper.stop();
  const v = cur(); if (what !== "make" || !v) return;
  whisper.make(v.path, opt || {}, (p) => found({ whisper: p })).then(
    (file) => { if (cur() === v) addSub(file); found({ whisper: { done: path.basename(file), state: whisper.state() } }); },
    (e) => found({ whisper: { error: e.message === "Stopped" ? "Stopped." : e.message, state: whisper.state() } }));
}
async function findSubs(q, lang) {
  const v = cur(); if (!v) return;
  try { found({ list: await subs.search(videos.osKey(), { file: net.isUrl(v.path) ? null : v.path, query: q, lang }) }); }
  catch (e) { found({ error: e instanceof subs.OsError ? e.message : "The search didn't work: " + e.message }); }
}
async function getSub(fileId, lang) {
  const v = cur(); if (!v) return;
  try {
    const r = await subs.download(videos.osKey(), { fileId, file: subFor(v), lang });
    if (cur() !== v) return;
    addSub(r.path);
    found({ got: path.basename(r.path), remaining: r.remaining });
  } catch (e) { found({ error: e instanceof subs.OsError ? e.message : "The download didn't work: " + e.message }); }
}

/* ---------- Casting to a TV ---------- */
const caster = createCaster({
  get player() { return player; }, get st() { return st; }, cur, send, note, prefs, setPrefs: (p) => videos.setPrefs(p),
  savePos: () => savePos(), ended: () => ended(), keepAwake: (on) => keepAwake(on),
  ytdlOptions: () => ({ "script-opts": `ytdl_hook-ytdl_path=[${ytdl.exe()}],ytdl_hook-all_formats=no`, "ytdl-format": "bestvideo[height<=?1080]+bestaudio/best" })
});

/* ---------- Video sites (yt-dlp) ---------- */
const QUALITY = { 480: 480, 720: 720, 1080: 1080, 2160: 2160 };
function ytdlOpts() {
  if (!player) return;
  const on = ytdl.have(), q = QUALITY[prefs().webQuality];
  player.set("ytdl", on ? "yes" : "no");
  // The exact file the user got, never one found elsewhere on the PC; the brackets keep a comma in the path whole.
  player.set("script-opts", `ytdl_hook-ytdl_path=[${ytdl.exe()}],ytdl_hook-all_formats=no`);
  player.set("ytdl-format", q ? `bestvideo[height<=?${q}]+bestaudio/best[height<=?${q}]/best` : "bestvideo+bestaudio/best");
}
// Gets yt-dlp (or a newer one) from the player's message, then tries the video again.
async function ytdlGet(update) {
  if (st.ytdlBusy != null) return;
  send({ ytdlBusy: 0, error: "" });
  try {
    const r = await (update ? ytdl.update : ytdl.install)((p) => send({ ytdlBusy: p < 0 ? -1 : Math.round(p * 100) }));
    ytdlOpts();
    send({ ytdlBusy: null, needYtdl: false, ytdlFailed: false });
    if (r && r.same) note("yt-dlp is up to date");
    if (open && cur()) load();
  } catch (e) { send({ ytdlBusy: null, error: "yt-dlp couldn't be got: " + e.message, needYtdl: !ytdl.have(), ytdlFailed: ytdl.have() }); }
}

/* ---------- Links ---------- */
// mpv gives a live stream the length of what it has so far, so an HLS or DASH link is asked itself whether it goes on.
async function checkLive() {
  const v = cur();
  if (!v || !net.isUrl(v.path) || !player) return;
  const ff = String(player.get("file-format") || "");
  const real0 = String(player.get("stream-open-filename") || "");
  if (!/hls|dash/i.test(ff) && !/\.(m3u8|mpd)(\?|$)/i.test(v.path) && !/\.(m3u8|mpd)(\?|$)/i.test(real0)) return;
  const real = String(player.get("stream-open-filename") || "");
  const live = await net.isLive(/^https?:\/\//i.test(real) ? real : v.path).catch(() => false);
  if (!live || cur() !== v || !open) return;
  st.live = true;
  send({ live: true });
  videos.setState(v.path, { pos: 0 }); // a live stream is never continued from where it was left
}
// A stream's own title (HLS and web videos often have one) replaces the name made from its address.
function linkTitle(t) {
  const v = cur();
  if (!v || !net.isUrl(v.path) || !t) return;
  t = String(t).trim().slice(0, 200);
  if (!t || t === v.path || t === v.name || /\.(m3u8|mpd|php|aspx?)(\?|$)/i.test(t) || /^(index|master|playlist|manifest)(\.\w+)?$/i.test(t)) return;
  try { if (t === decodeURIComponent(new URL(v.path).pathname.split("/").pop())) return; } catch {}
  v.name = t;
  send({ title: t });
  win.setTitle(t + " - PowerBeat X");
  videos.nameLink(v.path, t);
  videos.setState(v.path, { title: t });
}

/* ---------- Repeat a part, sleep timer, bookmarks ---------- */
const fmtT = (s) => { s = Math.max(0, Math.floor(s || 0)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = String(s % 60).padStart(2, "0"); return h ? `${h}:${String(m).padStart(2, "0")}:${x}` : `${m}:${x}`; };
// First press marks A, the second B (the part between repeats), the third ends it. As in VLC.
function abLoop() {
  const t = st.time || 0;
  if (st.abA == null) { player.set("ab-loop-a", String(t)); note("Repeat from " + fmtT(t) + " · press again for the end"); }
  else if (st.abB == null) {
    if (t <= st.abA + 0.3) { note("The end must come after " + fmtT(st.abA)); return; }
    player.set("ab-loop-b", String(t)); note("Repeating " + fmtT(st.abA) + " – " + fmtT(t));
  } else DO.abClear();
}
let sleepT = 0, sleepAt = 0, sleepEnd = false;
// minutes > 0: pause after that long; -1: at the end of this video; 0: off.
function setSleep(min, quiet) {
  clearTimeout(sleepT); sleepAt = 0; sleepEnd = false;
  if (min === -1) sleepEnd = true;
  else if (min > 0) { sleepAt = Date.now() + min * 60000; sleepT = setTimeout(sleepNow, min * 60000); }
  if (player && open) player.set("loop-file", prefs().loop === "one" && !sleepEnd ? "inf" : "no");
  if (quiet) return;
  send({ sleepAt, sleepEnd });
  note(sleepEnd ? "Pauses at the end of this video" : sleepAt ? `Pauses in ${Math.round(min)} min` : "Sleep timer off");
}
function sleepNow() {
  clearTimeout(sleepT); sleepAt = 0; sleepEnd = false;
  if (player && open) player.set("loop-file", prefs().loop === "one" ? "inf" : "no");
  send({ sleepAt, sleepEnd });
  if (open && player) { player.set("pause", "yes"); note("Sleep timer: paused"); }
}
const marksOf = (v) => (v && (videos.getState(v.path) || {}).marks) || [];
function addMark() {
  const v = cur(), t = Math.round((st.time || 0) * 10) / 10;
  if (!v) return;
  const list = marksOf(v).filter((m) => Math.abs(m.t - t) > 1);
  if (list.length >= 50) return note("Up to 50 bookmarks for a video");
  list.push({ t }); list.sort((a, b) => a.t - b.t);
  videos.setState(v.path, { marks: list });
  send({ marks: list });
  note("Bookmark at " + fmtT(t));
}

/* ---------- Snapshots, picture adjustments, deinterlacing, sharpening ---------- */
const ADJ = { brightness: 0, contrast: 0, saturation: 0, gamma: 0, hue: 0 };
const SHARP = { light: "unsharp=5:5:0.6:5:5:0", strong: "unsharp=5:5:1.2:5:5:0" };
const snapDir = () => path.join(app.getPath("pictures"), "PowerBeat X");
function snap() {
  const v = cur(); if (!v || !player) return;
  const dir = snapDir();
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  const stem = net.isUrl(v.path) ? v.name.slice(0, 80) : path.basename(v.path, path.extname(v.path));
  const base = `${stem} ${fmtT(st.time).replace(/:/g, "-")}`.replace(/[<>:"/\\|?*]/g, "_");
  let f = path.join(dir, base + ".png");
  for (let n = 2; fs.existsSync(f) && n < 500; n++) f = path.join(dir, `${base} (${n}).png`);
  const ok = player.command("screenshot-to-file", f, "subtitles") >= 0;
  note(ok ? "Snapshot saved in Pictures › PowerBeat X" : "The snapshot couldn't be saved");
  if (ok) send({ lastSnap: f });
}
// Filters on the picture need the decoded frames in normal memory, so hardware decoding switches to its copying kind then.
let vfNow = null;
const vfWanted = () => [st.v360 ? v360Filter() : "", st.mirror ? "hflip" : "", SHARP[prefs().sharpen] ? `lavfi=[${SHARP[prefs().sharpen]}]` : ""].filter(Boolean).join(",");
const hwdec = () => (!prefs().hw ? "no" : vfWanted() ? "auto-copy-safe" : "auto-safe");
function applyPicture() {
  if (!player) return;
  const p = prefs();
  for (const k of Object.keys(ADJ)) player.set(k, String(p.adjust[k] || 0));
  if (player.set("deinterlace", p.deint) < 0 && p.deint === "auto") player.set("deinterlace", "no"); // older mpv: no "auto"
  const vf = vfWanted();
  if (vf !== vfNow) {
    vfNow = vf;
    player.set("hwdec", hwdec());
    if (player.set("vf", vf) < 0) { console.warn("video filters not accepted:", vf); vfNow = null; }
  }
}

/* ---------- 360° video: the picture is a flat view of the sphere, turned by dragging ---------- */
const LOOK0 = { yaw: 0, pitch: 0, fov: 100 };
// The view is made at the window's shape, at most 1920 wide.
function viewSize() {
  const h = host(), c = h && !h.isDestroyed() ? h.getContentBounds() : { width: 1280, height: 720 };
  const k = Math.min(1920 / Math.max(c.width, 1), 1) * (screen.getDisplayMatching(c).scaleFactor || 1);
  let W = Math.round(c.width * Math.min(k, 1920 / c.width)), H = Math.round(c.height * Math.min(k, 1920 / c.width));
  W = Math.max(64, W - (W % 2)); H = Math.max(64, H - (H % 2));
  return { W, H };
}
const vfov = (fov, W, H) => (2 * Math.atan(Math.tan((fov * Math.PI) / 360) * (H / W)) * 180) / Math.PI;
function v360Filter() {
  const { W, H } = viewSize(), L = st.look || LOOK0;
  return `@v3:lavfi=[v360=input=e:output=flat:yaw=${L.yaw.toFixed(1)}:pitch=${L.pitch.toFixed(1)}:h_fov=${L.fov.toFixed(1)}:v_fov=${vfov(L.fov, W, H).toFixed(1)}:w=${W}:h=${H}:interp=linear]`;
}
function set360(on, quiet) {
  if (!player || !!st.v360 === !!on) return;
  st.v360 = !!on; st.look = { ...LOOK0 };
  applyPicture();
  send({ v360: st.v360 });
  if (!quiet) note(on ? "360° view · drag to look around" : "360° view off");
}
// A sphere video is twice as wide as high; it is shown as one when its name also says so (360, VR, equirect).
function auto360() {
  const v = cur();
  if (st.auto360 || !v || !st.w || !st.h) return;
  st.auto360 = true;
  const r = st.w / st.h;
  if (r > 1.95 && r < 2.05 && /(^|[^0-9])360([^0-9]|$)|\bvr\b|equirect/i.test(v.name)) set360(true);
}
// Turns the view: dx, dy in parts of the window's width and height; zoom in steps of the field of view.
function turnView(dx, dy, zoom) {
  if (!st.v360 || !player) return;
  const L = st.look, { W, H } = viewSize();
  if (zoom) L.fov = Math.min(120, Math.max(30, L.fov + zoom));
  L.yaw = ((L.yaw - (dx || 0) * L.fov + 540) % 360) - 180;
  L.pitch = Math.min(90, Math.max(-90, L.pitch + (dy || 0) * vfov(L.fov, W, H)));
  // Playing: the filter takes the new view from the next frame on. Paused: no new frame comes, so the filter is set again.
  if (st.pause) return redraw();
  for (const [k, val] of [["yaw", L.yaw], ["pitch", L.pitch], ["h_fov", L.fov], ["v_fov", vfov(L.fov, W, H)]])
    if (player.command("vf-command", "v3", k, val.toFixed(2), "v360") < 0) { redraw(); return; }
}
// Sets the filter again with the view as it is now, at most ~8 times a second.
let redrawT = 0, redrawAt = 0;
function redraw() {
  if (redrawT) return;
  const go = () => { redrawT = 0; redrawAt = Date.now(); if (player && open && st.v360) { vfNow = vfWanted(); if (player.set("vf", vfNow) < 0) vfNow = null; } };
  redrawT = setTimeout(go, Math.max(40, 120 - (Date.now() - redrawAt)));
}
let resize360 = 0;
function refit360() { if (!st.v360) return; clearTimeout(resize360); resize360 = setTimeout(() => { if (open && st.v360) applyPicture(); }, 300); }

/* ---------- Picture-in-picture: a small window that stays on top ---------- */
let pip = null, uiOrphan = false;
function uiBack() { if (win.isMinimized()) { uiOrphan = true; ui.setParentWindow(null); } else { uiOrphan = false; ui.setParentWindow(win); } }
const PIPFOLLOW = ["move", "resize"];
function pipAspect() { const r = st.rotate === 90 || st.rotate === 270; const w = st.w || 16, h = st.h || 9; return r ? h / w : w / h; }
function pipOn() {
  if (pip || !open || !surface) return;
  if (win.isFullScreen()) win.setFullScreen(false);
  const a = screen.getDisplayMatching(win.getBounds()).workArea, ar = Math.min(Math.max(pipAspect(), 0.5), 3);
  const W = Math.round(ar >= 1 ? 480 : 300), H = Math.round(W / ar);
  pip = new BrowserWindow({
    x: a.x + a.width - W - 24, y: a.y + a.height - H - 24, width: W, height: H, frame: false, resizable: false, maximizable: false, minimizable: false,
    fullscreenable: false, alwaysOnTop: true, show: false, backgroundColor: "#000000", title: cur() ? cur().name : "PowerBeat X", hasShadow: true,
    icon: path.join(__dirname, "..", "icons", "icon.ico"), webPreferences: { contextIsolation: true, sandbox: true }
  });
  pip.setAlwaysOnTop(true, "floating");
  pip.loadURL("data:text/html,<body style='margin:0;background:%23000'></body>");
  ui.hide();
  surface.moveTo(pip);
  ui.setParentWindow(pip);
  ui.setFocusable(true);
  for (const e of PIPFOLLOW) pip.on(e, fit);
  pip.on("closed", () => { if (pip) { pip = null; if (open) { ui.hide(); surface.moveTo(win); uiBack(); ui.setFocusable(searching); send({ pip: false }); fit(); } } });
  pip.showInactive();
  win.minimize();
  send({ pip: true });
  fit();
  ui.focus(); // keys go to the small window's controls now
  note("Picture in picture");
}
function pipOff(showApp) {
  if (!pip) return;
  const p = pip; pip = null;
  ui.hide();
  surface.moveTo(win);
  uiBack();
  ui.setFocusable(searching);
  send({ pip: false });
  if (!p.isDestroyed()) p.destroy();
  if (showApp) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
  fit();
}
function pipSize(w) {
  if (!pip || !(w > 0)) return;
  const b = pip.getBounds(), a = screen.getDisplayMatching(b).workArea, ar = Math.min(Math.max(pipAspect(), 0.5), 3);
  const W = Math.round(Math.min(Math.max(w, 220), a.width * 0.8)), H = Math.round(W / ar);
  pip.setBounds({ x: b.x, y: b.y, width: W, height: H });
}

/* ---------- Pictures over the seek bar ---------- */
let pv = null, pvBusy = false, pvWant = null, pvN = 0;
function preview(t) {
  const v = cur();
  if (!v || !(t >= 0)) return;
  if (net.isUrl(v.path)) return;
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
  app.on("will-quit", () => caster.shutdown());
  win = opts.win; edge = opts.edge || null;
  // allowed(): false once the paid edition's trial is over without a licence (main.js): no video player then.
  const allowed = opts.allowed || (() => true);
  ipcMain.handle("video-play", (_e, items, at, lk) => (allowed() ? play(items, at, lk) : { error: "The video player needs a licence. See Settings › Licence." }));
  ipcMain.handle("video-gpus", async () => (gpuList || (await findGpus())));
  // Settings › Videos › Video sites.
  const ytdlDone = (r) => { ytdlOpts(); return r; }, ytdlErr = (e) => ({ ...ytdl.state(), error: e.message });
  ipcMain.handle("videos-ytdl", () => ytdl.state());
  ipcMain.handle("videos-ytdl-get", () => ytdl.install().then(ytdlDone, ytdlErr));
  ipcMain.handle("videos-ytdl-update", () => ytdl.update().then(ytdlDone, ytdlErr));
  ipcMain.handle("videos-ytdl-remove", () => ytdl.remove().then(ytdlDone, ytdlErr));
  ipcMain.on("video-key", (_e, k) => { if (open && k) key(k); });
  ipcMain.on("video-look", (_e, lk) => { look = lk || {}; applyLook(); });
  ipcMain.on("video-close", () => close());
  // The Music side's equalizer and tone settings, used on video sound too (if that is on).
  ipcMain.on("video-sound", (_e, snd) => { sound = snd || null; if (player) applyAf(); });
  ipcMain.on("vp", (e, what, ...args) => { if (!ui || e.sender !== ui.webContents || !open || !player) return; const f = DO[what]; if (f) f(...args); });
  ipcMain.on("vp-hello", (e) => { if (ui && e.sender === ui.webContents) { applyLook(); e.sender.send("vp-state", { ...st, ...flags() }); } });
  ipcMain.handle("video-is-open", () => open);
  // The Video side was opened: load mpv and the controls now, so the first video starts sooner.
  ipcMain.on("video-prepare", async () => { try { if (!allowed() || !mpv.available() || !win || open) return; await gpusIfNeeded(); await makeUi(); makePlayer(); } catch (e) { console.warn("video-prepare:", e.message); } });
  win.on("closed", () => {
    if (open) savePos();
    if (pip && !pip.isDestroyed()) pip.destroy();
    pip = null; clearTimeout(sleepT);
    open = false; keepAwake(false); clearInterval(dropGuard);
    if (pv) pv.kill();
    if (player) player.destroy();
    player = null; surface = null; ui = null; win = null;
  });
  // A new graphics card choice is used from the next video on.
  ipcMain.on("video-prefs-changed", () => {
    if (!player) return;
    const p = prefs();
    ytdlOpts();
    player.set("alang", langs(p.audioLang)); player.set("slang", langs(p.subLang)); player.set("sub-codepage", p.subCp || "auto");
    if (open) send(flags());
    if (!open && made !== (gpuName() || "")) { player.destroy(); player = null; }
  });
}

// Saves the current picture, with subtitles, to a file. Used by the tests now, and by the snapshot button later (phase 5).
// "subtitles": the video at its own size; "window": as shown, with zoom and crop.
function snapshot(file, how = "subtitles") { if (!open || !player) return false; return player.command("screenshot-to-file", file, how) >= 0; }

// For the app's tests: read an mpv value, run an mpv command.
const probe = { get: (n) => (player ? player.get(n) : null), cmd: (...a) => (player ? player.command(...a) : -1), set: (n, v) => (player ? player.set(n, v) : -1), pip: () => pip, focusable: () => !!(ui && !ui.isDestroyed() && ui.isFocusable()), cast: () => ({ on: caster.on(), following: caster.following(), st: st.cast || null }) };

module.exports = { register, isOpen: () => open, close, key, snapshot, probe };
