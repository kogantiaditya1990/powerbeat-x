// The taskbar button and the tray (desktop/taskbar.js), with stand-ins for Electron's window, Tray and Menu.
const test = require("node:test");
const assert = require("node:assert/strict");

const trays = [];
class Tray { constructor(icon) { this.icon = icon; this.on = (e, f) => { this.onClick = f; }; trays.push(this); } setToolTip(t) { this.tip = t; } setContextMenu(m) { this.menu = m; } destroy() { this.gone = true; } }
const electron = require.resolve("electron");
require.cache[electron] = { id: electron, filename: electron, loaded: true, exports: {
  Tray, Menu: { buildFromTemplate: (t) => t }, nativeImage: { createFromBitmap: (b, o) => ({ size: b.length, ...o }) } } };
const { createTaskbar, bitmap } = require("../desktop/taskbar");

function setup() {
  const sent = [], w = { hidden: false, isDestroyed: () => false, setThumbarButtons(b) { this.buttons = b; }, setProgressBar(v, o) { this.progress = [v, o && o.mode]; }, hide() { this.hidden = true; } };
  let shown = 0, quit = 0;
  const tb = createTaskbar({ getWindow: () => w, send: (x) => sent.push(x), toFront: () => shown++, quit: () => quit++ });
  return { tb, w, sent, shown: () => shown, quit: () => quit };
}
const winOnly = process.platform === "win32" ? test : test.skip;

test("the button pictures have shape", () => {
  const b = bitmap("play"), alpha = (x, y) => b[(y * 32 + x) * 4 + 3];
  assert.equal(b.length, 32 * 32 * 4);
  assert.equal(alpha(12, 16), 255); // inside the triangle
  assert.equal(alpha(30, 2), 0); // outside
});

winOnly("progress and buttons follow the song", () => {
  const { tb, w, sent } = setup();
  tb.update({ has: false });
  assert.deepEqual(w.progress, [-1, undefined]);
  assert.deepEqual(w.buttons.map((b) => b.flags), [["disabled"], ["disabled"], ["disabled"]]);
  tb.update({ has: true, playing: true, cur: 30, dur: 120, title: "Song", artist: "Band" });
  assert.deepEqual(w.progress, [0.25, "normal"]);
  assert.deepEqual(w.buttons.map((b) => b.tooltip), ["Previous", "Pause", "Next"]);
  w.buttons[1].click(); w.buttons[2].click();
  assert.deepEqual(sent, ["play", "next"]);
  tb.update({ has: true, playing: false, cur: 30, dur: 120, title: "Song" });
  assert.deepEqual(w.progress, [0.25, "paused"]);
  assert.equal(w.buttons[1].tooltip, "Play");
  tb.update({ has: true, playing: true, cur: 50, dur: 0, title: "Radio" }); // a stream has no end
  assert.deepEqual(w.progress, [-1, undefined]);
});

test("the tray icon: off, on, and keeping the app running when closed", () => {
  const { tb, w, sent, shown, quit } = setup();
  assert.equal(tb.keepInTray(), false);
  tb.setMode("on");
  const tray = tb.tray;
  assert.ok(tray && /icon\.ico$/.test(tray.icon));
  tb.update({ has: true, playing: true, cur: 1, dur: 10, title: "Song", artist: "Band" });
  assert.equal(tray.tip, "PowerBeat X\nSong – Band");
  assert.deepEqual(tray.menu.filter((i) => i.label).map((i) => i.label), ["Song – Band", "Pause", "Next", "Previous", "Show PowerBeat X", "Quit"]);
  tray.menu.find((i) => i.label === "Next").click();
  tray.menu.find((i) => i.label === "Quit").click();
  tray.onClick();
  assert.deepEqual([sent, shown(), quit()], [["next"], 1, 1]);
  assert.equal(tb.keepInTray(), false); // "on" closes as before
  tb.setMode("close");
  assert.equal(tb.tray, tray); // the same icon
  assert.equal(tb.keepInTray(), true);
  assert.equal(w.hidden, true);
  tb.setMode("off");
  assert.equal(tray.gone, true);
  assert.equal(tb.keepInTray(), false);
  tb.setMode("nonsense");
  assert.equal(tb.mode, "off");
});
