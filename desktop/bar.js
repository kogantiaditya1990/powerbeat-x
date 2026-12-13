// The top bar: a thin window over the whole width of the screen that controls the player, whose own window is hidden meanwhile.
const { BrowserWindow, screen } = require("electron");
const path = require("path");
const { createEdge } = require("./edge");
const { createAppBar } = require("./appbar");

const SIZES = [24, 30, 36, 44]; // height in pixels
const HOW = ["push", "over"]; // other windows stay below it, or it lies over them
const AWAY = ["stay", "line", "hide"]; // when the mouse leaves it: stays open, shrinks to a line, or goes away until the mouse touches the top edge
const DELAYS = [300, 1000, 2000];
const LINE = 4; // the visible part of the shrunk bar
const DWELL = 120, POLL = 80; // milliseconds

// Reads saved or requested options and replaces anything invalid. The older "hide" way of the bar became a choice of its own.
function cleanBar(o) {
  o = o && typeof o === "object" ? o : { how: o };
  const old = o.how === "hide";
  return {
    how: HOW.includes(o.how) ? o.how : old ? "over" : "push",
    away: AWAY.includes(o.away) ? o.away : old ? "hide" : "line",
    size: SIZES.includes(o.size) ? o.size : 30,
    delay: DELAYS.includes(o.delay) ? o.delay : 1000
  };
}

