// Looking through music folders, leaving out the subfolders that are unticked (exclude.js).
const path = require("path");
const fs = require("fs/promises");
const { excluded } = require("./exclude");

// rules: { paths, names }. from: the subfolder to look through, "" for the whole music folder.
// ok: the folder could be opened. complete: so could everything in it, so a song that is not listed was really deleted.
// Unticked folders are not opened at all, so one that can't be read doesn't count against "complete".
async function scan(dir, rules, from, { audio, item }) {
  const out = { ok: true, complete: true, items: [] };
  async function walk(at, rel, top) {
    let entries;
    try { entries = await fs.readdir(at, { withFileTypes: true }); } catch { out.complete = false; if (top) out.ok = false; return; }
    const files = entries.filter((e) => !e.isDirectory() && audio.test(e.name));
    for (let i = 0; i < files.length; i += 32) {
      const part = await Promise.all(files.slice(i, i + 32).map((e) => item(path.join(at, e.name)).catch(() => null)));
      for (const it of part) if (it) out.items.push(it); else out.complete = false;
    }
    for (const e of entries) {
      const inside = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory() && !excluded(inside, rules)) await walk(path.join(at, e.name), inside, false);
    }
  }
  if (!excluded(from, rules)) await walk(from ? path.join(dir, from) : dir, from || "", true);
  return out;
}

// The folders directly inside one folder, for the tree. One level at a time, so big folders open quickly.
async function subfolders(dir) {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return { ok: true, names: entries.filter((e) => e.isDirectory()).map((e) => e.name).sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" })) };
  } catch { return { ok: false, names: [] }; }
}

// how: { audio, item }: which files are wanted and what is noted about each.
function register(ipcMain, how) {
  ipcMain.handle("scan-folder", (_e, dir, rules, from) => scan(dir, rules, from, how));
  ipcMain.handle("list-subfolders", (_e, dir) => subfolders(dir));
}
module.exports = { register, scan, subfolders };
