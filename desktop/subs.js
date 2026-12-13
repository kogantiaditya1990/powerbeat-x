// Subtitles from OpenSubtitles.com, with the user's own free key. The key is kept encrypted on this PC
// (Windows' own protection) and never leaves the main process except to OpenSubtitles itself.
const { app, net, safeStorage } = require("electron");
const fs = require("fs");
const fsp = fs.promises;
const path = require("path");

const BASE = process.env.POWERBEAT_OS_URL || "https://api.opensubtitles.com/api/v1"; // the tests point this at a stand-in
const KEY_PAGE = "https://www.opensubtitles.com/en/consumers";

const seal = (s) => safeStorage.encryptString(s).toString("base64");
const unseal = (s) => { try { return s ? safeStorage.decryptString(Buffer.from(s, "base64")) : ""; } catch { return ""; } };

// OpenSubtitles' file hash: the size plus the sum of the first and last 64 KB, read as 64-bit numbers.
async function hash(file) {
  const fh = await fsp.open(file, "r");
  try {
    const size = (await fh.stat()).size, K = 65536;
    if (size < K * 2) return null;
    let sum = BigInt(size);
    for (const at of [0, size - K]) {
      const b = Buffer.alloc(K);
      await fh.read(b, 0, K, at);
      for (let i = 0; i < K; i += 8) sum = (sum + b.readBigUInt64LE(i)) & 0xffffffffffffffffn;
    }
    return sum.toString(16).padStart(16, "0");
  } finally { await fh.close(); }
}

// "The.Big.Film.2019.1080p.x264-GRP" → "The Big Film 2019": what a person would type.
function cleanQuery(name) {
  let s = name.replace(/\.[^.]+$/, "").replace(/[._]+/g, " ").replace(/\[[^\]]*\]|\([^)]*\)/g, " ");
  s = s.replace(/\b(480p|576p|720p|1080p|2160p|4k|uhd|hdr\d*|x26[45]|h ?26[45]|hevc|av1|bluray|blu ray|brrip|bdrip|web ?dl|web ?rip|webrip|hdtv|dvdrip|aac|ac3|dts|ddp?5 1|10bit|remux)\b.*$/i, "");
  return s.replace(/\s+/g, " ").trim() || name;
}

class OsError extends Error {}
async function call(key, url, opts = {}) {
  let r;
  try {
    r = await net.fetch(BASE + url, {
      ...opts,
      headers: { "Api-Key": key, "User-Agent": `PowerBeat X v${app.getVersion()}`, Accept: "application/json", ...(opts.body ? { "Content-Type": "application/json" } : {}) }
    });
  } catch { throw new OsError("OpenSubtitles can't be reached. Check the internet connection."); }
  let body = null;
  try { body = await r.json(); } catch {}
  if (r.status === 401 || r.status === 403) throw new OsError("OpenSubtitles didn't accept the key. Check it in Settings → Videos.");
  if (r.status === 406 || r.status === 429) throw new OsError((body && body.message) || "OpenSubtitles' limit for today is reached. Try again later.");
  if (!r.ok) throw new OsError((body && (body.message || body.errors?.[0])) || `OpenSubtitles answered with an error (${r.status}).`);
  return body || {};
}

// Finds subtitles by the file's hash (an exact match for this copy) and by its name, hash matches first.
async function search(key, { file, query, lang }) {
  if (!key) throw new OsError("Add your OpenSubtitles key in Settings → Videos first.");
  const langs = String(lang || "en").toLowerCase().split(/[\s,]+/).filter(Boolean).sort().join(",");
  const asks = [];
  const h = file ? await hash(file).catch(() => null) : null;
  if (h) asks.push(`/subtitles?languages=${encodeURIComponent(langs)}&moviehash=${h}`);
  const q = (query || "").trim() || (file ? cleanQuery(path.basename(file)) : "");
  if (q) asks.push(`/subtitles?languages=${encodeURIComponent(langs)}&query=${encodeURIComponent(q.toLowerCase())}`);
  if (!asks.length) return [];
  const seen = new Set(), out = [];
  for (const res of await Promise.all(asks.map((u) => call(key, u)))) {
    for (const d of res.data || []) {
      const a = d.attributes || {}, f = (a.files || [])[0];
      if (!f || seen.has(f.file_id)) continue;
      seen.add(f.file_id);
      out.push({
        fileId: f.file_id, name: a.release || f.file_name || "Subtitle", lang: a.language || "", downloads: a.download_count || 0,
        match: !!a.moviehash_match, hi: !!a.hearing_impaired, title: a.feature_details ? [a.feature_details.title, a.feature_details.year].filter(Boolean).join(" ") : ""
      });
    }
  }
  return out.sort((x, y) => (y.match - x.match) || (y.downloads - x.downloads)).slice(0, 60);
}

// Downloads one subtitle and keeps it next to the video, named so it loads by itself next time.
// If the folder can't be written to, it goes into the app's own folder instead.
async function download(key, { fileId, file, lang }) {
  if (!key) throw new OsError("Add your OpenSubtitles key in Settings → Videos first.");
  const d = await call(key, "/download", { method: "POST", body: JSON.stringify({ file_id: fileId }) });
  if (!d.link) throw new OsError(d.message || "OpenSubtitles didn't give a download.");
  let r;
  try { r = await net.fetch(d.link); } catch { throw new OsError("The subtitle couldn't be downloaded."); }
  if (!r.ok) throw new OsError("The subtitle couldn't be downloaded.");
  const text = Buffer.from(await r.arrayBuffer());
  const ext = (path.extname(d.file_name || "") || ".srt").toLowerCase().replace(/[^.a-z0-9]/g, "") || ".srt";
  const stem = path.basename(file, path.extname(file)), tag = String(lang || "").toLowerCase().replace(/[^a-z-]/g, "") || "sub";
  const pick = async (dir) => {
    for (let n = 0; n < 50; n++) {
      const p = path.join(dir, `${stem}.${tag}${n ? "-" + (n + 1) : ""}${ext}`);
      try { await fsp.writeFile(p, text, { flag: "wx" }); return p; } catch (e) { if (e.code !== "EEXIST") throw e; }
    }
    throw new Error("too many");
  };
  let saved;
  try { saved = await pick(path.dirname(file)); }
  catch {
    const dir = path.join(app.getPath("userData"), "subtitles");
    await fsp.mkdir(dir, { recursive: true });
    saved = await pick(dir);
  }
  return { path: saved, remaining: d.remaining ?? null };
}

module.exports = { seal, unseal, search, download, hash, cleanQuery, KEY_PAGE, OsError };
