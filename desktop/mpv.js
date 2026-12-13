// The video engine: libmpv (vendor/mpv/libmpv-2.dll, LGPL build), loaded through koffi only when a video is played.
// mpv draws into a plain child window that sits inside the app's window (createSurface).
const path = require("path");
const fs = require("fs");

const EVENT = { SHUTDOWN: 1, END_FILE: 7, FILE_LOADED: 8, VIDEO_RECONFIG: 17, PLAYBACK_RESTART: 21, PROPERTY_CHANGE: 22 };
const FORMAT = { STRING: 1, FLAG: 3, INT64: 4, DOUBLE: 5 };

const dllPath = () => {
  const dir = path.join(__dirname, "..", "vendor", "mpv").replace(/app\.asar([\\/])/, "app.asar.unpacked$1"); // a DLL can't be loaded from inside the asar
  return path.join(dir, "libmpv-2.dll");
};

let api;
function load() {
  if (api !== undefined) return api;
  try {
    const file = dllPath();
    if (!fs.existsSync(file)) throw new Error("libmpv-2.dll is missing");
    const koffi = require("koffi"), L = koffi.load(file), user = koffi.load("user32.dll");
    const Event = koffi.struct("mpv_event", { event_id: "int", error: "int", reply_userdata: "uint64", data: "void*" });
    const Prop = koffi.struct("mpv_event_property", { name: "const char*", format: "int", data: "void*" });
    const EndFile = koffi.struct("mpv_event_end_file", { reason: "int", error: "int" });
    api = {
      koffi, Event, Prop, EndFile,
      create: L.func("void* mpv_create()"),
      initialize: L.func("int mpv_initialize(void*)"),
      setOption: L.func("int mpv_set_option_string(void*, const char*, const char*)"),
      command: L.func("int mpv_command_string(void*, const char*)"),
      setProperty: L.func("int mpv_set_property_string(void*, const char*, const char*)"),
      getProperty: L.func("void* mpv_get_property_string(void*, const char*)"),
      observe: L.func("int mpv_observe_property(void*, uint64, const char*, int)"),
      wait: L.func("void* mpv_wait_event(void*, double)"),
      wakeup: L.func("void mpv_wakeup(void*)"),
      destroy: L.func("void mpv_terminate_destroy(void*)"),
      free: L.func("void mpv_free(void*)"),
      error: L.func("const char* mpv_error_string(int)"),
      // the child window mpv draws into
      createWindow: user.func("uintptr_t __stdcall CreateWindowExW(uint32 exStyle, str16 cls, str16 name, uint32 style, int x, int y, int w, int h, uintptr_t parent, uintptr_t menu, uintptr_t inst, uintptr_t param)"),
      moveWindow: user.func("int __stdcall MoveWindow(uintptr_t hwnd, int x, int y, int w, int h, int repaint)"),
      showWindow: user.func("int __stdcall ShowWindow(uintptr_t hwnd, int cmd)"),
      destroyWindow: user.func("int __stdcall DestroyWindow(uintptr_t hwnd)"),
      setWindowPos: user.func("int __stdcall SetWindowPos(uintptr_t hwnd, uintptr_t after, int x, int y, int w, int h, uint32 flags)"),
      setParent: user.func("uintptr_t __stdcall SetParent(uintptr_t child, uintptr_t parent)")
    };
  } catch (e) { console.warn("Videos can't be played:", e.message); api = null; }
  return api;
}
const available = () => !!load();

const hwndOf = (win) => { const b = win.getNativeWindowHandle(); return b.length === 8 ? b.readBigUInt64LE() : BigInt(b.readUInt32LE()); };

