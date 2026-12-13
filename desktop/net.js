"use strict";
// Network videos: links typed by the user (web, HLS, DASH, RTSP …) and media servers (DLNA / UPnP) on the home network.
const dgram = require("dgram"), os = require("os");

/* ---------- Links ---------- */
const SCHEMES = /^(https?|rtsps?|rtmps?|mms|mmsh|srt):$/i;
const isUrl = (p) => /^[a-z][a-z0-9+.-]+:\/\//i.test(String(p || ""));
// What the user typed or pasted, as a link mpv may open: web addresses and streaming addresses only, never files or mpv's own kinds.
function checkLink(s) {
  s = String(s || "").trim().replace(/^["'<]+|["'>]+$/g, "");
  if (!s) return { error: "Type or paste a link." };
  if (/^www\./i.test(s)) s = "https://" + s;
  let u;
  try { u = new URL(s); } catch { return { error: "That doesn't look like a link." }; }
  if (!SCHEMES.test(u.protocol)) return { error: "Only web and streaming links can be opened (http, https, rtsp, rtmp, mms, srt)." };
  if (!u.hostname) return { error: "That link has no address." };
  return { url: u.href, name: nameOf(u.href), secret: !!(u.username || u.password) };
}
// A name for a link: its file name without the ending, or the site's name.
function nameOf(url) {
  try {
    const u = new URL(url), parts = u.pathname.split("/").filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
    const plain = (p) => p && !/^(index|master|playlist|manifest|live|stream|chunklist|video|hls|dash)$/i.test(p);
    // The file's name; for a stream's "index.m3u8" and the like, the folder it is in; or else the site.
    for (const p of parts.reverse().map((x) => x.replace(/\.[a-z0-9]{2,5}$/i, ""))) if (plain(p)) return p.slice(0, 120);
    return u.hostname.replace(/^www\./, "");
  } catch { return String(url).slice(0, 80); }
}

// Whether a stream goes on: an HLS list without its end mark, or a DASH list of the "dynamic" kind.
async function isLive(url) {
  const follow = { redirect: "follow" }; // streaming sites often send the player on to another address
  let t = await get(url, follow, 6000);
  if (/#EXT-X-STREAM-INF/i.test(t)) { // a list of qualities: the first one tells
    const lines = t.split(/\r?\n/).map((l) => l.trim()), at = lines.findIndex((l) => /^#EXT-X-STREAM-INF/i.test(l));
    const first = lines.slice(at + 1).find((l) => l && !l.startsWith("#"));
    if (!first) return false;
    t = await get(new URL(first, url).href, follow, 6000);
  }
  if (/#EXTM3U/.test(t)) return /#EXTINF/i.test(t) && !/#EXT-X-ENDLIST/i.test(t) && !/#EXT-X-PLAYLIST-TYPE:\s*VOD/i.test(t);
  if (/<MPD\b/i.test(t)) return /<MPD\b[^>]*\btype\s*=\s*["']dynamic["']/i.test(t);
  return false;
}

/* ---------- Media servers ---------- */
const SSDP_ADDR = process.env.POWERBEAT_SSDP_ADDR || "239.255.255.250", SSDP_PORT = +process.env.POWERBEAT_SSDP_PORT || 1900;
const servers = new Map(); // id → { id, name, host, ctrl, stype }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const unxml = (s) => String(s || "").replace(/&(lt|gt|quot|apos|amp|#(\d+)|#x([0-9a-f]+));/gi, (m, n, d, h) =>
  d ? String.fromCodePoint(+d) : h ? String.fromCodePoint(parseInt(h, 16)) : { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" }[n.toLowerCase()]);
const enxml = (s) => String(s).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" }[c]));
const tag = (xml, name) => { const m = new RegExp(`<(?:[\\w-]+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, "i").exec(xml); return m ? unxml(m[1].trim()) : ""; };
const attrs = (s) => { const a = {}; for (const m of String(s).matchAll(/([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) a[m[1].toLowerCase()] = unxml(m[3] ?? m[4]); return a; };

// Media servers answer at their own address only; the reply is read up to 2 MB.
async function get(url, opts = {}, ms = 5000) {
  const r = await fetch(url, { redirect: "error", ...opts, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error("HTTP " + r.status);
  if (+r.headers.get("content-length") > 2e6) throw new Error("too big");
  const t = await r.text();
  if (t.length > 2e6) throw new Error("too big");
  return t;
}
const lanAddrs = () => Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === "IPv4" && !i.internal).map((i) => i.address);

// Asks the network who serves media (SSDP), for about 2.5 seconds, from every network the PC is on.
async function discover(ms = 2500) {
  const replies = new Map(); // description address → the address that answered
  const local = process.env.POWERBEAT_SSDP_ADDR ? ["127.0.0.1"] : lanAddrs();
  const msg = Buffer.from(["M-SEARCH * HTTP/1.1", `HOST: ${SSDP_ADDR}:${SSDP_PORT}`, 'MAN: "ssdp:discover"', "MX: 2", "ST: urn:schemas-upnp-org:device:MediaServer:1", "", ""].join("\r\n"));
  const socks = [];
  for (const addr of local.length ? local : ["0.0.0.0"]) {
    const s = dgram.createSocket({ type: "udp4", reuseAddr: true });
    try {
      await new Promise((res, rej) => { s.once("error", rej); s.bind(0, addr, res); });
      s.on("error", () => {});
      if (addr !== "0.0.0.0" && addr !== "127.0.0.1") try { s.setMulticastInterface(addr); } catch {}
      s.on("message", (b, r) => {
        const t = b.toString("latin1"), loc = /^location:\s*(\S+)/im.exec(t);
        if (/^HTTP\/1\.[01] 200/i.test(t) && loc && replies.size < 64) replies.set(loc[1], r.address);
      });
      socks.push(s);
    } catch { try { s.close(); } catch {} }
  }
  for (let i = 0; i < 3; i++) setTimeout(() => { for (const s of socks) s.send(msg, SSDP_PORT, SSDP_ADDR, () => {}); }, i * 400);
  await wait(ms);
  for (const s of socks) try { s.close(); } catch {}
  const found = await Promise.all([...replies].map(([loc, from]) => describe(loc, from).catch(() => null)));
  const seen = new Set(), list = [];
  for (const s of found) if (s && !seen.has(s.id)) { seen.add(s.id); servers.set(s.id, s); list.push({ id: s.id, name: s.name, host: s.host }); }
  return list.sort((a, b) => a.name.localeCompare(b.name));
}
// A server's description: its name and the address of its "content directory".
async function describe(loc, from) {
  const u = new URL(loc);
  if (!/^https?:$/.test(u.protocol) || u.hostname !== from) return null; // the description must come from the device that answered
  const xml = await get(loc, {}, 4000);
  let cd = null;
  for (const m of xml.matchAll(/<service>([\s\S]*?)<\/service>/gi)) { const st = tag(m[1], "serviceType"); if (/ContentDirectory/i.test(st)) { cd = { stype: st, ctrl: tag(m[1], "controlURL") }; break; } }
  if (!cd || !cd.ctrl) return null;
  const base = tag(xml, "URLBase") || loc, ctrl = new URL(cd.ctrl, base);
  if (ctrl.hostname !== from || !/^https?:$/.test(ctrl.protocol)) return null;
  const name = tag(xml, "friendlyName") || u.hostname;
  return { id: tag(xml, "UDN") || loc, name: name.slice(0, 120), host: from, ctrl: ctrl.href, stype: cd.stype };
}
// One folder of a server: its folders and its videos (up to 2000).
async function browse(id, objectId = "0") {
  const s = servers.get(id);
  if (!s) throw new Error("That media server isn't known any more. Look for servers again.");
  const folders = [], videos = [];
  let start = 0, total = Infinity;
  while (start < total && start < 2000) {
    const body = `<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:Browse xmlns:u="${enxml(s.stype)}"><ObjectID>${enxml(objectId)}</ObjectID><BrowseFlag>BrowseDirectChildren</BrowseFlag><Filter>*</Filter><StartingIndex>${start}</StartingIndex><RequestedCount>200</RequestedCount><SortCriteria></SortCriteria></u:Browse></s:Body></s:Envelope>`;
    const xml = await get(s.ctrl, { method: "POST", body, headers: { "Content-Type": 'text/xml; charset="utf-8"', SOAPACTION: `"${s.stype}#Browse"` } }, 8000);
    const didl = tag(xml, "Result"), got = +tag(xml, "NumberReturned") || 0;
    total = +tag(xml, "TotalMatches") || 0;
    for (const m of didl.matchAll(/<container\b([^>]*)>([\s\S]*?)<\/container>/gi)) {
      const a = attrs(m[1]);
      folders.push({ id: a.id, name: tag(m[2], "title") || "Folder", count: a.childcount != null ? +a.childcount : null });
    }
    for (const m of didl.matchAll(/<item\b([^>]*)>([\s\S]*?)<\/item>/gi)) {
      const cls = tag(m[2], "class"), res = [...m[2].matchAll(/<res\b([^>]*)>([\s\S]*?)<\/res>/gi)].map((r) => ({ ...attrs(r[1]), url: unxml(r[2].trim()) }));
      const r = res.find((x) => /:video\//i.test(x.protocolinfo || "") && /^https?:\/\//i.test(x.url)) || (/videoItem/i.test(cls) && res.find((x) => /^https?:\/\//i.test(x.url)));
      if (!r) continue;
      const d = /^(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(r.duration || "");
      const title = tag(m[2], "title") || nameOf(r.url);
      videos.push({ path: r.url, name: title, dur: d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : 0, size: +r.size || 0, w: +(r.resolution || "").split("x")[0] || 0, h: +(r.resolution || "").split("x")[1] || 0 });
    }
    if (!got) break;
    start += got;
  }
  return { folders, videos, server: s.name };
}

module.exports = { checkLink, nameOf, isUrl, isLive, discover, browse, servers };
