// Import and export of single playlists: the file dialogs, and reading and writing the files.
const { app, dialog } = require("electron");
const path = require("path");
const fs = require("fs/promises");
const { pathToFileURL } = require("url");
const { FORMATS, READABLE, readPlaylist, writePlaylist, slashes } = require("./playlist-formats");
const { createResolver } = require("./playlist-resolve");

const MAX_SIZE = 20 * 1024 * 1024;
const safeName = (s) => String(s).replace(/[<>:"/\\|?*\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "").slice(0, 120) || "Playlist";
const exists = async (p) => { try { return (await fs.stat(p)).isFile(); } catch { return false; } };
const item = async (p) => {
  const full = path.normalize(p), s = await fs.stat(full);
  return { name: path.basename(full), path: full, url: pathToFileURL(full).href, size: s.size, mtime: Math.floor(s.mtimeMs) };
};

// Reads the files and finds their songs. library: [{ path, duration }] of the songs the app has.
async function read(files, library) {
  const out = { lists: [], errors: [] };
  for (const file of files) {
    try {
      if ((await fs.stat(file)).size > MAX_SIZE) throw new Error("The file is too big to be a playlist");
      const resolve = createResolver({ dir: path.dirname(file), library, exists });
      for (const l of readPlaylist(await fs.readFile(file), file)) {
        const entries = [];
        for (const e of l.entries) {
          const r = await resolve(e);
          if (r.path && r.inLibrary === false) r.item = await item(r.path).catch(() => null);
          entries.push(r);
        }
        out.lists.push({ file: slashes(file), name: l.name, entries });
      }
    } catch (e) { out.errors.push({ file: path.basename(file), message: e.code ? "The file couldn't be read" : e.message }); }
  }
  return out;
}

async function save(file, format, lists, relative) {
  const { text, full } = writePlaylist(format, lists, { file, relative });
  await fs.writeFile(file + ".tmp", text); // finished first, so an older file is never replaced by half a file
  await fs.rename(file + ".tmp", file).catch(async (e) => { await fs.unlink(file + ".tmp").catch(() => {}); throw e; });
  return full;
}
// A name in the folder that no file has yet.
async function freeName(dir, name, ext) {
  for (let i = 1; ; i++) {
    const file = path.join(dir, `${name}${i > 1 ? ` (${i})` : ""}.${ext}`);
    try { await fs.access(file); } catch { return file; }
  }
}

function register(ipcMain, { during, getWindow }) {
  const on = (name, fn) => ipcMain.handle(name, async (_e, ...a) => { try { return { ok: await fn(...a) }; } catch (e) { return { error: e.message }; } });
  on("playlists-open", async (library) => {
    const r = await during(() => dialog.showOpenDialog(getWindow(), { title: "Import playlists", defaultPath: app.getPath("music"), properties: ["openFile", "multiSelections"], filters: [{ name: "Playlists", extensions: READABLE }, { name: "All files", extensions: ["*"] }] }));
    if (r.canceled) return null;
    return read(r.filePaths, Array.isArray(library) ? library : []);
  });
  // One playlist, or any number in the app's own format: one file. Otherwise one file each in a chosen folder.
  on("playlists-save", async ({ format, relative }, lists) => {
    if (!FORMATS[format] || !Array.isArray(lists) || !lists.length) throw new Error("Nothing to export");
    const files = [];
    let full = 0;
    try {
      if (lists.length === 1 || format === "json") {
        const name = lists.length === 1 ? safeName(lists[0].name) : "PowerBeat X playlists";
        const r = await during(() => dialog.showSaveDialog(getWindow(), { title: "Export playlist", defaultPath: path.join(app.getPath("music"), `${name}.${format}`), filters: [{ name: FORMATS[format], extensions: [format] }] }));
        if (r.canceled || !r.filePath) return null;
        full = await save(r.filePath, format, lists, relative);
        files.push(r.filePath);
      } else {
        const r = await during(() => dialog.showOpenDialog(getWindow(), { title: "Folder for the playlists", defaultPath: app.getPath("music"), properties: ["openDirectory", "createDirectory"] }));
        if (r.canceled) return null;
        for (const l of lists) {
          const file = await freeName(r.filePaths[0], safeName(l.name), format);
          full += await save(file, format, [l], relative);
          files.push(file);
        }
      }
    } catch (e) { console.warn(e); throw new Error("The file couldn't be saved there. Choose another folder"); }
    return { files: files.map(slashes), full };
  });
}

module.exports = { register, read, save };
