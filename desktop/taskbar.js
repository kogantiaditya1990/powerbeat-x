// The Windows taskbar and the tray: the song's progress on the taskbar button, Previous, Play/Pause and Next under the
// window's preview, and a tray icon (Settings > Taskbar and tray) whose menu works the player, which can also keep the
// app running there when the window is closed.
const path = require("path");
const { Tray, Menu, nativeImage } = require("electron");

// The button pictures are drawn here, white on clear, as 16×16 shapes made from polygons (Windows wants bitmaps).
const SHAPES = {
  play: [[[4, 2], [14, 8], [4, 14]]],
  pause: [[[3, 2], [7, 2], [7, 14], [3, 14]], [[9, 2], [13, 2], [13, 14], [9, 14]]],
  next: [[[2, 2], [10, 8], [2, 14]], [[11, 2], [14, 2], [14, 14], [11, 14]]],
  prev: [[[14, 2], [6, 8], [14, 14]], [[2, 2], [5, 2], [5, 14], [2, 14]]],
};
function inside(poly, x, y) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
function bitmap(name, size = 32) {
  const polys = SHAPES[name], s = size / 16, buf = Buffer.alloc(size * size * 4), N = 4; // 4×4 samples a pixel: smooth edges
  for (let py = 0; py < size; py++) for (let px = 0; px < size; px++) {
    let hit = 0;
    for (let sy = 0; sy < N; sy++) for (let sx = 0; sx < N; sx++) {
      const x = (px + (sx + 0.5) / N) / s, y = (py + (sy + 0.5) / N) / s;
      if (polys.some((p) => inside(p, x, y))) hit++;
    }
    const a = Math.round((255 * hit) / (N * N)), o = (py * size + px) * 4;
    buf[o] = buf[o + 1] = buf[o + 2] = a; buf[o + 3] = a; // BGRA with the colour multiplied by alpha
  }
  return buf;
}
const images = {};
const img = (name) => images[name] || (images[name] = nativeImage.createFromBitmap(bitmap(name), { width: 32, height: 32, scaleFactor: 2 }));

function createTaskbar({ getWindow, send, toFront, quit }) {
  let st = { has: false, playing: false, cur: 0, dur: 0, title: "", artist: "" }, thumbKey = "", tray = null, mode = "off";
  const win = () => { const w = getWindow(); return w && !w.isDestroyed() ? w : null; };

  function buttons() {
    const w = win();
    if (!w || process.platform !== "win32") return;
    const key = `${st.has}|${st.playing}`;
    if (key === thumbKey) return;
    thumbKey = key;
    const flags = st.has ? [] : ["disabled"];
    w.setThumbarButtons([
      { tooltip: "Previous", icon: img("prev"), flags, click: () => send("prev") },
      { tooltip: st.playing ? "Pause" : "Play", icon: img(st.playing ? "pause" : "play"), flags, click: () => send("play") },
      { tooltip: "Next", icon: img("next"), flags, click: () => send("next") },
    ]);
  }
  function progress() {
    const w = win();
    if (!w) return;
    if (!st.has || !(st.dur > 0)) w.setProgressBar(-1); // nothing, or a stream with no end
    else w.setProgressBar(Math.min(1, st.cur / st.dur), { mode: st.playing ? "normal" : "paused" });
  }
  function trayMenu() {
    if (!tray) return;
    const name = st.has ? `${st.title}${st.artist ? " – " + st.artist : ""}` : "Nothing playing";
    tray.setToolTip(("PowerBeat X\n" + name).slice(0, 127)); // Windows cuts tooltips at 127 characters
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: name.length > 60 ? name.slice(0, 59) + "…" : name, enabled: false },
      { type: "separator" },
      { label: st.playing ? "Pause" : "Play", enabled: st.has, click: () => send("play") },
      { label: "Next", enabled: st.has, click: () => send("next") },
      { label: "Previous", enabled: st.has, click: () => send("prev") },
      { type: "separator" },
      { label: "Show PowerBeat X", click: toFront },
      { label: "Quit", click: quit },
    ]));
  }
  let menuKey = "";
  function update(next) {
    if (!next || typeof next !== "object") return;
    st = { has: !!next.has, playing: !!next.playing, cur: Number(next.cur) || 0, dur: Number(next.dur) || 0, title: String(next.title || "").slice(0, 200), artist: String(next.artist || "").slice(0, 200) };
    buttons(); progress();
    const k = `${st.has}|${st.playing}|${st.title}|${st.artist}`;
    if (k !== menuKey) { menuKey = k; trayMenu(); }
  }
  // off: no tray icon. on: an icon. close: an icon, and closing the window keeps playing there.
  function setMode(m) {
    mode = ["off", "on", "close"].includes(m) ? m : "off";
    if (mode === "off") { if (tray) { tray.destroy(); tray = null; } return; }
    if (!tray) {
      tray = new Tray(path.join(__dirname, "..", "icons", "icon.ico"));
      tray.on("click", toFront);
      menuKey = ""; trayMenu();
    }
  }
  // Called from the window's "close": true when the window was hidden to the tray instead.
  function keepInTray() {
    const w = win();
    if (mode !== "close" || !tray || !w) return false;
    w.hide();
    return true;
  }
  // The thumbnail buttons are lost when the window is shown again after hiding, so they are set again.
  const reshow = () => { thumbKey = ""; buttons(); };
  return { update, setMode, keepInTray, reshow, get mode() { return mode; }, get tray() { return tray; }, destroy: () => setMode("off") };
}

module.exports = { createTaskbar, bitmap };
