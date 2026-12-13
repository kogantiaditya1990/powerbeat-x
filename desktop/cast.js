"use strict";
// Chromecast: finds Cast devices on the home network (mDNS), talks to them over the Cast protocol (TLS on port 8009),
// and serves the video to the TV from a small web server that only the chosen TV may use.
const dgram = require("dgram");
const os = require("os");
const tls = require("tls");
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { EventEmitter } = require("events");

/* ---------- Finding devices: mDNS ---------- */
const SERVICE = "_googlecast._tcp.local";
// The app's tests answer from a stand-in on this PC.
const MDNS_ADDR = process.env.POWERBEAT_MDNS_ADDR || "224.0.0.251";
const MDNS_PORT = +process.env.POWERBEAT_MDNS_PORT || 5353;

function encName(name) {
  const parts = name.split(".").filter(Boolean).map((p) => { const b = Buffer.from(p, "utf8"); return Buffer.concat([Buffer.from([b.length]), b]); });
  return Buffer.concat([...parts, Buffer.from([0])]);
}
// A question for the Cast service, sent from an ordinary port: devices answer straight back to it.
function query() {
  const head = Buffer.alloc(12); head.writeUInt16BE(1, 4); // one question
  const tail = Buffer.alloc(4); tail.writeUInt16BE(12, 0); tail.writeUInt16BE(0x8001, 2); // PTR, IN, answer by unicast
  return Buffer.concat([head, encName(SERVICE), tail]);
}
function readName(buf, off, depth = 0) {
  const labels = []; let jumped = false, end = off;
  for (let guard = 0; guard < 128; guard++) {
    if (off >= buf.length) throw new Error("short");
    const len = buf[off];
    if (len === 0) { if (!jumped) end = off + 1; break; }
    if ((len & 0xc0) === 0xc0) {
      if (depth > 8 || off + 1 >= buf.length) throw new Error("loop");
      if (!jumped) end = off + 2;
      off = ((len & 0x3f) << 8) | buf[off + 1]; jumped = true; depth++;
      continue;
    }
    labels.push(buf.toString("utf8", off + 1, off + 1 + len)); off += 1 + len;
  }
  return { name: labels.join("."), end };
}
// Every record in an answer: { name, type, data }.
function parse(buf) {
  const qd = buf.readUInt16BE(4), n = buf.readUInt16BE(6) + buf.readUInt16BE(8) + buf.readUInt16BE(10);
  let off = 12; const out = [];
  for (let i = 0; i < qd; i++) off = readName(buf, off).end + 4;
  for (let i = 0; i < n && off < buf.length; i++) {
    const nm = readName(buf, off); off = nm.end;
    const type = buf.readUInt16BE(off), len = buf.readUInt16BE(off + 8); off += 10;
    const at = off, r = { name: nm.name.toLowerCase(), type };
    if (type === 12) r.data = readName(buf, at).name;                                       // PTR
    else if (type === 33) r.data = { port: buf.readUInt16BE(at + 4), target: readName(buf, at + 6).name.toLowerCase() }; // SRV
    else if (type === 16) { const t = {}; for (let p = at; p < at + len;) { const l = buf[p]; const s = buf.toString("utf8", p + 1, p + 1 + l); const eq = s.indexOf("="); if (eq > 0) t[s.slice(0, eq).toLowerCase()] = s.slice(eq + 1); p += 1 + l; } r.data = t; } // TXT
    else if (type === 1 && len === 4) r.data = [...buf.subarray(at, at + 4)].join(".");     // A
    off = at + len; out.push(r);
  }
  return out;
}
const lanAddrs = () => Object.values(os.networkInterfaces()).flat().filter((a) => a && a.family === "IPv4" && !a.internal).map((a) => a.address);
// Asks for a few seconds. Resolves to [{ id, name, model, host, port }].
function discover(ms = 3000) {
  return new Promise((resolve) => {
    const recs = [], socks = [], q = query(), from = {};
    const addrs = process.env.POWERBEAT_MDNS_ADDR ? ["127.0.0.1"] : lanAddrs();
    for (const a of addrs.length ? addrs : ["0.0.0.0"]) {
      const s = dgram.createSocket({ type: "udp4", reuseAddr: true });
      s.on("error", () => {});
      s.on("message", (m, rinfo) => { try { for (const r of parse(m)) { recs.push(r); if (r.type === 33) from[r.name] = rinfo.address; } } catch {} });
      s.bind(0, a, () => {
        try { s.setMulticastInterface(a); } catch {}
        const send = () => s.send(q, MDNS_PORT, MDNS_ADDR, () => {});
        send(); setTimeout(send, 700); // once more, in case the first was lost
      });
      socks.push(s);
    }
    setTimeout(() => {
      for (const s of socks) try { s.close(); } catch {}
      const find = (name, type) => recs.find((r) => r.name === name && r.type === type);
      const seen = new Map();
      for (const p of recs.filter((r) => r.type === 12 && r.name === SERVICE)) {
        const inst = p.data.toLowerCase(), srv = find(inst, 33), txt = (find(inst, 16) || {}).data || {};
        if (!srv) continue;
        const a = find(srv.data.target, 1), host = a ? a.data : from[inst];
        if (!host || seen.has(txt.id || inst)) continue;
        seen.set(txt.id || inst, { id: txt.id || inst, name: txt.fn || p.data.split(".")[0], model: txt.md || "", host, port: srv.data.port });
      }
      resolve([...seen.values()].sort((x, y) => x.name.localeCompare(y.name)));
    }, ms);
  });
}

