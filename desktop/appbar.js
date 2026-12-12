// Asks Windows to keep the bar's strip of the screen free, the way the taskbar does, and tells when a full-screen program opens.
// Without the koffi library, or when Windows refuses, the bar still works: it then only covers what is below.
const NEW = 0, REMOVE = 1, QUERYPOS = 2, SETPOS = 3, TOP = 1; // Windows' numbers for SHAppBarMessage
const POSITION = 1, FULLSCREEN = 2; // what Windows reports
const SHELL = /^(Progman|WorkerW|XamlExplorerHostIslandWindow|MultitaskingViewFrame|ForegroundStaging|Windows\.UI\.Core\.CoreWindow)$/; // the desktop, task view and start menu fill the screen too

let api;
function load() {
  if (api !== undefined) return api;
  try {
    const koffi = require("koffi"), shell = koffi.load("shell32.dll"), user = koffi.load("user32.dll");
    const RECT = koffi.struct("RECT", { left: "int32", top: "int32", right: "int32", bottom: "int32" });
    const DATA = koffi.struct("APPBARDATA", { cbSize: "uint32", hWnd: "uintptr_t", uCallbackMessage: "uint32", uEdge: "uint32", rc: RECT, lParam: "intptr_t" });
    api = {
      size: koffi.sizeof(DATA),
      message: shell.func("uintptr_t __stdcall SHAppBarMessage(uint32 msg, _Inout_ APPBARDATA *data)"),
      register: user.func("uint32 __stdcall RegisterWindowMessageW(str16 name)"),
      foreground: user.func("uintptr_t __stdcall GetForegroundWindow()"),
      rect: user.func("int __stdcall GetWindowRect(uintptr_t hwnd, _Out_ RECT *rect)"),
      name: user.func("int __stdcall GetClassNameW(uintptr_t hwnd, void *name, int max)")
    };
  } catch (e) { console.warn("The top bar can't reserve its place:", e.message); api = null; }
  return api;
}

// onPlace(rect): where Windows wants the bar. screenRect(): the bar's screen. Both in physical pixels.
// onFull(on): a full-screen program is on that screen.
function createAppBar(win, { onPlace, onFull, screenRect }) {
  const w = load();
  if (!w) return { reserve() {}, watch() {}, remove() {} };
  const b = win.getNativeWindowHandle(), hWnd = b.length === 8 ? b.readBigUInt64LE() : b.readUInt32LE();
  const callback = w.register("PowerBeatXBar"), restarted = w.register("TaskbarCreated");
  let registered = false, want = null, have = "", full = false;
  const data = (rc) => ({ cbSize: w.size, hWnd, uCallbackMessage: callback, uEdge: TOP, rc: rc || { left: 0, top: 0, right: 0, bottom: 0 }, lParam: 0 });
  const register = () => { if (!registered) registered = !!Number(w.message(NEW, data())); };
  const remove = () => { if (registered) w.message(REMOVE, data()); registered = false; have = ""; };
  function place() {
    if (!registered || !want) return;
    const d = data({ left: want.x, top: want.y, right: want.x + want.width, bottom: want.y + want.height });
    w.message(QUERYPOS, d);
    d.rc.bottom = d.rc.top + want.height;
    w.message(SETPOS, d);
    const r = { x: d.rc.left, y: d.rc.top, width: d.rc.right - d.rc.left, height: d.rc.bottom - d.rc.top }, text = JSON.stringify(r);
    if (text !== have) { have = text; onPlace(r); }
  }
  // Windows' own message about this also comes for some maximized windows, and not always when it should. So the front window is measured.
  function check() {
    if (win.isDestroyed()) return;
    const h = w.foreground(), r = {}, s = screenRect(), b = Buffer.alloc(512);
    const on = !!Number(h) && !!w.rect(h, r) && r.left <= s.x && r.top <= s.y && r.right >= s.x + s.width && r.bottom >= s.y + s.height && !SHELL.test(b.toString("utf16le", 0, w.name(h, b, 250) * 2));
    if (on !== full) onFull(full = on);
  }
  const timer = setInterval(check, 700);
  win.on("closed", () => clearInterval(timer));
  win.hookWindowMessage(callback, (wParam, lParam) => {
    const what = wParam.readUInt32LE(0);
    if (what === POSITION) setImmediate(place); // another bar or the taskbar moved
    if (what === FULLSCREEN) check();
  });
  win.hookWindowMessage(restarted, () => { registered = false; have = ""; register(); place(); }); // Explorer was started again
  return {
    reserve(rect) { want = rect; have = ""; register(); place(); },
    watch() { if (want) remove(); want = null; register(); },
    remove
  };
}
module.exports = { createAppBar };
