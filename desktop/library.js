// The saved library: song details in library.json, cover pictures in covers/, the last queue in session.json and the place in the song in position.json.
// All of it can be rebuilt from the music files, so anything missing or damaged is simply ignored.
const { app } = require("electron");
const path = require("path");
const crypto = require("crypto");
const fs = require("fs/promises");
const { writeFileSync, renameSync } = require("fs");
const { pathToFileURL } = require("url");

const VERSION = 1; // raise it when songs have to be read again, for example after a change in how tags are read
const file = (name) => path.join(app.getPath("userData"), name);
const covers = () => file("covers");
const COVER = /^[0-9a-f]{40}\.(jpg|png|gif|webp)$/;
const EXT = { "image/png": "png", "image/gif": "gif", "image/webp": "webp" };
const coverUrl = (name) => pathToFileURL(path.join(covers(), name)).href;

// Written next to the old file first, so a crash or full disk never leaves half a file.
let writing = Promise.resolve(), locked = false; // locked: an import was written, the page must not save over it before it starts again
function write(name, text) {
  if (locked) return Promise.resolve();
  const job = writing.then(async () => { await fs.writeFile(file(name) + ".tmp", text); await fs.rename(file(name) + ".tmp", file(name)); });
  writing = job.catch(() => {});
  return job;
}
function writeNow(name, text) { if (locked) return; try { writeFileSync(file(name) + ".now", text); renameSync(file(name) + ".now", file(name)); } catch {} }
const library = (tracks) => `{"v":${VERSION},"tracks":${tracks}}`; // tracks: JSON text from the page

async function load() {
  locked = false;
  let tracks = [], have = [];
  try { const d = JSON.parse(await fs.readFile(file("library.json"), "utf8")); if (d.v === VERSION && Array.isArray(d.tracks)) tracks = d.tracks; } catch {}
  try { have = (await fs.readdir(covers())).filter((n) => COVER.test(n)); } catch {}
  const there = new Set(have), used = new Set();
  tracks = tracks.filter((t) => t && typeof t.path === "string" && typeof t.key === "string");
  for (const t of tracks) {
    t.url = pathToFileURL(t.path).href;
    if (!t.cover) continue;
    if (there.has(t.cover)) { used.add(t.cover); t.art = coverUrl(t.cover); } else { t.cover = null; t.mtime = 0; } // lost picture: read the song again
  }
  // Covers of songs that are gone. Finished before any song is read, which could save the same picture again.
  await Promise.all(have.filter((n) => !used.has(n)).map((n) => fs.unlink(path.join(covers(), n)).catch(() => {})));
  return tracks;
}
async function saveCover(bytes, type) {
  const b = Buffer.from(bytes), name = crypto.createHash("sha1").update(b).digest("hex") + "." + (EXT[type] || "jpg"), p = path.join(covers(), name);
  await fs.mkdir(covers(), { recursive: true });
  for (let i = 0; ; i++) {
    try { await fs.writeFile(p, b, { flag: "wx" }); break; } catch (e) {
      if (e.code === "EEXIST") break;
      if (i === 4) throw e;
      await new Promise((r) => setTimeout(r, 150)); // Windows can hold a file for a moment after it was deleted
    }
  }
  return { name, url: coverUrl(name) };
}
const readJson = async (name) => { try { return JSON.parse(await fs.readFile(file(name), "utf8")); } catch { return null; } };
const loadSession = async () => ({ queue: await readJson("session.json"), position: await readJson("position.json") });

// Which of these files were deleted. A file on a drive that is not connected does not count.
async function missing(paths) {
  const out = [];
  for (const p of paths) {
    try { await fs.access(p); } catch (e) {
      if (e.code === "ENOENT") try { await fs.access(path.parse(p).root); out.push(p); } catch {}
    }
  }
  return out;
}
// For export: the covers that were picked in the app, which are not in the music files. tracks: JSON text from the page
async function pickedCovers(tracks) {
  const out = {};
  for (const t of JSON.parse(tracks || "[]")) if (t.ownCover && COVER.test(t.cover) && !out[t.cover]) try { out[t.cover] = (await fs.readFile(path.join(covers(), t.cover))).toString("base64"); } catch {}
  return out;
}
// For import: replaces the saved files. Parts that are not in the backup stay as they are.
async function restore(d) {
  await writing;
  const parts = [];
  if (Array.isArray(d.library)) parts.push(["library.json", library(JSON.stringify(d.library.filter((t) => t && typeof t === "object").map(({ art, url, ...t }) => t)))]);
  if ("queue" in d) parts.push(["session.json", JSON.stringify(d.queue ?? null)]);
  if ("position" in d) parts.push(["position.json", JSON.stringify(d.position ?? null)]);
  locked = true;
  try {
    for (const [name, data] of Object.entries(d.covers && typeof d.covers === "object" ? d.covers : {})) {
      if (!COVER.test(name) || typeof data !== "string") continue;
      await fs.mkdir(covers(), { recursive: true });
      await fs.writeFile(path.join(covers(), name), Buffer.from(data, "base64"));
    }
    for (const [name, text] of parts) await fs.writeFile(file(name) + ".new", text); // all of them first, so a full disk changes nothing
    for (const [name] of parts) await fs.rename(file(name) + ".new", file(name));
  } catch (e) { locked = false; throw e; }
}
module.exports = {
  pickedCovers, restore, load, saveCover, loadSession, missing,
  save: (tracks) => write("library.json", library(tracks)),
  saveSession: (text) => write("session.json", text),
  savePosition: (text) => write("position.json", text),
  saveNow: (tracks, session, position) => { if (position) writeNow("position.json", position); if (tracks) writeNow("library.json", library(tracks)); if (session) writeNow("session.json", session); } // while the app closes
};
