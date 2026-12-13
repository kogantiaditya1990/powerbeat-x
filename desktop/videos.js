// The video library: the folders picked in Settings, the videos in them, and a picture, length and size for each.
// Kept in videos.json and thumbs/ in the user's data folder. All of it can be rebuilt from the video files.
// Pictures are made one at a time by thumbs.js in its own process, which closes again when there is nothing to do.
const { app, utilityProcess, shell, dialog, safeStorage } = require("electron");
const subs = require("./subs");
const net = require("./net");
const path = require("path");
const crypto = require("crypto");
const fs = require("fs/promises");
const { readFileSync, writeFileSync, renameSync, existsSync, unlinkSync } = require("fs");
const { pathToFileURL } = require("url");
const { dllPath } = require("./mpv");

const VIDEO = /\.(mp4|m4v|mkv|avi|wmv|mov|webm|ts|m2ts|mts|flv|f4v|3gp|3g2|vob|mpg|mpeg|ogv|asf|rm|rmvb|divx)$/i;
const SUBTITLE = /\.(srt|ass|ssa|vtt|sub|idx|sup|smi)$/i;
const SKIP = /^(\$|\.|System Volume Information$)/i; // the Recycle Bin, hidden and system folders
const VERSION = 1;
// The player's settings. resume: auto, ask or off. next: play the next video when one ends. gpu: auto, power or fast.
// zoom: fit, fill, stretch or 100. loop: off, one or all.
const PREFS = {
  volume: 100, mute: false, hw: true, resume: "auto", next: true, gpu: "auto", zoom: "fit", loop: "off", shuffle: false,
  // Sound: volume up to 200 %, the Music side's equalizer and tone on video sound, volume leveling.
  boost: false, eq: true, level: false,
  // Preferred languages ("en, fr"), the subtitle look and the text encoding of subtitle files.
  subLang: "", audioLang: "", sub: null, subCp: "auto",
  osKey: "", // the OpenSubtitles key, encrypted (subs.js); never handed to a page
  // Picture: brightness and the rest (-100 … 100), deinterlacing (auto, yes, no), sharpening (off, light, strong).
  adjust: null, deint: "auto", sharpen: "off",
  bgPlay: false, // keep playing when the window is minimized
  webQuality: "1080", // the most a video site's picture may be: 480, 720, 1080, 2160 or best
  castEnc: "" // the encoder that worked last time for converting videos for a TV
};
const ADJUST = { brightness: 0, contrast: 0, saturation: 0, gamma: 0, hue: 0 };
const SUB_LOOK = { size: 1, color: "#ffffff", border: "thin", box: false, shadow: true, bold: false, pos: 100, font: "", force: false };
const file = (name) => path.join(app.getPath("userData"), name);
const thumbs = () => file("thumbs");

let db = null, getWindow = () => null, during = (fn) => fn();
let scanning = null, saveTimer = 0, sendTimer = 0;
const missing = new Set(); // folders that couldn't be read at the last look (a shared folder whose PC is off, an unplugged drive)

function load() {
  if (db) return db;
  try { db = JSON.parse(readFileSync(file("videos.json"), "utf8")); } catch {}
  if (!db || db.v !== VERSION || typeof db.items !== "object") db = { v: VERSION, folders: [], hidden: [], seen: [], items: {} };
  for (const k of ["folders", "hidden", "seen", "links"]) if (!Array.isArray(db[k])) db[k] = []; // links: [{ url, name, last }], the last played first
  if (typeof db.state !== "object" || !db.state) db.state = {}; // by path: pos (where it stopped), dur, watched, last (when it was played)
  db.prefs = { ...PREFS, ...(db.prefs || {}) };
  return db;
}
function saveNow() {
  clearTimeout(saveTimer); saveTimer = 0;
  if (!db) return;
  try { writeFileSync(file("videos.json") + ".tmp", JSON.stringify(db)); renameSync(file("videos.json") + ".tmp", file("videos.json")); } catch {}
}
const save = () => { if (!saveTimer) saveTimer = setTimeout(saveNow, 1500); };
// Tells the page something changed, at most a few times a second.
function changed() {
  save();
  if (sendTimer) return;
  sendTimer = setTimeout(() => { sendTimer = 0; const w = getWindow(); if (w && !w.isDestroyed()) w.webContents.send("videos-changed"); }, 400);
}

