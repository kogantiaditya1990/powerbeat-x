// Internet radio: finds stations in Radio Browser (radio-browser.info), a free directory run by volunteers.
// Only asked when the radio page is open. The servers are found as the directory asks: from all.api.radio-browser.info.
const { app, net } = require("electron");
const dns = require("dns").promises;

const api = { http: (url, opt) => net.fetch(url, opt), lookup: async () => {
  const ips = await dns.resolve4("all.api.radio-browser.info");
  const names = await Promise.all(ips.map((ip) => dns.reverse(ip).then((n) => n[0]).catch(() => null)));
  return names.filter((n) => /^[\w-]+\.api\.radio-browser\.info$/.test(n || ""));
} };
const FALLBACK = ["de1.api.radio-browser.info", "fi1.api.radio-browser.info", "de2.api.radio-browser.info"];
let servers = null, cur = 0;

async function hosts() {
  if (!servers) {
    try { servers = await api.lookup(); } catch { servers = []; }
    if (!servers.length) servers = FALLBACK.slice();
    cur = Math.floor(Math.random() * servers.length); // spread the load, as the directory asks
  }
  return servers;
}
// Tries the next server when one doesn't answer.
async function get(pathAndQuery) {
  const list = await hosts();
  let last;
  for (let i = 0; i < list.length; i++) {
    const host = list[(cur + i) % list.length];
    try {
      const r = await api.http(`https://${host}${pathAndQuery}`, { headers: { "User-Agent": `PowerBeat X/${app.getVersion()}` }, signal: AbortSignal.timeout(12000) });
      if (!r.ok) throw new Error("HTTP " + r.status);
      cur = (cur + i) % list.length;
      return await r.json();
    } catch (e) { last = e; }
  }
  throw last || new Error("No connection");
}

const web = (u) => typeof u === "string" && /^https?:\/\/[^\s]+$/i.test(u) && u.length < 2000;
// Only what the page shows, checked, from a station as the directory gives it.
function station(s) {
  const url = web(s.url_resolved) ? s.url_resolved : web(s.url) ? s.url : null;
  if (!s || !url || typeof s.stationuuid !== "string") return null;
  const txt = (v, n = 120) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  return {
    id: txt(s.stationuuid, 60), name: txt(s.name) || "Radio station", url,
    home: web(s.homepage) ? s.homepage : "", icon: /^https:\/\//i.test(s.favicon || "") && web(s.favicon) && !/["'()\\<>]/.test(s.favicon) ? s.favicon : "", // shown in CSS url("…")
    tags: String(s.tags || "").split(",").map((t) => txt(t, 30)).filter(Boolean).slice(0, 3),
    country: txt(s.country, 60), cc: txt(s.countrycode, 2).toUpperCase(), codec: txt(s.codec, 12), bitrate: Number(s.bitrate) || 0,
    clicks: Number(s.clickcount) || 0,
  };
}
const stations = (list) => (Array.isArray(list) ? list : []).map(station).filter(Boolean);
const q = (o) => new URLSearchParams({ hidebroken: "true", order: "clickcount", reverse: "true", limit: "60", ...o }).toString();

// what: "top" | "country" (cc) | "search" (text: by name and by genre) | "tags"
async function find(what, arg) {
  if (what === "top") return stations(await get("/json/stations/search?" + q({})));
  if (what === "country") {
    if (!/^[A-Za-z]{2}$/.test(arg || "")) return [];
    return stations(await get("/json/stations/search?" + q({ countrycode: arg.toUpperCase() })));
  }
  if (what === "search") {
    const text = String(arg || "").trim().slice(0, 100);
    if (!text) return [];
    const [byName, byTag] = await Promise.all([get("/json/stations/search?" + q({ name: text })), get("/json/stations/search?" + q({ tag: text.toLowerCase() })).catch(() => [])]);
    const seen = new Map();
    for (const s of stations([...byName, ...byTag])) if (!seen.has(s.id)) seen.set(s.id, s);
    return [...seen.values()].sort((a, b) => b.clicks - a.clicks).slice(0, 80);
  }
  if (what === "tags") {
    const list = await get("/json/tags?" + new URLSearchParams({ hidebroken: "true", order: "stationcount", reverse: "true", limit: "40" }));
    return (Array.isArray(list) ? list : []).map((t) => String(t.name || "").trim()).filter((n) => n && n.length <= 30).slice(0, 30);
  }
  return [];
}
// Tells the directory a station was played, which keeps its popular list right.
async function click(id) {
  if (!/^[\w-]{8,60}$/.test(id || "")) return;
  await get("/json/url/" + id).catch(() => {});
}

function register(ipcMain) {
  ipcMain.handle("radio-find", async (_e, what, arg) => { try { return { ok: await find(what, arg) }; } catch { return { error: "No connection" }; } });
  ipcMain.handle("radio-click", (_e, id) => { click(id); });
}

module.exports = { register, find, click, station, api, _reset: () => { servers = null; } };
