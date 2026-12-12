// Export and import: everything the app knows in one file. The music files are not in it, only where they are.
const { app, dialog } = require("electron");
const path = require("path");
const fs = require("fs/promises");
const library = require("./library");

const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const two = (n) => String(n).padStart(2, "0");
const day = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const FILTERS = [{ name: "PowerBeat X backup", extensions: ["json", "txt"] }];

// now: what the page knows, as JSON texts { store, edge, queue, position, library }.
async function write(to, now) {
  const part = (k) => (typeof now[k] === "string" && now[k] ? now[k] : "null");
  const covers = await library.pickedCovers(now.library);
  const text = `{"app":"powerbeat-x","kind":"backup","v":1,"made":${JSON.stringify(new Date().toISOString())},"version":${JSON.stringify(app.getVersion())},` +
    `"store":${part("store")},"edge":${part("edge")},"queue":${part("queue")},"position":${part("position")},"library":${part("library")},"covers":${JSON.stringify(covers)}}`;
  await fs.writeFile(to + ".tmp", text); // finished first, so an older backup is never replaced by half a file
  await fs.rename(to + ".tmp", to).catch(async (e) => { await fs.unlink(to + ".tmp").catch(() => {}); throw e; });
}

function read(text) {
  let d;
  try { d = JSON.parse(text.replace(/^\ufeff/, "")); } catch { throw new Error("This file isn't a PowerBeat X export"); }
  if (isObject(d) && d.app === "powerbeat-x" && d.kind === "backup" && isObject(d.store)) {
    if (d.v > 1) throw new Error("This export was made with a newer PowerBeat X. Update the app first");
    return d;
  }
  // The text that versions up to 0.1.3 exported: settings, playlists and sort only.
  if (isObject(d) && d.app === "pulse" && isObject(d.settings)) return { store: { settings: d.settings, playlists: d.playlists, sort: d.sort } };
  throw new Error("This file isn't a PowerBeat X export");
}

// Music that is in another place now: changes the start of every path, in values and in names.
const plain = (p) => p.replace(/\\/g, "/").replace(/\/+$/, "");
function mover(moves) {
  const list = moves.map(([from, to]) => ({ from: plain(from).toLowerCase(), to: plain(to) })).sort((a, b) => b.from.length - a.from.length);
  const text = (s) => {
    for (const { from, to } of list) {
      if (s.length < from.length || s.slice(0, from.length).replace(/\\/g, "/").toLowerCase() !== from) continue;
      const rest = s.slice(from.length);
      if (rest && rest[0] !== "/" && rest[0] !== "\\") continue; // another folder that only starts the same
      const back = s.includes("\\"), out = to + rest;
      return (back ? out.replace(/\//g, "\\") : out) + (/^[a-z]:$/i.test(out) ? (back ? "\\" : "/") : "");
    }
    return s;
  };
  const walk = (v) => {
    if (typeof v === "string") return text(v);
    if (Array.isArray(v)) return v.map(walk);
    if (!isObject(v)) return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [text(k), walk(x)]));
  };
  return walk;
}

let picked = null; // the file that was opened, until it is imported
function register(ipcMain, { during, getWindow, setEdge }) {
  const on = (name, fn) => ipcMain.handle(name, async (_e, ...a) => { try { return { ok: await fn(...a) }; } catch (e) { return { error: e.message }; } });
  on("backup-save", async (now) => {
    const r = await during(() => dialog.showSaveDialog(getWindow(), { title: "Export everything", defaultPath: path.join(app.getPath("documents"), `PowerBeat X ${day(new Date())}.json`), filters: [FILTERS[0]] }));
    if (r.canceled || !r.filePath) return null;
    try { await write(r.filePath, now); } catch (e) { console.warn(e); throw new Error("The file couldn't be saved there. Choose another folder"); }
    return path.basename(r.filePath);
  });
  // Opens a file and says what is in it. Nothing is changed yet.
  on("backup-open", async () => {
    picked = null;
    const r = await during(() => dialog.showOpenDialog(getWindow(), { title: "Import", defaultPath: app.getPath("documents"), properties: ["openFile"], filters: FILTERS }));
    if (r.canceled) return null;
    const file = r.filePaths[0];
    if ((await fs.stat(file)).size > 400 * 1024 * 1024) throw new Error("This file isn't a PowerBeat X export");
    const d = read(await fs.readFile(file, "utf8")), folders = Array.isArray(d.store.folders) ? d.store.folders.filter((f) => typeof f === "string" && f) : [], lost = [];
    for (const f of folders) try { await fs.access(f); } catch { lost.push(f); }
    picked = { file, d };
    return { name: path.basename(file), made: d.made || null, songs: Array.isArray(d.library) ? d.library.length : null, playlists: Array.isArray(d.store.playlists) ? d.store.playlists.length : 0, folders, lost };
  });
  // Keeps a copy of what is there now and returns the part the page stores itself.
  on("backup-prepare", async (moves, now) => {
    if (!picked) throw new Error("Choose the file again");
    const t = new Date(), name = `PowerBeat X before import ${day(t)} ${two(t.getHours())}${two(t.getMinutes())}${two(t.getSeconds())}.json`;
    try { await write(path.join(path.dirname(picked.file), name), now); } catch { await write(path.join(app.getPath("userData"), name), now); } // the file may be on a disc that can't be written to
    const { covers, ...rest } = picked.d, d = moves.length ? mover(moves)(rest) : rest;
    if (moves.length && Array.isArray(d.library)) for (const x of d.library) if (x && typeof x.path === "string") x.dir = x.path.split("/").slice(0, -1).join("/").replace(/^\/+/, "") || "Added files";
    picked.ready = { ...d, covers };
    return d.store;
  });
  on("backup-apply", async () => {
    const d = picked?.ready;
    if (!d) throw new Error("Choose the file again");
    try { await library.restore(d); } catch (e) { console.warn(e); throw new Error("The import couldn't be saved. Is the disk full?"); }
    if (isObject(d.edge)) setEdge({ side: d.edge.side, delay: d.edge.delay, pinned: false });
    picked = null;
    setTimeout(() => getWindow()?.webContents.reload(), 50); // start again with what was imported
    return true;
  });
}
module.exports = { register, mover };
