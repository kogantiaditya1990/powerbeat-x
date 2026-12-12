// Auto-hide: the compact player slides off a screen edge and leaves nothing visible.
// It slides back when the mouse rests anywhere on that edge.
const { screen } = require("electron");

const ZONE = 2; // pixels at the screen edge that react to the mouse
const SLIDE = 190, POLL = 100, DWELL = 150, TYPING = 3000, REACH = 2500; // milliseconds
const SIDES = ["left", "right", "top"], DELAYS = [300, 1000, 2000];

// Reads saved or requested options and replaces anything invalid.
function cleanEdge(o) {
  o = o && typeof o === "object" ? o : {};
  return {
    side: SIDES.includes(o.side) ? o.side : null, // null: off
    delay: DELAYS.includes(o.delay) ? o.delay : 1000
  };
}

// getRest() gives the window's place when it is out; setRest(bounds) stores it.
function createEdge({ win, options, getRest, setRest, onChange }) {
  let opt = cleanEdge(options), active = false, pinned = false, held = false, dialogs = 0;
  let out = true, pos = 1, anim = null, poll = null;
  let entered = true; // false while the window was opened by keyboard or taskbar and the mouse has not reached it yet
  let overSince = 0, awaySince = 0, lastKey = 0, reachBy = 0;

  const inside = (p, b, m = 0) => p.x >= b.x - m && p.x < b.x + b.width + m && p.y >= b.y - m && p.y < b.y + b.height + m;

  // Where the window sits when it is out: flush with its edge. Windows adds an invisible border, which is moved past the edge.
  function rest() {
    const b = getRest(), a = screen.getDisplayMatching(b).workArea, frame = Math.max(0, win.getContentBounds().x - win.getBounds().x - 1);
    if (opt.side === "left") b.x = a.x - frame;
    else if (opt.side === "right") b.x = a.x + a.width - b.width + frame;
    else b.y = a.y;
    return b;
  }
  // Sliding past the edge is only possible when nothing is there: no taskbar and no second screen.
  function canSlide(b) {
    const d = screen.getDisplayMatching(b), a = d.workArea, f = d.bounds;
    const [p, flush] = opt.side === "left" ? [{ x: f.x - 2, y: b.y + b.height / 2 }, a.x === f.x]
      : opt.side === "right" ? [{ x: f.x + f.width + 2, y: b.y + b.height / 2 }, a.x + a.width === f.x + f.width]
      : [{ x: b.x + b.width / 2, y: f.y - 2 }, a.y === f.y];
    return flush && !screen.getAllDisplays().some((o) => o.id !== d.id && inside(p, o.bounds, Math.max(b.width, b.height) / 2));
  }
  function place(v) {
    pos = v;
    const b = rest(), slide = canSlide(b), off = 1 - v;
    if (slide) {
      if (opt.side === "left") b.x -= Math.round(off * b.width);
      else if (opt.side === "right") b.x += Math.round(off * b.width);
      else b.y -= Math.round(off * b.height);
    }
    win.setBounds(v === 0 ? rest() : b);
    win.setOpacity(v === 0 ? 0 : slide ? 1 : v);
  }
  function animate(to, done) {
    clearInterval(anim);
    const from = pos, t0 = Date.now();
    anim = setInterval(() => {
      const t = Math.min(1, (Date.now() - t0) / SLIDE), e = 1 - Math.pow(1 - t, 3);
      if (t === 1) { clearInterval(anim); anim = null; }
      place(t === 1 ? to : from + (to - from) * e);
      if (t === 1 && done) done();
    }, 12);
  }

  // The outermost pixels of the chosen side, over the whole height or width of that screen.
  function edgeZone() {
    const d = screen.getDisplayMatching(rest()), a = d.workArea, f = d.bounds;
    if (opt.side === "top") return { x: f.x, y: a.y, width: f.width, height: ZONE };
    return { x: opt.side === "left" ? a.x : a.x + a.width - ZONE, y: f.y, width: ZONE, height: f.height };
  }

  function show() {
    if (!active || out) return;
    out = true; awaySince = 0;
    if (win.isMinimized()) win.restore();
    win.setIgnoreMouseEvents(false);
    win.moveTop();
    animate(1);
    onChange();
  }
  function hide() {
    if (!active || !out) return;
    out = false; overSince = 0;
    animate(0, () => {
      win.setIgnoreMouseEvents(true);
      if (win.isFocused()) win.blur(); // typing goes back to the program below
      onChange();
    });
  }
  function check() {
    const p = screen.getCursorScreenPoint(), now = Date.now();
    if (!out) {
      if (anim) return;
      if (!inside(p, edgeZone())) { overSince = 0; return; }
      overSince = overSince || now;
      if (now - overSince >= DWELL) { entered = true; reachBy = now + REACH; show(); }
      return;
    }
    if (inside(p, win.getBounds(), 4)) { entered = true; awaySince = reachBy = 0; return; }
    if (inside(p, edgeZone())) { awaySince = 0; reachBy = now + REACH; return; } // leaves time to get from the edge to the player
    const keep = now < reachBy || pinned || held || dialogs || anim || now - lastKey < TYPING || (!entered && win.isFocused());
    if (keep) { awaySince = 0; return; }
    awaySince = awaySince || now;
    if (now - awaySince >= opt.delay) hide();
  }

  function start() {
    if (active || !opt.side) return;
    active = true; out = true; pos = 1; entered = false; awaySince = 0;
    win.setAlwaysOnTop(true, "pop-up-menu"); // the default level sits just below the taskbar, so it fails when another app (a dock) moved that
    win.setMinimizable(false); // it hides at the edge instead
    place(1);
    poll = setInterval(check, POLL);
  }
  function stop() {
    if (!active) return;
    clearInterval(poll); clearInterval(anim); anim = null;
    place(1);
    active = false; out = true; pinned = false; held = false;
    win.setIgnoreMouseEvents(false);
    win.setAlwaysOnTop(false);
    win.setMinimizable(true);
  }
  const info = () => ({ ...opt, pinned, hidden: active && !out });

  // After the user dragged the window: keep the new height, and change sides when it was dropped on the other half.
  win.on("moved", () => {
    if (!active || !out || anim) return;
    const b = win.getBounds(), a = screen.getDisplayMatching(b).workArea, before = opt.side;
    if (opt.side !== "top") opt.side = b.x + b.width / 2 < a.x + a.width / 2 ? "left" : "right";
    setRest(b); place(1);
    if (before !== opt.side) onChange();
  });
  win.on("resized", () => { if (active && out && !anim) { setRest(win.getBounds()); place(1); } });
  win.on("focus", () => { if (active && !out && !anim) { entered = false; show(); } });
  win.webContents.on("before-input-event", (_e, i) => { if (i.type === "keyDown") lastKey = Date.now(); });
  const replace = () => { if (!active || anim) return; place(out ? 1 : 0); };
  screen.on("display-metrics-changed", replace);
  screen.on("display-removed", replace);
  win.on("closed", () => {
    clearInterval(poll); clearInterval(anim); active = false;
    screen.off("display-metrics-changed", replace); screen.off("display-removed", replace);
  });

  return {
    start, stop, info, rest,
    isActive: () => active,
    options: () => ({ ...opt }),
    set(o, canStart) {
      if ("pinned" in o) pinned = !!o.pinned;
      const next = cleanEdge({ ...opt, ...o });
      if (next.side !== opt.side) { const keep = pinned; stop(); pinned = keep && !!next.side; }
      opt = next;
      if (canStart) start();
      return info();
    },
    hold(v) { held = !!v; },
    async during(fn) { dialogs++; try { return await fn(); } finally { dialogs--; } } // stays out while a file dialog is open
  };
}
module.exports = { createEdge, cleanEdge };
