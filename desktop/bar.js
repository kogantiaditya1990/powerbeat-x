// The top bar: a thin window over the whole width of the screen that controls the player, whose own window is hidden meanwhile.
const { BrowserWindow, screen } = require("electron");
const path = require("path");
const { createEdge } = require("./edge");
const { createAppBar } = require("./appbar");

const HEIGHT = 44;
const HOW = ["push", "over", "hide"]; // other windows stay below it, it covers them, or it hides until the mouse touches the top edge
const cleanHow = (h) => (HOW.includes(h) ? h : "push");

function createBar({ onClose }) {
  let bar = null, edge = null, strap = null, how = "push", home = null, full = false, closing = false, seen = "", last = null, target = null, tries = 0, timer = null, leaving = false, reserved = false;

  const display = () => screen.getAllDisplays().find((d) => d.id === home) || screen.getPrimaryDisplay();
  const strip = () => { const d = display(), a = how === "push" ? d.bounds : d.workArea; return { x: a.x, y: leaving ? d.bounds.y : a.y, width: a.width, height: HEIGHT }; };

  // Windows keeps the strip free for "push". In the other modes it only tells about full-screen programs (appbar.js).
  const onPlace = (r) => { if (bar && how === "push") put(screen.screenToDipRect(null, r)); };
  function put(b) { target = b; tries = 0; bar.setBounds(b); later(); }
  const later = () => { clearTimeout(timer); timer = setTimeout(stay, 150); }; // Windows ignores it while it is still moving windows
  // When the strip is reserved, Windows moves every window out of it, also the bar itself. It goes back, but never in an endless fight.
  function stay() {
    if (!bar || how === "hide" || !target || tries > 5) return;
    const b = bar.getBounds();
    if (b.x !== target.x || b.y !== target.y) { tries++; bar.setBounds(target); later(); }
  }
  const onFull = (on) => { full = on; if (on) bar?.hide(); else show(); }; // out of the way of films and games
  function show() { if (!bar || full) return; bar.showInactive(); bar.setAlwaysOnTop(true, "pop-up-menu"); }
  function place() {
    if (!bar) return;
    edge.stop();
    leaving = reserved && how !== "push"; // the free area still has the strip cut off; Windows reports the new one soon
    reserved = how === "push";
    if (!reserved) strap.watch(); // first gives the strip back
    const b = strip(); leaving = false;
    put(b); bar.setAlwaysOnTop(true, "pop-up-menu");
    if (how === "hide") { edge.set({ side: "top", delay: 1000 }, true); }
    if (how === "push") strap.reserve(screen.dipToScreenRect(null, b));
    seen = key();
  }
  // Reserving the strip changes the free area of the screen itself, so that alone is no reason to move.
  const key = () => { const d = display(); return JSON.stringify([d.bounds, d.scaleFactor, how === "push" ? 0 : d.workArea]); };
  const moved = () => { if (bar && key() !== seen) place(); };

  return {
    isOpen: () => !!bar,
    open(h, near, ready) {
      how = cleanHow(h); home = screen.getDisplayMatching(near).id; full = reserved = closing = false;
      bar = new BrowserWindow({
        ...strip(), show: false, frame: false, thickFrame: false, resizable: false, movable: false, maximizable: false, minimizable: false, fullscreenable: false,
        title: "PowerBeat X", icon: path.join(__dirname, "..", "icons", "icon.ico"), backgroundColor: "#0a0b0e",
        webPreferences: { preload: path.join(__dirname, "preload-bar.js"), contextIsolation: true, backgroundThrottling: false }
      });
      const me = bar;
      strap = createAppBar(me, { onPlace, onFull, screenRect: () => screen.dipToScreenRect(null, display().bounds) });
      edge = createEdge({ win: me, options: {}, getRest: strip, setRest: () => {}, onChange: () => {} });
      me.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      me.webContents.on("will-navigate", (e) => e.preventDefault());
      me.on("move", later);
      me.on("close", (e) => { if (!closing) { e.preventDefault(); onClose(); } }); // Alt+F4 closes the app, not only the bar
      me.webContents.once("did-finish-load", () => { if (bar !== me) return; if (last) me.webContents.send("bar-state", last); place(); show(); ready(); });
      me.loadFile(path.join(__dirname, "bar.html"));
      screen.on("display-metrics-changed", moved); screen.on("display-removed", moved);
    },
    close() {
      if (!bar) return;
      screen.off("display-metrics-changed", moved); screen.off("display-removed", moved);
      strap.remove(); strap = null; closing = true; const b = bar; bar = null; edge.stop(); b.destroy();
    },
    set(h) { h = cleanHow(h); if (h !== how) { how = h; place(); } },
    send(what, data) { if (what === "bar-state") last = data; if (bar && !bar.webContents.isLoading()) bar.webContents.send(what, data); },
    hold(v) { edge?.hold(v); }
  };
}
module.exports = { createBar, cleanHow };