const inside = (p, dir) => { const r = path.relative(dir, p); return !!r && !r.startsWith("..") && !path.isAbsolute(r); };
const thumbName = (p, it) => crypto.createHash("sha1").update(`${p}|${it.size}|${it.mtime}`).digest("hex").slice(0, 32) + ".jpg";
const dropThumb = (it) => { if (it && it.thumb) try { unlinkSync(path.join(thumbs(), it.thumb)); } catch {} };

// Every video under `dir`. complete: every folder in it could be read, so a video that is not listed was really removed.
async function walk(dir, out = { complete: true, videos: [] }, top = true) {
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { out.complete = false; if (top) out.missing = true; return out; }
  const subs = entries.filter((e) => !e.isDirectory() && SUBTITLE.test(e.name)).map((e) => e.name.toLowerCase());
  for (const e of entries) {
    if (e.isDirectory() || !VIDEO.test(e.name)) continue;
    const p = path.join(dir, e.name);
    try {
      const s = await fs.stat(p);
      const stem = e.name.replace(/\.[^.]+$/, "").toLowerCase() + ".";
      out.videos.push({ path: p, size: s.size, mtime: Math.floor(s.mtimeMs), sub: subs.some((n) => n.startsWith(stem)) });
    } catch { out.complete = false; }
  }
  for (const e of entries) if (e.isDirectory() && !SKIP.test(e.name)) await walk(path.join(dir, e.name), out, false);
  return out;
}

// Looks through every folder again: new videos are added, changed ones get a new picture, removed ones are dropped.
function rescan() {
  if (scanning) return scanning;
  scanning = (async () => {
    load();
    changed();
    const found = new Set(), now = Date.now();
    for (const dir of db.folders.slice()) {
      const r = await walk(dir);
      if (r.missing) missing.add(dir); else missing.delete(dir);
      if (!db.folders.includes(dir)) continue; // removed while it was being read
      const first = !db.seen.includes(dir); // videos found the first time count as new by their file date, not as new to the app
      for (const v of r.videos) {
        found.add(v.path);
        const old = db.items[v.path];
        if (old && old.size === v.size && old.mtime === v.mtime) { old.sub = v.sub; continue; }
        if (old) dropThumb(old);
        db.items[v.path] = { size: v.size, mtime: v.mtime, sub: v.sub, added: old?.added || (first ? v.mtime : now) };
      }
      if (r.complete) for (const p of Object.keys(db.items)) if (inside(p, dir) && !found.has(p)) { dropThumb(db.items[p]); delete db.items[p]; }
      if (!r.missing && first) db.seen.push(dir);
      changed();
    }
    queue();
  })().finally(() => { scanning = null; changed(); });
  return scanning;
}

/* ---------- Pictures ---------- */
let worker = null, busy = null, idle = 0, stuck = 0;
const engine = () => existsSync(dllPath());
const todo = () => Object.keys(load().items).filter((p) => !db.items[p].done);
function queue() { if (!busy) next(); }
function next() {
  clearTimeout(idle);
  const p = engine() ? todo()[0] : null;
  if (!p) { if (worker) idle = setTimeout(() => { if (worker && !busy) { worker.kill(); worker = null; } }, 15000); return; }
  if (!worker) {
    worker = utilityProcess.fork(path.join(__dirname, "thumbs.js"), [], { serviceName: "PowerBeat X thumbnails" });
    worker.on("message", got);
    worker.on("exit", () => { worker = null; if (busy) { finish(busy, { ok: false }); } });
  }
  busy = p;
  const it = db.items[p];
  it.thumb = thumbName(p, it);
  stuck = setTimeout(() => { if (busy === p && worker) worker.kill(); }, 30000); // a file mpv can't get through: skip it
  worker.postMessage({ path: p, out: path.join(thumbs(), it.thumb), dir: thumbs() });
}
function finish(p, m) {
  clearTimeout(stuck);
  busy = null;
  const it = db.items[p];
  if (it) {
    it.done = true;
    if (m.ok) { it.dur = m.dur; it.w = m.w; it.h = m.h; } else it.bad = true;
    if (!m.thumb) it.thumb = null;
    changed();
  }
  setImmediate(next);
}
function got(m) { if (m && m.path === busy) finish(busy, m); }