/* ---------- The Cast protocol ---------- */
// Messages are protobuf CastMessage: 1 version, 2 source, 3 destination, 4 namespace, 5 payload type, 6 text.
function varint(n) { const b = []; while (n > 127) { b.push((n & 127) | 128); n >>>= 7; } b.push(n); return Buffer.from(b); }
const field = (no, wire) => varint((no << 3) | wire);
const str = (no, s) => { const b = Buffer.from(s, "utf8"); return Buffer.concat([field(no, 2), varint(b.length), b]); };
function encode(src, dst, ns, data) {
  const body = Buffer.concat([field(1, 0), varint(0), str(2, src), str(3, dst), str(4, ns), field(5, 0), varint(0), str(6, JSON.stringify(data))]);
  const len = Buffer.alloc(4); len.writeUInt32BE(body.length);
  return Buffer.concat([len, body]);
}
function decode(b) {
  const m = {}; let o = 0;
  const rv = () => { let n = 0, s = 0, c; do { c = b[o++]; n += (c & 127) * 2 ** s; s += 7; } while (c & 128 && o < b.length); return n; };
  while (o < b.length) {
    const key = rv(), no = key >>> 3, wire = key & 7;
    if (wire === 0) { m[no] = rv(); continue; }
    if (wire !== 2) throw new Error("bad wire type");
    const l = rv(); m[no] = b.subarray(o, o + l); o += l;
  }
  return { src: String(m[2] || ""), dst: String(m[3] || ""), ns: String(m[4] || ""), data: m[6] ? JSON.parse(String(m[6])) : null };
}
const NS = {
  conn: "urn:x-cast:com.google.cast.tp.connection",
  beat: "urn:x-cast:com.google.cast.tp.heartbeat",
  recv: "urn:x-cast:com.google.cast.receiver",
  media: "urn:x-cast:com.google.cast.media",
};
const MEDIA_APP = "CC1AD845"; // Google's Default Media Receiver

