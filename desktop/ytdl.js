"use strict";
// yt-dlp: the free tool that finds the video behind a page on YouTube and other sites. mpv runs it for site links.
// It isn't in the installer: it is downloaded when the user asks for it, from yt-dlp's own GitHub releases, and is
// only kept if it matches the checksum list published with that release. It is checked for a newer one once a week.
const { app } = require("electron");
const path = require("path");
const fs = require("fs");
const fsp = require("fs/promises");
const crypto = require("crypto");
const { execFile } = require("child_process");

const REPO = process.env.POWERBEAT_YTDL_REPO || "https://github.com/yt-dlp/yt-dlp/releases"; // the app's tests use a local copy
const WEEK = 7 * 864e5;
const dir = () => path.join(app.getPath("userData"), "tools");
// Each version gets its own file name: an old one that is still open (yt-dlp has only just run, or the virus scan is
// reading it) can't be replaced on Windows, but the app can simply switch to the new name and clear the old one later.
const infoFile = () => path.join(dir(), "yt-dlp.json");
function info() { try { return JSON.parse(fs.readFileSync(infoFile(), "utf8")); } catch { return {}; } }
const exe = () => path.join(dir(), path.basename(info().file || "yt-dlp.exe"));
const have = () => fs.existsSync(exe());
// Old versions and half-written downloads; whatever is still open is tried again next time.
function tidy() {
  const keep = path.basename(exe()).toLowerCase();
  let names = []; try { names = fs.readdirSync(dir()); } catch { return; }
  for (const n of names) if (/^yt-dlp.*\.(exe|tmp)$/i.test(n) && n.toLowerCase() !== keep) fsp.rm(path.join(dir(), n), { force: true }).catch(() => {});
}
const saveInfo = (i) => { try { fs.writeFileSync(infoFile(), JSON.stringify(i)); } catch {} };
const state = () => ({ have: have(), version: have() ? info().tag || "" : "", checked: info().checked || 0, busy: !!busy });

// The newest release's name, from where GitHub's "latest" address leads.
async function latest() {
  const r = await fetch(REPO + "/latest", { redirect: "manual", signal: AbortSignal.timeout(15000) });
  const to = r.headers.get("location") || "";
  const m = /\/tag\/([\w.-]+)$/.exec(to);
  if (!m) throw new Error("GitHub didn't say which version is the newest.");
  return m[1];
}
// Reads an answer, at most `max` bytes, telling how far it got.
async function download(url, max, onBytes) {
  const r = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(180000) });
  if (!r.ok) throw new Error("The download failed (HTTP " + r.status + ").");
  const total = +r.headers.get("content-length") || 0;
  if (total > max) throw new Error("The download is bigger than expected.");
  const parts = []; let got = 0;
  for await (const c of r.body) { got += c.length; if (got > max) throw new Error("The download is bigger than expected."); parts.push(c); if (onBytes) onBytes(got, total); }
  return Buffer.concat(parts);
}
let busy = null;
// Gets the newest yt-dlp. onProgress(0…1). Resolves to state().
function install(onProgress) {
  if (busy) return busy;
  busy = (async () => {
    const tag = await latest();
    const sums = (await download(`${REPO}/download/${tag}/SHA2-256SUMS`, 1e6)).toString("utf8");
    const want = (/^([0-9a-f]{64})\s+\*?yt-dlp\.exe$/im.exec(sums) || [])[1];
    if (!want) throw new Error("The checksum list has no yt-dlp.exe in it.");
    const data = await download(`${REPO}/download/${tag}/yt-dlp.exe`, 200e6, (g, t) => onProgress && t && onProgress(g / t));
    if (crypto.createHash("sha256").update(data).digest("hex") !== want) throw new Error("The download didn't match its checksum, so it wasn't kept.");
    await fsp.mkdir(dir(), { recursive: true });
    // A new name each time: a deleted copy that is still open keeps its name taken until it is closed.
    const file = `yt-dlp-${tag.replace(/[^\w.-]/g, "")}-${Date.now().toString(36)}.exe`, to = path.join(dir(), file), tmp = to + ".tmp";
    await fsp.writeFile(tmp, data);
    await fsp.rename(tmp, to);
    // Run once now: the virus scan checks a new program on its first start, which can take a while, so better here
    // than when a video is waiting; and a copy the antivirus blocks is caught here.
    if (onProgress) onProgress(-1);
    const out = await new Promise((res) => execFile(to, ["--version"], { windowsHide: true, timeout: 120000 }, (e, so) => res(e ? null : String(so).trim())));
    if (!out || !/^\d{4}\.\d{2}\.\d{2}/.test(out)) {
      fsp.rm(to, { force: true }).catch(() => {});
      throw new Error("yt-dlp didn't start. Your antivirus may have stopped it.");
    }
    saveInfo({ tag, file, checked: Date.now() });
    tidy();
    return { ...state(), busy: false }; // done, though the busy mark is only cleared just after
  })().finally(() => { busy = null; });
  return busy;
}
setTimeout(() => { try { if (fs.existsSync(dir())) tidy(); } catch {} }, 20000); // after start-up, quietly
// Once a week, after a site video played: a newer yt-dlp is fetched, as sites change often.
async function updateIfDue() {
  if (!have() || busy) return false;
  const i = info();
  if (Date.now() - (i.checked || 0) < WEEK) return false;
  try {
    const tag = await latest();
    if (tag === i.tag) { saveInfo({ ...i, checked: Date.now() }); return false; }
    await install();
    return true;
  } catch (e) { console.warn("yt-dlp update:", e.message); saveInfo({ ...i, checked: Date.now() - WEEK + 864e5 }); return false; } // try again tomorrow
}
// Checks now, whatever the date.
async function update(onProgress) {
  const i = info();
  const tag = await latest();
  if (have() && tag === i.tag) { saveInfo({ ...i, checked: Date.now() }); return { ...state(), same: true }; }
  return install(onProgress);
}
async function remove() {
  const was = exe();
  await fsp.rm(infoFile(), { force: true });
  await fsp.rm(was, { force: true }).catch(() => {}); // if it is still open, tidy() clears it next time
  tidy();
  return { ...state(), have: false, version: "" };
}

// Links that are files or streams play without yt-dlp; others are pages, which need it.
const MEDIA = /\.(mp4|m4v|mkv|webm|mov|avi|wmv|flv|ts|m2ts|mpg|mpeg|ogv|3gp|mp3|m4a|aac|ogg|opus|flac|wav|m3u8|m3u|mpd|ism|isml)(\?|#|$)/i;
const isPage = (url) => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) && !MEDIA.test(u.pathname); } catch { return false; } };

module.exports = { exe, have, state, install, update, updateIfDue, remove, isPage };