function createBar({ onClose }) {
  let bar = null, edge = null, strap = null, opt = cleanBar(), home = null, full = false, closing = false, seen = "", last = null, target = null, tries = 0, timer = null, leaving = false, reserved = false;
  let open = true, held = false, poll = null, overSince = 0, awaySince = 0, active = false, loaded = false, onReady = null;

  // "push": the strip is kept free for the bar, or only for its line when it shrinks; "over" lies over other windows; "hide" uses edge.js.
  const mode = () => (opt.away === "hide" ? "hide" : opt.how);
  const display = () => screen.getAllDisplays().find((d) => d.id === home) || screen.getPrimaryDisplay();
  const strip = () => { const d = display(), a = mode() === "push" ? d.bounds : d.workArea; return { x: a.x, y: leaving ? d.bounds.y : a.y, width: a.width, height: opt.size }; };

  // Windows keeps the strip free for "push". In the other modes it only tells about full-screen programs (appbar.js).
  const onPlace = (r) => { if (active && mode() === "push") put({ ...screen.screenToDipRect(null, r), height: opt.size }); };
  function put(b) { target = b; tries = 0; bar.setBounds(b); later(); }
  const later = () => { clearTimeout(timer); timer = setTimeout(stay, 150); }; // Windows ignores it while it is still moving windows
  // When the strip is reserved, Windows moves every window out of it, also the bar itself. It goes back, but never in an endless fight.
  function stay() {
    if (!active || mode() === "hide" || !target || tries > 5) return;
    const b = bar.getBounds();
    if (b.x !== target.x || b.y !== target.y || b.height !== target.height) { tries++; bar.setBounds(target); later(); }
  }
  const onFull = (on) => { full = on; if (!active) return; if (on) bar.hide(); else show(); }; // out of the way of films and games
  function show() { if (!active || full) return; bar.showInactive(); bar.setAlwaysOnTop(true, "pop-up-menu"); }
  function place() {
    if (!active) return;
    edge.stop();
    const m = mode();
    leaving = reserved && m !== "push"; // the free area still has the strip cut off; Windows reports the new one soon
    reserved = m === "push";
    if (!reserved) strap.watch(); // first gives the strip back
    const b = strip(); leaving = false;
    put(b); bar.setAlwaysOnTop(true, "pop-up-menu");
    if (m === "hide") edge.set({ side: "top", delay: opt.delay }, true);
    if (m === "push") strap.reserve(screen.dipToScreenRect(null, opt.away === "line" ? { ...b, height: LINE } : b));
    seen = key();
    setOpen(true); watch();
  }
  // Reserving the strip changes the free area of the screen itself, so that alone is no reason to move.
  const key = () => { const d = display(); return JSON.stringify([d.bounds, d.scaleFactor, mode() === "push" ? 0 : d.workArea]); };
  const moved = () => { if (active && key() !== seen) place(); };

  // The shrunk bar is a line at the top of its window; the rest lets clicks through to the windows below.
  function setOpen(v) {
    open = v; overSince = awaySince = 0;
    if (!bar) return;
    bar.setIgnoreMouseEvents(!v, { forward: true });
    if (!bar.webContents.isLoading()) bar.webContents.send("bar-open", v);
  }
  function watch() {
    clearInterval(poll); poll = null;
    if (opt.away !== "line") return;
    poll = setInterval(() => {
      if (!active || full || !bar.isVisible()) return;
      const p = screen.getCursorScreenPoint(), b = bar.getBounds(), now = Date.now();
      const inside = p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
      if (!open) {
        if (inside && p.y < b.y + LINE + 2) { overSince ||= now; if (now - overSince >= DWELL) setOpen(true); } else overSince = 0;
      } else if (inside || held) awaySince = 0;
      else { awaySince ||= now; if (now - awaySince >= opt.delay) setOpen(false); }
    }, POLL);
  }

  // Making the window and loading its page takes seconds, so it is made once, ahead of time, and only shown and hidden after that.
  function make() {
    if (bar) return;
    loaded = false;
    bar = new BrowserWindow({
      ...strip(), show: false, frame: false, thickFrame: false, transparent: true, resizable: false, movable: false, maximizable: false, minimizable: false, fullscreenable: false,
      skipTaskbar: true, hasShadow: false, title: "PowerBeat X", icon: path.join(__dirname, "..", "icons", "icon.ico"), backgroundColor: "#00000000",
      webPreferences: { preload: path.join(__dirname, "preload-bar.js"), contextIsolation: true, backgroundThrottling: false }
    });
    const me = bar;
    strap = createAppBar(me, { onPlace, onFull, screenRect: () => screen.dipToScreenRect(null, display().bounds) });
    edge = createEdge({ win: me, options: {}, getRest: strip, setRest: () => {}, onChange: () => {} });
    me.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    me.webContents.on("will-navigate", (e) => e.preventDefault());
    me.on("move", later);
    me.on("close", (e) => { if (!closing) { e.preventDefault(); onClose(); } }); // Alt+F4 closes the app, not only the bar
    me.on("closed", () => { if (bar === me) { bar = null; active = false; } });
    me.webContents.once("did-finish-load", () => { if (bar !== me) return; loaded = true; if (onReady) { const f = onReady; onReady = null; f(); } });
    me.loadFile(path.join(__dirname, "bar.html"));
  }
  // The bar is shown first; keeping its strip free makes Windows move other windows, which takes a moment, so that follows.
  function start(ready) {
    if (!active) return;
    if (last) bar.webContents.send("bar-state", last);
    setOpen(true);
    bar.setBounds(strip()); show(); ready();
    setTimeout(place, 50); // lets the bar draw itself before Windows is busy moving windows
  }

  return {
    isOpen: () => active,
    prepare: make,
    open(o, near, ready) {
      opt = cleanBar(o); home = screen.getDisplayMatching(near).id; full = reserved = closing = false; open = true; held = false; active = true;
      screen.on("display-metrics-changed", moved); screen.on("display-removed", moved);
      make();
      if (loaded) start(ready); else onReady = () => start(ready);
    },
    // Hides the bar and gives its strip back, after the player's window is shown again.
    close() {
      if (!active) return;
      active = false; onReady = null;
      screen.off("display-metrics-changed", moved); screen.off("display-removed", moved);
      clearInterval(poll); poll = null; clearTimeout(timer);
      bar.hide(); edge.stop(); bar.setIgnoreMouseEvents(false); // hidden first, so it does not flash back while the edge helper lets go
      setImmediate(() => { if (!active && strap) { strap.remove(); reserved = false; } });
    },
    destroy() { if (!bar) return; this.close(); closing = true; strap?.remove(); const b = bar; bar = null; b.destroy(); },
    set(o) { const n = cleanBar(o); if (JSON.stringify(n) !== JSON.stringify(opt)) { opt = n; place(); } },
    send(what, data) { if (what === "bar-state") last = data; if (active && loaded) bar.webContents.send(what, data); },
    hold(v) { held = !!v; edge?.hold(v); },
    isShut: () => active && !open
  };
}
module.exports = { createBar, cleanBar };
