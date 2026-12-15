// Phone remote (Settings > Phone remote): a small web page on this PC that a phone on the same Wi-Fi opens by scanning
// a QR code. It is off until turned on, and only answers addresses that carry the secret in the link, so other devices
// on the network can't use it. The player's state comes from the page (the same message as the taskbar's).
const http = require("http");
const os = require("os");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const qrcode = require("qrcode-generator");

const PORT = 5163;
const newSecret = () => crypto.randomBytes(18).toString("base64url");

// This PC's addresses on the local network, home networks first.
function lanAddresses(nets = os.networkInterfaces()) {
  const out = [];
  for (const [name, list] of Object.entries(nets)) for (const a of list || []) {
    if (a.internal || (a.family !== "IPv4" && a.family !== 4)) continue;
    if (/^169\.254\./.test(a.address)) continue; // no network given
    const home = /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address);
    const virtual = /virtual|vmware|vbox|hyper-v|vethernet|wsl|docker|loopback|bluetooth/i.test(name);
    out.push({ address: a.address, rank: (home ? 0 : 2) + (virtual ? 1 : 0) });
  }
  return out.sort((a, b) => a.rank - b.rank).map((a) => a.address);
}

function createRemote({ file, artRoot, send, page, port: usePort }) {
  let server = null, secret = null, port = usePort || PORT, state = {};
  const load = () => { try { secret = JSON.parse(fs.readFileSync(file, "utf8")).secret; } catch {} if (typeof secret !== "string" || secret.length < 20) renew(); };
  const renew = () => { secret = newSecret(); try { fs.writeFileSync(file, JSON.stringify({ secret })); } catch {} };

  function art(res) {
    let p = null;
    try { const u = new URL(state.art || ""); if (u.protocol === "file:") p = decodeURIComponent(u.pathname).replace(/^\/([A-Za-z]:)/, "$1"); } catch {}
    const root = path.resolve(artRoot) + path.sep;
    if (!p || !path.resolve(p).startsWith(root) || !/\.(jpe?g|png|webp|gif)$/i.test(p)) { res.writeHead(404); return res.end(); }
    fs.readFile(p, (err, buf) => {
      if (err) { res.writeHead(404); return res.end(); }
      const ext = path.extname(p).slice(1).toLowerCase().replace("jpg", "jpeg");
      res.writeHead(200, { "Content-Type": "image/" + ext, "Cache-Control": "no-store" });
      res.end(buf);
    });
  }
  function handle(req, res) {
    const u = new URL(req.url, "http://x"), parts = u.pathname.split("/").filter(Boolean);
    const ok = parts[0] === "r" && parts[1] && secret && parts[1].length === secret.length && crypto.timingSafeEqual(Buffer.from(parts[1]), Buffer.from(secret));
    if (!ok) { res.writeHead(404, { "Content-Type": "text/plain" }); return res.end("Not found"); }
    const what = parts[2] || "";
    const head = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
    if (req.method === "GET" && what === "") {
      res.writeHead(200, { ...head, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self'" });
      return res.end(page);
    }
    if (req.method === "GET" && what === "state") {
      const { has, playing, cur, dur, title, artist, album, vol, art: a } = state;
      res.writeHead(200, { ...head, "Content-Type": "application/json" });
      return res.end(JSON.stringify({ has: !!has, playing: !!playing, cur: cur || 0, dur: dur || 0, title: title || "", artist: artist || "", album: album || "", vol: vol ?? 80, art: a ? String(a).length : 0 }));
    }
    if (req.method === "GET" && what === "art") return art(res);
    if (req.method === "POST" && what === "do") {
      let body = "";
      req.on("data", (c) => { body += c; if (body.length > 1000) req.destroy(); });
      req.on("end", () => {
        let m = {};
        try { m = JSON.parse(body); } catch {}
        const v = Number(m.value);
        if (["play", "next", "prev"].includes(m.what)) send(m.what);
        else if (m.what === "seek" && Number.isFinite(v)) send("seek", Math.max(0, v));
        else if (m.what === "vol" && Number.isFinite(v)) send("vol", Math.max(0, Math.min(100, Math.round(v))));
        res.writeHead(204, head); res.end();
      });
      return;
    }
    res.writeHead(404, head); res.end();
  }

  // Resolves with the addresses and the QR code, or an error when the port is taken.
  function start() {
    if (!secret) load();
    if (server) return Promise.resolve(info());
    return new Promise((resolve) => {
      const s = http.createServer(handle);
      s.on("error", (e) => { server = null; resolve({ error: e.code === "EADDRINUSE" ? `Port ${port} is used by another app.` : "The remote couldn't start." }); });
      s.listen(port, "0.0.0.0", () => { server = s; resolve(info()); });
    });
  }
  function stop() { if (server) { server.close(); server.closeAllConnections?.(); server = null; } }
  function info() {
    const ips = lanAddresses();
    if (!ips.length) return { on: !!server, error: "This PC isn't on a network." };
    const url = `http://${ips[0]}:${port}/r/${secret}`;
    const qr = qrcode(0, "M"); qr.addData(url); qr.make();
    return { on: !!server, url, others: ips.slice(1).map((ip) => `http://${ip}:${port}/r/${secret}`), qr: qr.createDataURL(6, 2) };
  }
  return {
    start, stop, info: () => (server ? info() : { on: false }),
    renew: () => { renew(); return server ? info() : { on: false }; },
    update: (s) => { if (s && typeof s === "object") state = s; },
    _handle: handle,
  };
}

module.exports = { createRemote, lanAddresses, PORT };