// One TV. Emits "status" ({ state, time, dur, volume, muted, idle }) and "close" (reason).
class Device extends EventEmitter {
  constructor(dev) { super(); this.dev = dev; this.src = "sender-" + crypto.randomBytes(4).toString("hex"); this.req = 1; this.wait = new Map(); this.buf = Buffer.alloc(0); }
  connect() {
    return new Promise((resolve, reject) => {
      // Cast devices use their own certificates, which no public authority signs.
      const s = tls.connect({ host: this.dev.host, port: this.dev.port, rejectUnauthorized: false, timeout: 8000 });
      this.sock = s;
      const fail = (e) => { reject(e); this.end(e.message); };
      s.once("secureConnect", () => {
        s.setTimeout(0); s.off("error", fail);
        s.on("error", (e) => this.end(e.message));
        this.send("receiver-0", NS.conn, { type: "CONNECT" });
        this.beat = setInterval(() => { this.send("receiver-0", NS.beat, { type: "PING" }); if (Date.now() - this.heard > 20000) this.end("The TV stopped answering."); }, 5000);
        this.heard = Date.now();
        resolve(this);
      });
      s.once("timeout", () => fail(new Error("The TV didn't answer.")));
      s.once("error", fail);
      s.on("data", (d) => this.data(d));
      s.on("close", () => this.end("closed"));
    });
  }
  data(d) {
    this.buf = Buffer.concat([this.buf, d]); this.heard = Date.now();
    while (this.buf.length >= 4) {
      const l = this.buf.readUInt32BE(0);
      if (l > 1e6) return this.end("bad message");
      if (this.buf.length < 4 + l) break;
      let m; try { m = decode(this.buf.subarray(4, 4 + l)); } catch { m = null; }
      this.buf = this.buf.subarray(4 + l);
      if (m && m.data) this.got(m);
    }
  }
  got({ src, ns, data }) {
    if (ns === NS.beat && data.type === "PING") return this.send(src, NS.beat, { type: "PONG" });
    if (ns === NS.conn && data.type === "CLOSE" && src === this.transport) { this.transport = null; return this.status({ idle: true }); }
    const w = data.requestId && this.wait.get(data.requestId);
    if (w) { this.wait.delete(data.requestId); clearTimeout(w.t); w.res(data); }
    if (ns === NS.recv && data.type === "RECEIVER_STATUS") {
      const st = data.status || {}, app = (st.applications || []).find((a) => a.appId === MEDIA_APP);
      if (st.volume) this.vol = st.volume;
      if (this.session && !app) { this.session = null; this.transport = null; this.status({ idle: true, reason: "stopped" }); }
      else this.status({});
    }
    if (ns === NS.media && data.type === "MEDIA_STATUS") {
      const m = (data.status || [])[0];
      if (!m) return;
      this.media = m.mediaSessionId;
      this.status({ state: m.playerState, time: m.currentTime, dur: m.media && m.media.duration, idleReason: m.idleReason });
    }
    if (ns === NS.media && (data.type === "LOAD_FAILED" || data.type === "LOAD_CANCELLED" || data.type === "INVALID_REQUEST")) this.status({ error: data.type });
  }
  status(s) { this.emit("status", { ...s, volume: this.vol ? this.vol.level : null, muted: this.vol ? !!this.vol.muted : null }); }
  send(dst, ns, data) { if (this.sock && !this.sock.destroyed) this.sock.write(encode(this.src, dst, ns, data)); }
  ask(dst, ns, data, ms = 15000) {
    const requestId = this.req++;
    return new Promise((res, rej) => {
      const t = setTimeout(() => { this.wait.delete(requestId); rej(new Error("The TV didn't answer.")); }, ms);
      this.wait.set(requestId, { res, t });
      this.send(dst, ns, { ...data, requestId });
    });
  }
  // Starts Google's media player on the TV and plays a link there.
  async load({ url, type, title, start = 0, live = false, subs = null }) {
    const r = await this.ask("receiver-0", NS.recv, { type: "LAUNCH", appId: MEDIA_APP }, 25000);
    const app = ((r.status || {}).applications || []).find((a) => a.appId === MEDIA_APP);
    if (!app) throw new Error(r.reason ? "The TV refused: " + r.reason : "The TV didn't start its player.");
    this.session = app.sessionId; this.transport = app.transportId;
    this.send(this.transport, NS.conn, { type: "CONNECT" });
    const media = { contentId: url, contentType: type, streamType: live ? "LIVE" : "BUFFERED", metadata: { metadataType: 0, title } };
    if (subs) media.tracks = [{ trackId: 1, type: "TEXT", subtype: "SUBTITLES", trackContentId: subs, trackContentType: "text/vtt", name: "Subtitles" }];
    const m = await this.ask(this.transport, NS.media, { type: "LOAD", media, autoplay: true, currentTime: start, activeTrackIds: subs ? [1] : [] }, 40000);
    if (m.type !== "MEDIA_STATUS") throw new Error(m.type === "LOAD_FAILED" ? "The TV couldn't play this video." : "The TV said: " + m.type);
    return m;
  }
  media_(type, extra = {}) { if (this.transport && this.media != null) this.send(this.transport, NS.media, { type, mediaSessionId: this.media, requestId: this.req++, ...extra }); }
  play() { this.media_("PLAY"); }
  pause() { this.media_("PAUSE"); }
  seek(t) { this.media_("SEEK", { currentTime: Math.max(0, t) }); }
  subs(on) { this.media_("EDIT_TRACKS_INFO", { activeTrackIds: on ? [1] : [] }); }
  volume(level) { this.send("receiver-0", NS.recv, { type: "SET_VOLUME", volume: { level: Math.max(0, Math.min(1, level)) }, requestId: this.req++ }); }
  mute(m) { this.send("receiver-0", NS.recv, { type: "SET_VOLUME", volume: { muted: !!m }, requestId: this.req++ }); }
  // Ends the player on the TV, and the connection.
  stop() {
    if (this.session) this.send("receiver-0", NS.recv, { type: "STOP", sessionId: this.session, requestId: this.req++ });
    this.session = null;
    setTimeout(() => this.end("stopped"), 300);
  }
  end(why) {
    if (this.ended) return; this.ended = true;
    clearInterval(this.beat);
    for (const w of this.wait.values()) clearTimeout(w.t);
    this.wait.clear();
    try { this.sock.destroy(); } catch {}
    this.emit("close", why);
  }
}

/* ---------- The web server the TV reads from ---------- */
// One file (or folder of HLS pieces) at a time, at an address with a random part, for the TV's address only.
const TYPES = { ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/mp4", ".webm": "video/webm", ".mkv": "video/x-matroska", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".ogg": "audio/ogg", ".opus": "audio/ogg", ".flac": "audio/flac", ".wav": "audio/wav",
  ".m3u8": "application/x-mpegURL", ".ts": "video/mp2t", ".vtt": "text/vtt", ".jpg": "image/jpeg", ".png": "image/png" };
