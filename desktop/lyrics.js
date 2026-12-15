// Lyrics found online, from LRCLIB (lrclib.net: free, no key; time-synced lyrics where it has them).
// Only the song's title, artist, album and length are sent. Each answer, lyrics or "none", is kept in the app's
// lyrics folder, so a song is asked about once; "none" is asked again after two weeks, "not right" never.
const path = require("path");
const fs = require("fs/promises");
const crypto = require("crypto");
const { app, net } = require("electron");

const API = "https://lrclib.net/api";
const RETRY_NONE = 14 * 864e5;
const AUDIO = /\.(mp3|flac|m4a|aac|ogg|oga|opus|wav|wma|alac|aiff?|ape|wv|mka)$/i;
const api = { http: (url, opt) => net.fetch(url, opt) }; // tests swap this

const dir = () => path.join(app.getPath("userData"), "lyrics");
const known = (s) => s && !/^unknown (artist|album)$/i.test(s.trim());
const norm = (s) => String(s || "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
// "Song (Official Video) [Remastered 2011] - Live" → "Song": a second try when the full title finds nothing.
const cleanTitle = (t) => String(t || "").replace(/\s*[([][^)\]]*(official|video|audio|lyrics?|remaster|live|version|edit|feat\.?|ft\.?|explicit|hd|hq)[^)\]]*[)\]]/gi, "").replace(/\s+-\s+.*(remaster|live|version|edit|mix).*$/i, "").replace(/\s+(feat\.?|ft\.?)\s.*$/i, "").trim();
const keyOf = (s) => crypto.createHash("sha1").update([norm(s.artist), norm(s.title), norm(s.album), Math.round(s.duration || 0)].join("|")).digest("hex");

async function readCache(k) {
  try { return JSON.parse(await fs.readFile(path.join(dir(), k + ".json"), "utf8")); } catch { return null; }
}
async function writeCache(k, v) {
  try { await fs.mkdir(dir(), { recursive: true }); await fs.writeFile(path.join(dir(), k + ".json"), JSON.stringify({ ...v, at: Date.now() })); } catch {}
}

async function ask(route, params) {
  const url = `${API}/${route}?` + new URLSearchParams(params);
  let r;
  try { r = await api.http(url, { headers: { "User-Agent": `PowerBeat X/${app.getVersion()}` }, signal: AbortSignal.timeout(12000) }); } catch { throw new Error("offline"); }
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.json();
}

// The best of LRCLIB's search results: its length close to the song's (synced lyrics may be 5 s off, plain 15 s),
// the artist matching when the song has one, and synced lyrics before plain ones.
function best(list, s) {
  const want = norm(s.artist), d = s.duration || 0;
  const scored = (list || []).filter((x) => x && (x.syncedLyrics || x.plainLyrics || x.instrumental)).map((x) => {
    const off = d ? Math.abs((x.duration || 0) - d) : 0;
    const artistOk = !known(s.artist) || norm(x.artistName).includes(want) || want.includes(norm(x.artistName));
    return { x, off, artistOk, synced: !!x.syncedLyrics };
  }).filter((c) => c.artistOk && (!d || c.off <= (c.synced ? 5 : 15) && (known(s.artist) || c.off <= 3)));
  scored.sort((a, b) => (b.synced - a.synced) || (a.off - b.off));
  return scored[0] ? scored[0].x : null;
}

const answer = (x) => x.instrumental && !x.syncedLyrics && !x.plainLyrics ? { found: true, instrumental: true } : { found: true, synced: x.syncedLyrics || null, plain: x.plainLyrics || null };

async function lookup(s) {
  if (known(s.artist) && known(s.album) && s.duration > 0) {
    const x = await ask("get", { track_name: s.title, artist_name: s.artist, album_name: s.album, duration: Math.round(s.duration) });
    if (x && (x.syncedLyrics || x.plainLyrics || x.instrumental)) return answer(x);
  }
  for (const title of [...new Set([s.title, cleanTitle(s.title)])].filter(Boolean)) {
    const q = known(s.artist) ? { track_name: title, artist_name: s.artist } : { track_name: title };
    const x = best(await ask("search", q), s);
    if (x) return answer(x);
  }
  return { found: false };
}

// s: { title, artist, album, duration, path }. opt.save: also write <song>.lrc next to the song, if there is none.
async function find(s, opt = {}) {
  if (!s || !String(s.title || "").trim()) return { found: false };
  const k = keyOf(s), c = await readCache(k);
  if (c && (c.found || c.wrong || Date.now() - c.at < RETRY_NONE)) {
    if (c.wrong) return { found: false, wrong: true };
    if (c.found && opt.save) await saveNext(s.path, c.synced || c.plain); // found before "save" was turned on
    return { ...c, cached: true };
  }
  let res;
  try { res = await lookup(s); } catch (e) { return { found: false, error: e.message === "offline" ? "offline" : "failed" }; }
  await writeCache(k, res);
  if (res.found && opt.save) await saveNext(s.path, res.synced || res.plain);
  return res;
}

async function saveNext(song, text) {
  if (!text || !song || !AUDIO.test(song)) return;
  const lrc = song.replace(/\.[^./\\]+$/, ".lrc");
  try { await fs.access(song); await fs.writeFile(lrc, text, { flag: "wx" }); } catch {} // never over an existing file
}

// "Not right": forget the lyrics for this song and don't ask again.
const wrong = (s) => writeCache(keyOf(s), { found: false, wrong: true });

function register(ipcMain) {
  ipcMain.handle("lyrics-find", (_e, s, opt) => find(s, opt));
  ipcMain.handle("lyrics-wrong", (_e, s) => wrong(s));
}

module.exports = { register, find, wrong, best, cleanTitle, api };
