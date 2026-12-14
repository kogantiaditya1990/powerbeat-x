// Everything that goes online. Nothing here runs by itself: covers and headphone corrections are fetched when asked for,
// and Last.fm only gets plays after the user connected an account.
const { app, net, safeStorage, shell } = require("electron");
const path = require("path");
const crypto = require("crypto");
const fs = require("fs/promises");

const file = (name) => path.join(app.getPath("userData"), name);
const api = { http: (url, opt) => net.fetch(url, opt) }; // one place for all requests
async function get(url, opt = {}) {
  let r;
  try { r = await api.http(url, { ...opt, signal: AbortSignal.timeout(20000) }); } catch { throw new Error("No connection"); }
  return r;
}

/* Covers: Apple's iTunes Search. Only the search words are sent. */
async function findCovers(words) {
  const r = await get("https://itunes.apple.com/search?media=music&entity=album&limit=24&country=IN&term=" + encodeURIComponent(String(words).slice(0, 200)));
  if (r.status === 403 || r.status === 429) throw new Error("Too many searches");
  if (!r.ok) throw new Error("The cover search answered " + r.status);
  const d = await r.json();
  return (Array.isArray(d.results) ? d.results : []).filter((a) => cover(a.artworkUrl100)).map((a) => ({
    title: String(a.collectionName || ""), artist: String(a.artistName || ""), year: String(a.releaseDate || "").slice(0, 4),
    thumb: a.artworkUrl100.replace("100x100bb", "200x200bb"), full: a.artworkUrl100.replace("100x100bb", "800x800bb"),
  }));
}
function cover(url) { try { const u = new URL(url); return u.protocol === "https:" && u.hostname.endsWith(".mzstatic.com"); } catch { return false; } }
async function getCover(url) {
  if (!cover(url)) throw new Error("Not a cover");
  const r = await get(url), type = r.headers.get("content-type") || "";
  if (!r.ok || !type.startsWith("image/")) throw new Error("The cover could not be downloaded");
  const b = Buffer.from(await r.arrayBuffer());
  if (b.length > 12 * 1024 * 1024) throw new Error("The cover is too big");
  return { type, data: b };
}

/* Headphone corrections: the AutoEq project on GitHub. The list is kept for 30 days. */
const AUTOEQ = "https://raw.githubusercontent.com/jaakkopasanen/AutoEq/master/results/";
let phones = null;
async function headphones() {
  if (phones) return phones;
  let old = null;
  try { old = JSON.parse(await fs.readFile(file("autoeq.json"), "utf8")); if (!Array.isArray(old.list)) old = null; } catch {}
  if (old && Date.now() - old.at < 30 * 864e5) return (phones = old.list);
  try {
    const r = await get(AUTOEQ + "INDEX.md");
    if (!r.ok) throw new Error("The headphone list answered " + r.status);
    const list = [];
    for (const l of (await r.text()).split("\n")) {
      const m = /^- \[(.+)\]\(\.\/(.+)\) by (.+)$/.exec(l.trim());
      if (m) list.push({ name: m[1], path: m[2], by: m[3] });
    }
    if (!list.length) throw new Error("The headphone list could not be read");
    fs.writeFile(file("autoeq.json"), JSON.stringify({ at: Date.now(), list })).catch(() => {});
    return (phones = list);
  } catch (e) { if (old) return (phones = old.list); throw e; }
}
async function headphoneEq(p) {
  const h = (await headphones()).find((x) => x.path === p);
  if (!h) throw new Error("Unknown headphones");
  const r = await get(AUTOEQ + p + "/" + p.split("/").pop() + "%20ParametricEQ.txt");
  if (!r.ok) throw new Error("This correction is not available");
  return await r.text();
}