let server = null, port = 0, shared = null; // { token, allow, file? | conv?, vtt? }
const active = new Set(); // answers still being sent: ended when the sharing ends, so no file stays open
function serve(req, res) {
  active.add(res); res.on("close", () => active.delete(res));
  const who = (req.socket.remoteAddress || "").replace(/^::ffff:/, "");
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Range", "Access-Control-Expose-Headers": "Content-Length, Content-Range" };
  if (!shared || (shared.allow && who !== shared.allow)) { res.writeHead(403); return res.end(); }
  if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
  let u; try { u = decodeURIComponent(new URL(req.url, "http://x").pathname); } catch { res.writeHead(400); return res.end(); }
  const pre = `/${shared.token}/`;
  if (!u.startsWith(pre)) { res.writeHead(404); return res.end(); }
  const rest = u.slice(pre.length);
  if (rest === "subs.vtt" && shared.vtt != null) { res.writeHead(200, { ...cors, "Content-Type": "text/vtt; charset=utf-8" }); return res.end(shared.vtt); }
  const conv = shared.conv;
  if (conv && rest === "index.m3u8") { res.writeHead(200, { ...cors, "Content-Type": "application/x-mpegURL", "Cache-Control": "no-cache" }); return res.end(req.method === "HEAD" ? undefined : conv.playlist()); }
  const seg = conv && /^seg(\d{1,6})\.ts$/.exec(rest);
  if (seg) { conv.segment(+seg[1]).then((f) => { if (!f) { res.writeHead(404); return res.end(); } send(f); }, () => { res.writeHead(500); res.end(); }); return; }
  if (shared.file && rest === "media" + path.extname(shared.file).toLowerCase()) return send(shared.file);
  res.writeHead(404); res.end();
  // The TV may have given up on this while it was being converted: then the file isn't opened at all.
  function send(file) { if (res.destroyed) return; fs.stat(file, (e, st) => {
    if (res.destroyed) return;
    if (e || !st.isFile()) { res.writeHead(404); return res.end(); }
    const type = TYPES[path.extname(file).toLowerCase()] || "application/octet-stream", size = st.size;
    const head = { ...cors, "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "no-cache" };
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
    let a = 0, b = size - 1, code = 200;
    if (m) {
      a = m[1] === "" ? Math.max(0, size - +m[2]) : +m[1];
      b = m[1] !== "" && m[2] !== "" ? Math.min(+m[2], size - 1) : size - 1;
      if (a > b || a >= size) { res.writeHead(416, { ...head, "Content-Range": `bytes */${size}` }); return res.end(); }
      code = 206; head["Content-Range"] = `bytes ${a}-${b}/${size}`;
    }
    head["Content-Length"] = b - a + 1;
    res.writeHead(code, head);
    if (req.method === "HEAD") return res.end();
    const rs = fs.createReadStream(file, { start: a, end: b });
    rs.on("error", () => res.destroy()); res.on("close", () => rs.destroy());
    if (res.destroyed) return rs.destroy();
    rs.pipe(res);
  }); }
}
function startServer() {
  if (server) return Promise.resolve(port);
  return new Promise((resolve, reject) => {
    const s = http.createServer(serve);
    s.on("error", reject);
    s.listen(0, "0.0.0.0", () => { server = s; port = s.address().port; resolve(port); });
  });
}
// Shares one file, or one conversion, with one TV; returns the address as the TV will see it.
async function share({ file, conv, vtt, allow, via }) {
  await startServer();
  shared = { token: crypto.randomBytes(16).toString("hex"), allow, file, conv, vtt: vtt == null ? null : vtt };
  const base = `http://${via}:${port}/${shared.token}/`;
  return { url: base + (file ? "media" + path.extname(file).toLowerCase() : "index.m3u8"), subs: vtt != null ? base + "subs.vtt" : null };
}
function unshare() {
  shared = null;
  for (const r of active) r.destroy();
  active.clear();
  if (server) server.closeIdleConnections?.();
}
function stopServer() { unshare(); if (server) { server.close(); server.closeAllConnections?.(); server = null; } }

// SubRip to WebVTT, which is what Cast players read.
function srtToVtt(text) {
  return "WEBVTT\n\n" + String(text).replace(/^\uFEFF/, "").replace(/\r/g, "")
    .replace(/^\d+\n(?=\d\d:\d\d)/gm, "")
    .replace(/(\d\d:\d\d:\d\d),(\d\d\d)/g, "$1.$2")
    .replace(/\{\\[^}]*\}/g, "");
}

module.exports = { discover, Device, share, unshare, stopServer, srtToVtt, TYPES, _test: { parse, query, encode, decode, encName } };