// A black child window inside `win`, in physical pixels of its client area. mpv draws into it; it never takes the mouse
// (WS_DISABLED), so clicks reach whatever lies over it.
function createSurface(win) {
  const w = load();
  if (!w) return null;
  const WS_CHILD = 0x40000000, WS_DISABLED = 0x08000000, WS_CLIPSIBLINGS = 0x04000000, SS_BLACKRECT = 0x4;
  const hwnd = w.createWindow(0, "STATIC", "", WS_CHILD | WS_DISABLED | WS_CLIPSIBLINGS | SS_BLACKRECT, 0, 0, 1, 1, hwndOf(win), 0, 0, 0);
  if (!hwnd) return null;
  const HWND_TOP = 0, SWP_SHOWWINDOW = 0x40, SWP_HIDEWINDOW = 0x80, SWP_NOACTIVATE = 0x10;
  return {
    hwnd: String(hwnd),
    place(r) { w.setWindowPos(hwnd, HWND_TOP, r.x, r.y, Math.max(1, r.width), Math.max(1, r.height), SWP_SHOWWINDOW | SWP_NOACTIVATE); },
    hide() { w.setWindowPos(hwnd, 0, 0, 0, 0, 0, SWP_HIDEWINDOW | SWP_NOACTIVATE | 0x1 | 0x2); },
    // Moves the picture into another window (picture-in-picture and back). mpv keeps drawing into the same child window.
    moveTo(other) { return !!w.setParent(hwnd, hwndOf(other)); },
    destroy() { w.destroyWindow(hwnd); }
  };
}

// One mpv player. onProp(name, value) for observed properties, onEvent(id, info) for the rest.
// Its events are read on a worker thread (koffi's async calls), so the app never waits for mpv.
function createPlayer({ options = {}, observe = {}, onProp = () => {}, onEvent = () => {} }) {
  const w = load();
  if (!w) return null;
  const h = w.create();
  for (const [k, v] of Object.entries(options)) {
    const r = w.setOption(h, k, String(v));
    if (r < 0) console.warn(`mpv option ${k}: ${w.error(r)}`);
  }
  const r = w.initialize(h);
  if (r < 0) { w.destroy(h); throw new Error("mpv: " + w.error(r)); }
  const names = Object.keys(observe);
  names.forEach((n, i) => w.observe(h, i + 1, n, FORMAT[observe[n]] || FORMAT.STRING));
  let stopping = false, gone = false;
  const onGone = [];
  const finish = () => { gone = true; w.destroy(h); for (const f of onGone.splice(0)) try { f(); } catch {} };

  function value(p) {
    if (!p.data) return null;
    if (p.format === FORMAT.DOUBLE) return w.koffi.decode(p.data, "double");
    if (p.format === FORMAT.FLAG) return w.koffi.decode(p.data, "int") !== 0;
    if (p.format === FORMAT.INT64) return Number(w.koffi.decode(p.data, "int64"));
    if (p.format === FORMAT.STRING) return w.koffi.decode(p.data, "const char*");
    return null;
  }
  function next() {
    w.wait.async(h, -1, (err, ptr) => {
      if (err || gone) return;
      const e = w.koffi.decode(ptr, w.Event);
      if (stopping || e.event_id === EVENT.SHUTDOWN) { finish(); return; }
      if (e.event_id === EVENT.PROPERTY_CHANGE) { const p = w.koffi.decode(e.data, w.Prop); onProp(p.name, value(p)); }
      else if (e.event_id === EVENT.END_FILE) { const f = w.koffi.decode(e.data, w.EndFile); onEvent(e.event_id, { reason: f.reason, error: f.error ? w.error(f.error) : null }); }
      else if (e.event_id) onEvent(e.event_id, null);
      next();
    });
  }
  next();

  const quote = (s) => '"' + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
  return {
    command(...args) { if (gone || stopping) return -1; return w.command(h, args.map((a, i) => (i ? quote(a) : a)).join(" ")); },
    set(name, v) { if (gone || stopping) return -1; return w.setProperty(h, name, String(v)); },
    get(name) {
      if (gone || stopping) return null;
      const p = w.getProperty(h, name);
      if (!p) return null;
      const s = w.koffi.decode(p, "char", -1); w.free(p); return s;
    },
    // Ends the player. The worker thread is woken first, then mpv is destroyed once it returned.
    destroy() { if (stopping || gone) return; stopping = true; w.wakeup(h); },
    // Resolves once mpv has really ended (and closed its files).
    gone() { return gone ? Promise.resolve() : new Promise((r) => onGone.push(r)); }
  };
}

module.exports = { available, createSurface, createPlayer, EVENT, dllPath };
