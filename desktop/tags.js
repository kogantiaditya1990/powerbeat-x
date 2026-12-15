// The tag editor's main-process side: reads and writes song tags with node-taglib-sharp (MP3 ID3, FLAC and Ogg
// Vorbis comments, M4A, WMA, WAV and more). A song is changed as a copy next to it, which then replaces it, so a
// failure half-way never leaves a broken file.
const path = require("path");
const fs = require("fs/promises");
const { File, Picture, PictureType, Id3v2Settings } = require("node-taglib-sharp");

// Genres as words ("Jazz"), not ID3's old numbers ("(8)"), which many players, this one included, don't turn back.
Id3v2Settings.useNumericGenres = false;

const AUDIO = /\.(mp3|flac|m4a|m4b|aac|ogg|oga|opus|wav|wma|aiff?|ape|wv|mpc|dsf)$/i;
const FIELDS = ["title", "artist", "albumArtist", "album", "genre", "composer", "year", "track", "disc"];
const join = (a) => (a || []).filter(Boolean).join("; ");
const split = (s) => String(s).split(/\s*;\s*/).filter(Boolean);
const num = (v) => Math.max(0, Math.min(9999, parseInt(v, 10) || 0));

function check(p) {
  if (typeof p !== "string" || !path.isAbsolute(p) || !AUDIO.test(p)) throw new Error("Not a song file.");
}

// What the tags say, for the editor's fields.
async function read(p) {
  check(p);
  let f;
  try {
    f = File.createFromPath(p);
    const t = f.tag;
    return { path: p, ok: true, title: t.title || "", artist: join(t.performers), albumArtist: join(t.albumArtists), album: t.album || "",
      genre: join(t.genres), composer: join(t.composers), year: t.year || "", track: t.track || "", disc: t.disc || "", covers: (t.pictures || []).length };
  } catch (e) {
    return { path: p, ok: false, error: why(e) };
  } finally { try { f && f.dispose(); } catch {} }
}

// changes: only the fields to change, as text ("" empties one). cover: {set: image path} or {remove: true}.
function apply(t, changes, cover) {
  for (const [k, v] of Object.entries(changes || {})) {
    if (!FIELDS.includes(k)) continue;
    const s = String(v ?? "").trim();
    if (k === "title") t.title = s || undefined;
    else if (k === "album") t.album = s || undefined;
    else if (k === "artist") t.performers = split(s);
    else if (k === "albumArtist") t.albumArtists = split(s);
    else if (k === "genre") t.genres = split(s);
    else if (k === "composer") t.composers = split(s);
    else if (k === "year") t.year = num(s);
    else if (k === "track") t.track = num(s);
    else if (k === "disc") t.disc = num(s);
  }
  if (cover && cover.remove) t.pictures = [];
  else if (cover && cover.set) { const pic = Picture.fromPath(cover.set); pic.type = PictureType.FrontCover; t.pictures = [pic]; }
}

async function write(p, changes, cover) {
  check(p);
  if (cover && cover.set && !/\.(jpe?g|png|webp|gif|bmp)$/i.test(cover.set)) return { path: p, ok: false, error: "The cover must be a picture file." };
  const tmp = path.join(path.dirname(p), `.${path.basename(p, path.extname(p))}.pbx-tags${path.extname(p)}`); // same extension: the type is read from it
  let f;
  try {
    await fs.copyFile(p, tmp);
    f = File.createFromPath(tmp);
    apply(f.tag, changes, cover);
    f.save();
    f.dispose(); f = null;
    await fs.rename(tmp, p);
    const st = await fs.stat(p);
    return { path: p, ok: true, size: st.size, mtime: Math.floor(st.mtimeMs) };
  } catch (e) {
    try { f && f.dispose(); } catch {}
    await fs.rm(tmp, { force: true }).catch(() => {});
    return { path: p, ok: false, error: why(e) };
  }
}

function why(e) {
  if (e && (e.code === "EBUSY" || e.code === "EPERM" || e.code === "EACCES")) return "The file is in use or can't be changed.";
  if (e && e.code === "ENOENT") return "The file isn't there any more.";
  if (e && e.code === "ENOSPC") return "The disk is full.";
  return "This file's tags can't be changed.";
}

// One file after another: a big album shouldn't open hundreds of files at once.
async function each(list, fn) { const out = []; for (const p of list || []) out.push(await fn(p)); return out; }

function register(ipcMain, { dialog, getWindow, during = (fn) => fn() }) {
  ipcMain.handle("tags-read", (_e, paths) => each(paths, read));
  ipcMain.handle("tags-write", (_e, paths, changes, cover) => each(paths, (p) => write(p, changes, cover)));
  // A picture for the cover: its path, and a small preview for the dialog.
  ipcMain.handle("tags-pick-cover", async () => {
    const r = await during(() => dialog.showOpenDialog(getWindow(), { title: "Choose a cover picture", properties: ["openFile"], filters: [{ name: "Pictures", extensions: ["jpg", "jpeg", "png", "webp", "gif", "bmp"] }] }));
    if (r.canceled || !r.filePaths[0]) return null;
    const p = r.filePaths[0], st = await fs.stat(p);
    if (st.size > 20e6) return { error: "That picture is too big (over 20 MB)." };
    const ext = path.extname(p).slice(1).toLowerCase().replace("jpg", "jpeg");
    return { path: p, preview: `data:image/${ext};base64,${(await fs.readFile(p)).toString("base64")}` };
  });
}

module.exports = { register, read, write };
