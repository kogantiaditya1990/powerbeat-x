// Windows desktop shell for PowerBeat X. Loads the same index.html as the web version
// and gives it native file/folder access through preload.js.
const { app, BrowserWindow, ipcMain, dialog, globalShortcut, Menu, shell, nativeTheme } = require("electron");
const path = require("path");
const fs = require("fs/promises");
const { pathToFileURL } = require("url");

const AUDIO = /\.(mp3|m4a|aac|flac|ogg|oga|opus|wav|webm|mp4|weba|lrc|m3u8?)$/i; // music, lyrics and playlists
let win;

async function scan(dir, out = []) {
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await scan(p, out);
    else if (AUDIO.test(e.name)) out.push({ name: e.name, path: p, url: pathToFileURL(p).href });
  }
  return out;
}

const MAX_HEAD = 32 * 1024 * 1024; // upper limit for one file's tags; FLACs with large scans reach 17 MB
async function tagLength(read) {
  const h = await read(0, 10);
  if (h.length === 10 && h.toString("latin1", 0, 3) === "ID3") { // MP3: the header states the tag size
    const size = ((h[6] & 127) << 21) | ((h[7] & 127) << 14) | ((h[8] & 127) << 7) | (h[9] & 127);
    return Math.min(MAX_HEAD, size + 10 + 4096);
  }
  if (h.toString("latin1", 0, 4) === "fLaC") { // FLAC: walk the metadata blocks up to the last one
    let pos = 4;
    while (pos < MAX_HEAD) {
      const b = await read(pos, 4);
      if (b.length < 4) break;
      pos += 4 + b.readUIntBE(1, 3);
      if (b[0] & 128) break;
    }
    return Math.min(MAX_HEAD, pos + 4096);
  }
  return 2 * 1024 * 1024; // MP4 and others: tags sit near the start
}

function createWindow() {
  win = new BrowserWindow({
    width: 1320, height: 840, minWidth: 420, minHeight: 600,
    backgroundColor: "#0a0b0e", title: "PowerBeat X", icon: path.join(__dirname, "..", "icons", "icon.ico"), autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      additionalArguments: ["--app-version=" + app.getVersion()], // shown on the About screen
      contextIsolation: true,
      // Local file:// audio must feed the Web Audio graph (EQ, visualizer).
      // Chromium treats each file:// URL as cross-origin, which would mute it, so web security is off.
      // The window only ever loads this app's own local index.html.
      webSecurity: false
    }
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, "..", "index.html"));
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
}

ipcMain.handle("pick-files", async () => {
  const r = await dialog.showOpenDialog(win, {
    properties: ["openFile", "multiSelections"],
    filters: [{ name: "Audio", extensions: ["mp3", "m4a", "aac", "flac", "ogg", "oga", "opus", "wav", "webm", "weba", "mp4", "lrc", "m3u", "m3u8"] }]
  });
  if (r.canceled) return null;
  return r.filePaths.map((p) => ({ name: path.basename(p), path: p, url: pathToFileURL(p).href }));
});
ipcMain.handle("pick-folder", async () => {
  const r = await dialog.showOpenDialog(win, { properties: ["openDirectory"] });
  if (r.canceled) return null;
  return { folder: r.filePaths[0] }; // the page scans it next, so it can show a message first
});
ipcMain.handle("scan-folder", (_e, dir) => scan(dir));
ipcMain.handle("read-head", async (_e, p) => {
  // Returns only the part of the file that holds the tags, not the audio after it.
  const fh = await fs.open(p, "r");
  try {
    const read = async (pos, len) => { const b = Buffer.allocUnsafeSlow(len); const { bytesRead } = await fh.read(b, 0, len, pos); return b.subarray(0, bytesRead); };
    return await read(0, await tagLength(read));
  } finally { await fh.close(); }
});
ipcMain.handle("read-text", async (_e, p) => {
  const b = await fs.readFile(p);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(b); } catch { return new TextDecoder("windows-1252").decode(b); } // older .m3u and .lrc files
});

// Moves a playlist file to the Recycle Bin. Playlist files only, never music.
ipcMain.handle("trash-playlist", async (_e, p) => {
  if (!path.isAbsolute(p) || !/\.m3u8?$/i.test(p)) throw new Error("Not a playlist file");
  try { await fs.access(p); } catch (e) { if (e.code === "ENOENT") return "missing"; throw e; }
  await shell.trashItem(path.normalize(p));
  return "deleted";
});

// Matches the title bar and window color to the theme picked in the app.
ipcMain.on("set-look", (_e, light, bg) => {
  nativeTheme.themeSource = light ? "light" : "dark";
  if (win && /^#[0-9a-f]{6}$/i.test(bg)) win.setBackgroundColor(bg);
});

app.whenReady().then(() => {
  createWindow();
  const send = (k) => win && win.webContents.send("media-key", k);
  globalShortcut.register("MediaPlayPause", () => send("play"));
  globalShortcut.register("MediaNextTrack", () => send("next"));
  globalShortcut.register("MediaPreviousTrack", () => send("prev"));
});
app.on("will-quit", () => globalShortcut.unregisterAll());
app.on("window-all-closed", () => app.quit());
