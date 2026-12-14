// Playlist files: reading and writing the formats other players use. No Electron here, so the tests can run it.
const path = require("path");
const win = path.win32;

// What can be written. ASX also covers .wax and .wvx when reading.
const FORMATS = { m3u8: "M3U8 playlist", m3u: "M3U playlist", pls: "PLS playlist", xspf: "XSPF playlist", wpl: "Windows Media playlist", zpl: "Zune playlist", asx: "ASX playlist", json: "PowerBeat X playlist" };
const READABLE = ["m3u8", "m3u", "pls", "xspf", "wpl", "zpl", "asx", "wax", "wvx", "cue", "json"];

/* ---------- Text ---------- */
// UTF-8 with or without a mark, UTF-16 with or without one, and the old Windows code page.
function decodeText(buf) {
  const dec = (enc, b, fatal) => new TextDecoder(enc, { fatal }).decode(b);
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return dec("utf-8", buf.subarray(3));
  if (buf[0] === 0xff && buf[1] === 0xfe) return dec("utf-16le", buf.subarray(2));
  if (buf[0] === 0xfe && buf[1] === 0xff) return dec("utf-16be", buf.subarray(2));
  const n = Math.min(buf.length, 400) & ~1;
  let even = 0, odd = 0;
  for (let i = 0; i < n; i += 2) { if (!buf[i]) even++; if (!buf[i + 1]) odd++; }
  if (n && odd > n / 6 && !even) return dec("utf-16le", buf);
  if (n && even > n / 6 && !odd) return dec("utf-16be", buf);
  try { return dec("utf-8", buf, true); } catch {}
  // An XML file may name its code page.
  const named = /^\s*<\?(?:xml|zpl|wpl)[^>]*encoding=["']([\w-]+)["']/i.exec(buf.subarray(0, 200).toString("latin1"));
  if (named && !/^utf/i.test(named[1])) try { return dec(named[1], buf); } catch {}
  return dec("windows-1252", buf);
}

/* ---------- Locations ---------- */
const safeDecode = (s) => s.replace(/(%[0-9a-f]{2})+/gi, (m) => { try { return decodeURIComponent(m); } catch { return m; } });
const slashes = (s) => s.replace(/\\/g, "/");
const isWindowsPath = (p) => /^[a-z]:\//i.test(p) || p.startsWith("//");
// What an entry points at: a stream, a path (with / as separator), or something this app can't open.
function toLocation(loc) {
  const s = String(loc || "").trim().replace(/^"(.*)"$/, "$1");
  if (/^https?:\/\//i.test(s)) return { kind: "url", url: s };
  if (/^file:/i.test(s)) {
    let rest = slashes(s.slice(5)), host = "";
    const m = /^\/\/([^/]*)(\/.*)?$/.exec(rest);
    if (m) { host = m[1]; rest = m[2] || ""; }
    rest = safeDecode(rest);
    if (/^[a-z]:$/i.test(host)) { rest = "/" + host + rest; host = ""; } // file://C:/Music
    if (host && host.toLowerCase() !== "localhost") return { kind: "path", path: "//" + safeDecode(host) + rest };
    return { kind: "path", path: rest.replace(/^\/+(?=[a-z]:\/)/i, "").replace(/^\/{3,}/, "//") };
  }
  if (/^[a-z][a-z0-9+.-]+:\/\//i.test(s)) return { kind: "other", url: s };
  const p = slashes(s), out = { kind: "path", path: p };
  if (/%[0-9a-f]{2}/i.test(p)) { const d = safeDecode(p); if (d !== p) out.alt = d; } // some apps encode plain paths too
  return out;
}

/* ---------- Small XML reader ---------- */
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescapeXml = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
  if (e[0] !== "#") return ENTITIES[e.toLowerCase()];
  const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return n <= 0x10ffff ? String.fromCodePoint(n) : m;
});
// Forgiving: ASX files are often not proper XML. Tag and attribute names come out in small letters.
function readXml(text) {
  const root = { tag: "", attrs: {}, kids: [], text: "" }, open = [root];
  const token = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\/([\w:.-]+)\s*>|<([\w:.-]+)((?:\s+[\w:.-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>|<[?!][^>]*>|([^<]+|<)/g;
  for (let m; (m = token.exec(text));) {
    const top = open[open.length - 1];
    if (m[1] !== undefined) top.text += m[1];
    else if (m[2]) {
      const t = m[2].toLowerCase();
      for (let i = open.length - 1; i > 0; i--) if (open[i].tag === t) { open.length = i; break; }
    } else if (m[3]) {
      const node = { tag: m[3].toLowerCase(), attrs: {}, kids: [], text: "" };
      for (const a of m[4].matchAll(/([\w:.-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) node.attrs[a[1].toLowerCase()] = unescapeXml(a[2] ?? a[3] ?? a[4] ?? "");
      top.kids.push(node);
      if (!m[5]) open.push(node);
    } else if (m[6] !== undefined) top.text += unescapeXml(m[6]);
  }
  return root;
}
const all = (node, tag, out = []) => { for (const k of node.kids) { if (k.tag === tag) out.push(k); all(k, tag, out); } return out; };
const first = (node, tag) => all(node, tag)[0];
const child = (node, tag) => node.kids.find((k) => k.tag === tag);
const textOf = (node, tag) => (child(node, tag)?.text || "").trim();

/* ---------- Reading ---------- */
const seconds = (v) => (Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
const entry = (loc, more = {}) => ({ loc: String(loc).trim(), title: "", artist: "", album: "", duration: 0, ...more });

function readM3u(text) {
  if (/^#EXT-X-(STREAM-INF|TARGETDURATION|MEDIA-SEQUENCE)/m.test(text)) throw new Error("This is a live stream file, not a playlist. Open it as a link on the video side");
  let name = "", next = {};
  const entries = [];
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line[0] !== "#") { entries.push(entry(line, next)); next = {}; continue; }
    const m = /^#(EXTINF|EXTART|EXTALB|PLAYLIST):(.*)$/i.exec(line);
    if (!m) continue;
    const kind = m[1].toUpperCase(), value = m[2].trim();
    if (kind === "PLAYLIST") name = value;
    else if (kind === "EXTART") next.artist = value;
    else if (kind === "EXTALB") next.album = value;
    else {
      // "123 key="a, b",Artist - Title": the title starts at the first comma outside quotes.
      const i = /^(?:"[^"]*"|[^,"])*,/.exec(value);
      next.duration = seconds(parseFloat(value));
      const label = i ? value.slice(i[0].length).trim() : "", dash = label.indexOf(" - ");
      if (dash > 0) { next.artist = label.slice(0, dash).trim(); next.title = label.slice(dash + 3).trim(); } else next.title = label;
    }
  }
  return [{ name, entries }];
}
function readPls(text) {
  const rows = new Map();
  let name = "";
  for (const line of text.split(/\r\n|\r|\n/)) {
    const m = /^\s*(File|Title|Length)(\d+)\s*=(.*)$/i.exec(line);
    if (!m) { const t = /^\s*(?:X-GNOME-Title|PlaylistName)\s*=(.*)$/i.exec(line); if (t) name = t[1].trim(); continue; }
    const n = +m[2];
    if (!rows.has(n)) rows.set(n, {});
    rows.get(n)[m[1].toLowerCase()] = m[3].trim();
  }
  if (!rows.size && !/^\s*\[playlist\]/im.test(text)) throw new Error("This isn't a PLS playlist");
  const entries = [...rows].sort((a, b) => a[0] - b[0]).filter(([, r]) => r.file).map(([, r]) => entry(r.file, { title: r.title || "", duration: seconds(+r.length) }));
  return [{ name, entries }];
}
function readXspf(text) {
  const list = first(readXml(text), "playlist");
  if (!list) throw new Error("This isn't an XSPF playlist");
  const entries = [];
  for (const t of all(list, "track")) {
    let loc = textOf(t, "location");
    if (!loc) continue;
    if (!/^[a-z][a-z0-9+.-]+:/i.test(loc)) loc = safeDecode(loc); // locations are addresses, so encoded
    entries.push(entry(loc, { title: textOf(t, "title"), artist: textOf(t, "creator"), album: textOf(t, "album"), duration: seconds(+textOf(t, "duration") / 1000) }));
  }
  return [{ name: textOf(list, "title"), entries }];
}
// WPL and ZPL are the same shape; ZPL also carries the song details.
function readSmil(text) {
  const smil = first(readXml(text), "smil");
  if (!smil) throw new Error("This isn't a Windows Media or Zune playlist");
  const head = child(smil, "head");
  const entries = all(child(smil, "body") || smil, "media").filter((m) => m.attrs.src).map((m) => entry(m.attrs.src, { title: m.attrs.tracktitle || "", artist: m.attrs.trackartist || "", album: m.attrs.albumtitle || "", duration: seconds(+m.attrs.duration / 1000) }));
  return [{ name: head ? textOf(head, "title") : "", entries }];
}
function readAsx(text) {
  if (/^\s*\[Reference\]/i.test(text)) return [{ name: "", entries: [...text.matchAll(/^\s*Ref\d+\s*=(.*)$/gim)].map((m) => entry(m[1])) }];
  const asx = first(readXml(text), "asx");
  if (!asx) throw new Error("This isn't an ASX playlist");
  const time = (s) => String(s || "").split(":").reduce((n, x) => n * 60 + (+x || 0), 0);
  const entries = [];
  for (const e of all(asx, "entry")) {
    const ref = child(e, "ref"); // further refs are other addresses of the same song
    if (ref?.attrs.href) entries.push(entry(ref.attrs.href, { title: textOf(e, "title"), artist: textOf(e, "author"), duration: seconds(time(child(e, "duration")?.attrs.value)) }));
  }
  return [{ name: textOf(asx, "title"), entries }];
}
// A CUE sheet describes tracks inside audio files. The player has no start times, so each file is listed once.
function readCue(text) {
  let name = "", performer = "", file = null;
  const files = [];
  const value = (s) => { const m = /^"(.*)"/.exec(s.trim()); return m ? m[1] : s.trim(); };
  for (const line of text.split(/\r\n|\r|\n/)) {
    const m = /^\s*(FILE|TRACK|TITLE|PERFORMER)\s+(.*)$/i.exec(line);
    if (!m) continue;
    const kind = m[1].toUpperCase();
    if (kind === "FILE") { const f = /^"(.*)"/.exec(m[2].trim()) || /^(.*?)\s+\w+$/.exec(m[2].trim()); if (f) files.push((file = { loc: f[1], tracks: [] })); }
    else if (kind === "TRACK") file?.tracks.push({ title: "", artist: "" });
    else {
      const t = file?.tracks[file.tracks.length - 1];
      if (t) t[kind === "TITLE" ? "title" : "artist"] = value(m[2]);
      else if (!file) { if (kind === "TITLE") name = value(m[2]); else performer = value(m[2]); }
    }
  }
  if (!files.length) throw new Error("This CUE sheet names no audio files");
  const entries = files.map((f) => {
    const one = f.tracks.length === 1 ? f.tracks[0] : null;
    return entry(f.loc, { title: one ? one.title : "", artist: one?.artist || performer, album: name });
  });
  return [{ name, entries }];
}
function readJson(text) {
  let d;
  try { d = JSON.parse(text); } catch { throw new Error("This isn't a playlist file"); }
  if (d?.app === "powerbeat-x" && d.kind === "backup") throw new Error("This is a full export. Use Import in Settings for it");
  if (d?.app !== "powerbeat-x" || d.kind !== "playlist" || !Array.isArray(d.playlists)) throw new Error("This isn't a PowerBeat X playlist");
  if (d.v > 1) throw new Error("This playlist was made with a newer PowerBeat X. Update the app first");
  const str = (v) => (typeof v === "string" ? v : "");
  return d.playlists.filter((p) => p && Array.isArray(p.tracks)).map((p) => ({
    name: str(p.name),
    entries: p.tracks.filter((t) => t && str(t.path)).map((t) => entry(t.path, { title: str(t.title), artist: str(t.artist), album: str(t.album), duration: seconds(t.duration) }))
  }));
}

const READERS = { m3u: readM3u, m3u8: readM3u, pls: readPls, xspf: readXspf, wpl: readSmil, zpl: readSmil, asx: readAsx, wax: readAsx, wvx: readAsx, cue: readCue, json: readJson };
// The playlists in a file, each { name, entries }. A file without a title takes the file's name.
function readPlaylist(buf, file) {
  const ext = path.extname(file).slice(1).toLowerCase(), read = READERS[ext];
  if (!read) throw new Error("This kind of playlist isn't supported");
  const base = path.basename(file, path.extname(file));
  return read(decodeText(buf).replace(/^\ufeff/, "")).map((l) => ({ name: l.name.replace(/\s+/g, " ").trim() || base.replace(/\s+/g, " ").trim(), entries: l.entries.filter((e) => e.loc) }));
}

/* ---------- Writing ---------- */
const xml = (s) => String(s ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const oneLine = (s) => String(s ?? "").replace(/[\r\n]+/g, " ").trim();
const known = (v) => (v && !/^Unknown /.test(v) ? v : "");
const label = (t) => oneLine(known(t.artist) && t.artist !== "Stream" ? `${t.artist} - ${t.title}` : t.title);
const encodeSegments = (p) => p.split("/").map((s, i) => (i === 0 && /^[a-z]:$/i.test(s) ? s : encodeURIComponent(s))).join("/");
const fileUri = (p) => (p.startsWith("//") ? "file://" + encodeSegments(p.slice(2)) : p.startsWith("/") ? "file://" + encodeSegments(p) : "file:///" + encodeSegments(p));

// Where an entry is, as it goes into the file: { text, relative, full }. full: it could not be made relative.
function place(t, dir, relative) {
  const p = t.path;
  if (/^[a-z][a-z0-9+.-]+:\/\//i.test(p)) return { text: p, url: true };
  const s = slashes(p);
  if (!isWindowsPath(s)) return { text: s, relative: !s.startsWith("/") }; // a place on another device is kept as it is
  if (relative) {
    const r = win.relative(dir, s);
    if (r && !win.isAbsolute(r)) return { text: slashes(r), relative: true };
    return { text: s, full: true };
  }
  return { text: s };
}
const native = (at) => (at.url || (at.relative && !at.full) || !isWindowsPath(at.text) ? at.text : at.text.replace(/\//g, "\\"));
const back = (at) => (at.url ? at.text : at.text.startsWith("/") && !at.text.startsWith("//") ? at.text : at.text.replace(/\//g, "\\"));

function writeM3u(lists, at) {
  const out = ["#EXTM3U", `#PLAYLIST:${oneLine(lists[0].name)}`];
  for (const t of lists[0].tracks) {
    let p = native(at(t));
    if (p[0] === "#") p = "./" + p; // or it would be read as a comment
    out.push(`#EXTINF:${Math.round(t.duration) || -1},${label(t)}`, p);
  }
  return out.join("\r\n") + "\r\n";
}
function writePls(lists, at) {
  const out = ["[playlist]"];
  lists[0].tracks.forEach((t, i) => out.push(`File${i + 1}=${native(at(t))}`, `Title${i + 1}=${label(t)}`, `Length${i + 1}=${Math.round(t.duration) || -1}`));
  out.push(`NumberOfEntries=${lists[0].tracks.length}`, "Version=2");
  return out.join("\r\n") + "\r\n";
}
function writeXspf(lists, at) {
  const tag = (n, v) => (v ? `      <${n}>${xml(v)}</${n}>\n` : "");
  const tracks = lists[0].tracks.map((t) => {
    const a = at(t), loc = a.url ? a.text : a.relative ? encodeSegments(a.text) : fileUri(a.text);
    return "    <track>\n" + tag("location", loc) + tag("title", t.title) + tag("creator", known(t.artist)) + tag("album", known(t.album)) + tag("duration", t.duration ? Math.round(t.duration * 1000) : "") + "    </track>\n";
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<playlist version="1" xmlns="http://xspf.org/ns/0/">\n  <title>${xml(lists[0].name)}</title>\n  <trackList>\n${tracks.join("")}  </trackList>\n</playlist>\n`;
}
function writeSmil(kind, lists, at) {
  const { name, tracks } = lists[0];
  const attr = (n, v) => (v ? ` ${n}="${xml(v)}"` : "");
  const media = tracks.map((t) => `      <media src="${xml(back(at(t)))}"` + (kind === "zpl" ? attr("trackTitle", t.title) + attr("trackArtist", known(t.artist)) + attr("albumTitle", known(t.album)) + attr("albumArtist", known(t.albumArtist)) + attr("duration", t.duration ? Math.round(t.duration * 1000) : "") : "") + "/>\r\n");
  return `<?${kind} version="${kind === "zpl" ? "2.0" : "1.0"}"?>\r\n<smil>\r\n  <head>\r\n    <meta name="Generator" content="PowerBeat X"/>\r\n    <meta name="ItemCount" content="${tracks.length}"/>\r\n    <title>${xml(name)}</title>\r\n  </head>\r\n  <body>\r\n    <seq>\r\n${media.join("")}    </seq>\r\n  </body>\r\n</smil>\r\n`;
}
function writeAsx(lists, at) {
  const two = (n) => String(n).padStart(2, "0");
  const time = (s) => `${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
  const entries = lists[0].tracks.map((t) => "  <entry>\r\n" + `    <title>${xml(t.title)}</title>\r\n` + (known(t.artist) ? `    <author>${xml(t.artist)}</author>\r\n` : "") + (t.duration ? `    <duration value="${time(Math.round(t.duration))}"/>\r\n` : "") + `    <ref href="${xml(back(at(t)))}"/>\r\n  </entry>\r\n`);
  return `<asx version="3.0">\r\n  <title>${xml(lists[0].name)}</title>\r\n${entries.join("")}</asx>\r\n`;
}
const FIELDS = ["title", "artist", "albumArtist", "album", "genre", "composer", "year", "track", "duration"];
function writeJson(lists, at) {
  const playlists = lists.map((l) => ({
    name: l.name,
    tracks: l.tracks.map((t) => ({ path: native(at(t)), ...Object.fromEntries(FIELDS.filter((k) => t[k] && !/^Unknown /.test(t[k])).map((k) => [k, t[k]])) }))
  }));
  return JSON.stringify({ app: "powerbeat-x", kind: "playlist", v: 1, made: new Date().toISOString(), playlists }, null, 2) + "\n";
}
const WRITERS = { m3u: writeM3u, m3u8: writeM3u, pls: writePls, xspf: writeXspf, wpl: (l, a) => writeSmil("wpl", l, a), zpl: (l, a) => writeSmil("zpl", l, a), asx: writeAsx, json: writeJson };

// lists: [{ name, tracks: [{ path, title, artist, ..., duration }] }]. Only the JSON format holds more than one.
// Returns the file's text and how many songs are on another drive, so their paths stayed full.
function writePlaylist(format, lists, { file, relative }) {
  if (!WRITERS[format]) throw new Error("This kind of playlist can't be written");
  const dir = win.dirname(file);
  let full = 0;
  const at = (t) => { const a = place(t, dir, relative); if (a.full) full++; return a; };
  let text = WRITERS[format](lists, at);
  // .m3u is read as the old Windows code page by some players, so say it is UTF-8 when that matters.
  if (format === "m3u" && /[^\x00-\x7f]/.test(text)) text = "\ufeff" + text;
  return { text, full };
}

module.exports = { FORMATS, READABLE, decodeText, toLocation, readPlaylist, writePlaylist, slashes, isWindowsPath };
