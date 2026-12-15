// Keeps the music library up to date by itself: watches the music folders (and everything in them) and, a few
// seconds after files stop changing, tells the page, which looks through the folders again (rescan in index.html).
// Network folders (\\PC\share) can't always be watched, so they are looked through every few minutes instead.
const fs = require("fs");
const path = require("path");

const SETTLE = 4000, NET_EVERY = 5 * 60e3;
const OTHER = /\.(lrc|m3u8?|pls|xspf|wpl|zpl|asx|wax|wvx|cue)$/i; // lyrics and playlist files are read with the songs

function createWatcher({ audio, onChange, settle = SETTLE, netEvery = NET_EVERY }) {
  let watchers = [], polls = [], timer = null, dirs = [];
  const relevant = (f) => {
    if (!f) return true; // Windows sometimes doesn't say which file
    const name = path.basename(String(f));
    if (name.includes(".pbx-tags")) return false; // the tag editor's copy while it saves
    return !path.extname(name) || audio.test(name) || OTHER.test(name); // no extension: likely a folder
  };
  const changed = (f) => { if (!relevant(f)) return; clearTimeout(timer); timer = setTimeout(() => { timer = null; onChange(); }, settle); };
  const poll = () => polls.push(setInterval(() => changed(null), netEvery));
  const isNet = (d) => /^(\\\\|\/\/)/.test(d);

  function stop() {
    for (const w of watchers) try { w.close(); } catch {}
    for (const p of polls) clearInterval(p);
    watchers = []; polls = []; clearTimeout(timer); timer = null;
  }
  function set(list) {
    const next = [...new Set((list || []).filter((d) => typeof d === "string" && d))];
    if (JSON.stringify(next) === JSON.stringify(dirs)) return dirs.length;
    stop(); dirs = next;
    for (const d of dirs) {
      if (isNet(d)) { poll(); continue; }
      try {
        const w = fs.watch(d, { recursive: true }, (_e, f) => changed(f));
        w.on("error", () => { try { w.close(); } catch {} watchers = watchers.filter((x) => x !== w); poll(); }); // drive removed, folder deleted
        watchers.push(w);
      } catch { poll(); } // not there now (a USB drive): checked now and then
    }
    return dirs.length;
  }
  return { set, stop, relevant };
}

function register(ipcMain, { audio, getWindow }) {
  const w = createWatcher({ audio, onChange: () => { const win = getWindow(); if (win && !win.isDestroyed()) win.webContents.send("library-changed"); } });
  ipcMain.handle("watch-folders", (_e, dirs) => w.set(dirs));
  return w;
}

module.exports = { register, createWatcher };