/* ---------- Where each video stopped ---------- */
const getState = (p) => load().state[p] || null;
function setState(p, patch) {
  if (net.isUrl(p) && /^[a-z0-9+.-]+:\/\/[^/?#]*@/i.test(p)) return; // nothing is remembered for a link with a password in it
  load();
  const s = { ...(db.state[p] || {}), ...patch };
  db.state[p] = s;
  const keys = Object.keys(db.state); // only the last 2000 videos played are remembered
  if (keys.length > 2000) for (const k of keys.sort((a, b) => (db.state[a].last || 0) - (db.state[b].last || 0)).slice(0, keys.length - 2000)) delete db.state[k];
  changed();
}
const getPrefs = () => { const p = { ...load().prefs }; p.sub = { ...SUB_LOOK, ...(p.sub || {}) }; p.adjust = { ...ADJUST, ...(p.adjust || {}) }; return p; };
// What pages may see: everything but the key itself.
const pagePrefs = () => { const p = getPrefs(); p.hasKey = !!p.osKey; delete p.osKey; return p; };
function setPrefs(patch) {
  load();
  for (const k of Object.keys(patch || {})) {
    if (!(k in PREFS)) continue;
    if (k === "sub") { const cur = { ...SUB_LOOK, ...(db.prefs.sub || {}) }; for (const j of Object.keys(patch.sub || {})) if (j in SUB_LOOK) cur[j] = patch.sub[j]; db.prefs.sub = cur; }
    else if (k === "adjust") { const cur = { ...ADJUST, ...(db.prefs.adjust || {}) }; for (const j of Object.keys(patch.adjust || {})) if (j in ADJUST) cur[j] = Math.max(-100, Math.min(100, Math.round(+patch.adjust[j] || 0))); db.prefs.adjust = cur; }
    else db.prefs[k] = patch[k];
  }
  save(); return getPrefs();
}

/* ---------- For the page ---------- */
const thumbUrl = (it) => (it && it.thumb ? pathToFileURL(path.join(thumbs(), it.thumb)).href : null);
function listing() {
  load();
  const st = (p) => db.state[p] || {};
  const items = Object.entries(db.items).map(([p, it]) => ({
    path: p, name: path.basename(p), dir: path.dirname(p), size: it.size, mtime: it.mtime, added: it.added, sub: !!it.sub,
    dur: it.dur || 0, w: it.w || 0, h: it.h || 0, bad: !!it.bad, thumb: thumbUrl(it), pos: st(p).pos || 0, watched: !!st(p).watched, last: st(p).last || 0
  }));
  // Continue watching: videos left part-way (seen before or not), the last one played first. Videos opened from elsewhere count too.
  const recent = Object.entries(db.state).filter(([, s]) => s.pos > 0 && s.last).sort((a, b) => b[1].last - a[1].last).slice(0, 12)
    .map(([p, s]) => { const it = db.items[p], link = net.isUrl(p); return { path: p, name: link ? s.title || net.nameOf(p) : path.basename(p), dir: link ? "" : path.dirname(p), link, size: it?.size || 0, mtime: it?.mtime || 0, added: it?.added || 0, sub: !!it?.sub, dur: s.dur || it?.dur || 0, w: it?.w || 0, h: it?.h || 0, bad: false, thumb: thumbUrl(it), pos: s.pos, watched: false, last: s.last }; });
  return { folders: db.folders, hidden: db.hidden, items, recent, scanning: !!scanning, left: todo().length, engine: engine(),
    links: db.links.map((l) => ({ ...l, pos: st(l.url).pos || 0, dur: st(l.url).dur || 0 })), missing: [...missing].filter((d) => db.folders.includes(d)) };
}
// A link that was played: first in the list, the last 30 kept. Links with a password in them aren't kept.
function addLink(url, name) {
  const c = net.checkLink(url);
  if (c.error || c.secret) return;
  load();
  const old = db.links.find((l) => l.url === c.url);
  db.links = [{ url: c.url, name: String(name || old?.name || c.name).slice(0, 200), last: Date.now() }, ...db.links.filter((l) => l.url !== c.url)].slice(0, 30);
  changed();
}
function nameLink(url, name) { load(); const l = db.links.find((x) => x.url === url); if (l && name) { l.name = String(name).slice(0, 200); changed(); } }
const UNC = /^\\\\[^\\/:*?"<>|]+\\[^\\/:*?"<>|]+/;
const timeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
function addFolders(dirs) {
  load();
  for (const d of dirs) if (!db.folders.some((f) => f === d || inside(d, f))) {
    db.folders = db.folders.filter((f) => !inside(f, d)); // a folder inside the new one is covered by it
    db.folders.push(d);
  }
  changed(); rescan();
}
const cleanName = (s) => String(s || "").trim().replace(/[\\/:*?"<>|]/g, "").replace(/[. ]+$/, "");

function register(ipcMain, opts) {
  getWindow = opts.getWindow; during = opts.during || during;
  ipcMain.handle("videos-get", () => listing());
  ipcMain.handle("videos-prefs", () => pagePrefs());
  ipcMain.handle("videos-set-prefs", (_e, patch) => { const { osKey, ...rest } = patch || {}; setPrefs(rest); return pagePrefs(); });
  // The OpenSubtitles key: typed by the user, kept encrypted. An empty key removes it.
  ipcMain.handle("videos-set-key", (_e, key) => {
    key = String(key || "").trim();
    if (key && !safeStorage.isEncryptionAvailable()) return { error: "Windows can't store the key safely here." };
    setPrefs({ osKey: key ? subs.seal(key) : "" });
    return pagePrefs();
  });
  ipcMain.handle("videos-key-page", () => shell.openExternal(subs.KEY_PAGE));
  ipcMain.handle("videos-forget", (_e, p) => { load(); delete db.state[p]; changed(); return listing(); }); // off Continue watching
  ipcMain.handle("videos-rescan", async () => { await rescan(); return listing(); });
  ipcMain.handle("videos-add-folder", async () => {
    const r = await during(() => dialog.showOpenDialog(getWindow(), { properties: ["openDirectory", "multiSelections"] }));
    if (r.canceled) return null;
    addFolders(r.filePaths);
    return listing();
  });
  // A Windows shared folder typed as \\PC\Share\Folder. It must answer within 10 seconds; one that needs a sign-in is opened in Explorer first.
  ipcMain.handle("videos-add-share", async (_e, p) => {
    p = String(p || "").trim().replace(/\//g, "\\").replace(/\\+$/, "");
    if (!UNC.test(p)) return { error: "Type the shared folder's address, like \\\\PC\\Films." };
    try { const s = await timeout(fs.stat(p), 10000); if (!s.isDirectory()) return { error: "That address is a file, not a folder." }; }
    catch (e) {
      const why = e.message === "timeout" ? "The shared folder didn't answer. Is that PC on?"
        : e.code === "EACCES" || e.code === "EPERM" ? "That shared folder needs a sign-in. Open it once in Explorer and sign in there, then add it again."
        : e.code === "ENOENT" || e.code === "ENOTDIR" || e.code === "EINVAL" ? "No shared folder at that address. Check the PC's name and the folder's name."
        : e.code === "UNKNOWN" || e.code === "ENOTFOUND" || e.code === "EHOSTUNREACH" ? "That PC can't be found on the network. Check its name, and that it's on."
        : "That shared folder can't be opened. If it needs a password, open it once in Explorer and sign in there.";
      return { error: why, share: p };
    }
    addFolders([p]);
    return listing();
  });
  // Opens a shared folder in Explorer, where Windows asks for the sign-in it needs.
  ipcMain.handle("videos-open-share", (_e, p) => { p = String(p || ""); if (UNC.test(p)) shell.openPath(p); });
  ipcMain.handle("videos-link-check", (_e, s) => net.checkLink(s));
  ipcMain.handle("videos-link-forget", (_e, url) => { load(); db.links = url ? db.links.filter((l) => l.url !== url) : []; changed(); return listing(); });
  ipcMain.handle("videos-servers", async () => { try { return { list: await net.discover() }; } catch (e) { return { error: "Media servers couldn't be looked for: " + e.message }; } });
  ipcMain.handle("videos-browse", async (_e, id, objectId) => { try { return await net.browse(String(id), String(objectId ?? "0")); } catch (e) { return { error: e.message === "This operation was aborted" || /timeout/i.test(e.name) ? "The media server didn't answer." : e.message }; } });
  ipcMain.handle("videos-remove-folder", (_e, dir) => {
    load();
    db.folders = db.folders.filter((f) => f !== dir);
    db.seen = db.seen.filter((f) => f !== dir);
    for (const p of Object.keys(db.items)) if (inside(p, dir) && !db.folders.some((f) => inside(p, f))) { dropThumb(db.items[p]); delete db.items[p]; }
    changed();
    return listing();
  });
  ipcMain.handle("videos-hide", (_e, dir, on) => {
    load();
    db.hidden = db.hidden.filter((d) => d !== dir);
    if (on) db.hidden.push(dir);
    changed();
    return listing();
  });
  ipcMain.handle("video-show", (_e, p) => { shell.showItemInFolder(p); });
  // Renames the video and any subtitle files with the same name. The extension stays.
  ipcMain.handle("video-rename", async (_e, p, name) => {
    load();
    const it = db.items[p], ext = path.extname(p), base = cleanName(name.toLowerCase().endsWith(ext.toLowerCase()) ? name.slice(0, -ext.length) : name);
    if (!it) return { error: "This video is no longer in the library." };
    if (!base) return { error: "That name can't be used for a file." };
    const to = path.join(path.dirname(p), base + ext);
    if (to === p) return { ok: true, path: p };
    if (existsSync(to) && to.toLowerCase() !== p.toLowerCase()) return { error: "A file with that name is already in the folder." };
    try { await fs.rename(p, to); } catch (e) { return { error: e.code === "EBUSY" || e.code === "EPERM" ? "The file is in use or can't be changed." : e.message }; }
    const stem = path.basename(p, ext);
    try {
      for (const n of await fs.readdir(path.dirname(p))) {
        if (SUBTITLE.test(n) && n.toLowerCase().startsWith(stem.toLowerCase() + ".")) await fs.rename(path.join(path.dirname(p), n), path.join(path.dirname(p), base + n.slice(stem.length))).catch(() => {});
      }
    } catch {}
    delete db.items[p];
    db.items[to] = it;
    if (db.state[p]) { db.state[to] = db.state[p]; delete db.state[p]; }
    changed();
    return { ok: true, path: to };
  });
  // Moves the video to the Recycle Bin. Videos are never deleted outright.
  ipcMain.handle("video-trash", async (_e, p) => {
    load();
    try { await shell.trashItem(p); } catch (e) { return { error: "It couldn't be moved to the Recycle Bin: " + e.message }; }
    dropThumb(db.items[p]);
    delete db.items[p];
    delete db.state[p];
    changed();
    return { ok: true };
  });
  app.on("before-quit", () => { saveNow(); if (worker) worker.kill(); });
}
// At start: look through the folders once the window is up.
function start() {
  try { for (const n of require("fs").readdirSync(thumbs())) if (n.startsWith(".tmp")) require("fs").rmSync(path.join(thumbs(), n), { recursive: true, force: true }); } catch {} // left by closed picture makers
  if (load().folders.length) rescan();
}

const osKey = () => subs.unseal(getPrefs().osKey);

module.exports = { addLink, nameLink, register, start, rescan, saveNow, getState, setState, getPrefs, setPrefs, pagePrefs, osKey, thumbs, VIDEO, SUBTITLE };