/* Last.fm. The user's own API key; the secret and the session are encrypted by Windows. */
let fm = null, token = "", sending = false, retry = null;
const seal = (s) => safeStorage.encryptString(s).toString("base64"), open = (s) => { try { return s ? safeStorage.decryptString(Buffer.from(s, "base64")) : ""; } catch { return ""; } };
async function fmLoad() {
  if (!fm) { try { fm = JSON.parse(await fs.readFile(file("lastfm.json"), "utf8")); } catch {} if (!fm || typeof fm !== "object") fm = {}; if (!Array.isArray(fm.queue)) fm.queue = []; }
  return fm;
}
let saving = Promise.resolve();
function fmSave() { const text = JSON.stringify(fm); return (saving = saving.then(async () => { await fs.writeFile(file("lastfm.json") + ".tmp", text); await fs.rename(file("lastfm.json") + ".tmp", file("lastfm.json")); }).catch(() => {})); }
async function call(method, params = {}, post = false) {
  const p = { method, api_key: fm.key, ...params };
  p.api_sig = crypto.createHash("md5").update(Object.keys(p).sort().map((k) => k + p[k]).join("") + open(fm.secret), "utf8").digest("hex");
  p.format = "json";
  const body = new URLSearchParams(p).toString(), url = "https://ws.audioscrobbler.com/2.0/";
  const r = post ? await get(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body }) : await get(url + "?" + body);
  let d; try { d = await r.json(); } catch { throw Object.assign(new Error("Last.fm answered " + r.status), { code: 16 }); }
  if (d.error) throw Object.assign(new Error(String(d.message || "Last.fm error " + d.error)), { code: d.error });
  return d;
}
async function fmState() { await fmLoad(); return { user: fm.session ? fm.user || "connected" : null, key: fm.key || "", waiting: fm.queue.length, ended: !!fm.ended }; }
// Step 1: opens Last.fm in the browser, where the user allows the app.
async function fmStart(key, secret) {
  await fmLoad();
  if (!/^[0-9a-f]{32}$/i.test(key) || !/^[0-9a-f]{32}$/i.test(secret)) throw new Error("The API key and the shared secret are 32 letters and digits each");
  if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows can't store the secret safely here");
  fm.key = key; fm.secret = seal(secret); token = (await call("auth.getToken")).token;
  await fmSave();
  await shell.openExternal("https://www.last.fm/api/auth/?api_key=" + encodeURIComponent(key) + "&token=" + encodeURIComponent(token));
}
// Step 2: after that, the app gets its own session.
async function fmFinish() {
  await fmLoad();
  if (!token) throw new Error("Start again with Connect");
  let d; try { d = await call("auth.getSession", { token }); } catch (e) { throw e.code === 14 ? new Error("Not allowed yet. Choose “Yes, allow access” in the browser first") : e; }
  fm.session = seal(d.session.key); fm.user = d.session.name; fm.ended = false; token = "";
  await fmSave(); flush();
  return fmState();
}
async function fmForget() { await fmLoad(); fm = { queue: [] }; token = ""; clearTimeout(retry); await fmSave(); return fmState(); }
const clean = (t) => { const o = { artist: String(t.artist).slice(0, 500), track: String(t.track).slice(0, 500) }; if (t.album) o.album = String(t.album).slice(0, 500); if (t.albumArtist && t.albumArtist !== t.artist) o.albumArtist = String(t.albumArtist).slice(0, 500); if (t.duration > 0) o.duration = String(Math.round(t.duration)); return o; };
async function fmNow(t) { await fmLoad(); if (fm.session) await call("track.updateNowPlaying", { ...clean(t), sk: open(fm.session) }, true).catch(() => {}); }
async function fmPlay(t, at) {
  await fmLoad(); if (!fm.session) return;
  fm.queue.push({ ...clean(t), timestamp: String(Math.floor(at / 1000)) });
  if (fm.queue.length > 3000) fm.queue.splice(0, fm.queue.length - 3000);
  await fmSave(); await flush();
}
// Sends waiting plays, oldest first. Without a connection they stay and go out later.
async function flush() {
  await fmLoad(); clearTimeout(retry);
  if (sending || !fm.session || !fm.queue.length) return;
  sending = true; const mine = fm; let again = 0;
  try {
    while (mine === fm && fm.queue.length) {
      const part = fm.queue.slice(0, 50), p = { sk: open(fm.session) };
      part.forEach((s, i) => { for (const k in s) p[`${k}[${i}]`] = s[k]; });
      try { await call("track.scrobble", p, true); } catch (e) {
        if (e.code === 9) { fm.session = null; fm.ended = true; await fmSave(); break; } // access was taken back on Last.fm
        if (!e.code || [8, 11, 16, 29].includes(e.code)) { again = 5 * 60000; break; }
        console.warn("Last.fm refused", part.length, "plays:", e.message);
      }
      if (mine === fm) { fm.queue.splice(0, part.length); await fmSave(); }
    }
  } finally { sending = false; if (again) { retry = setTimeout(flush, again); retry.unref?.(); } }
}

// Errors are sent as text, so the page can show them.
const answer = (fn) => async (_e, ...a) => { try { return { ok: await fn(...a) }; } catch (e) { return { error: e.message }; } };
// allowed(): false once the paid edition's trial is over without a licence (main.js): Last.fm stops then.
function register(ipcMain, { allowed = () => true } = {}) {
  const on = (name, fn) => ipcMain.handle(name, answer(fn));
  const pro = (fn) => (...a) => { if (!allowed()) throw new Error("Last.fm needs a licence. See Settings › Licence."); return fn(...a); };
  on("find-covers", findCovers); on("get-cover", getCover); on("headphones", headphones); on("headphone-eq", headphoneEq);
  on("fm-state", async () => { flush(); return fmState(); }); on("fm-start", pro((k, s) => fmStart(String(k), String(s)))); on("fm-finish", fmFinish); on("fm-forget", fmForget);
  on("fm-now", pro(fmNow)); on("fm-play", pro(fmPlay));
  on("fm-page", () => shell.openExternal("https://www.last.fm/api/account/create"));
}
module.exports = { register, api };
