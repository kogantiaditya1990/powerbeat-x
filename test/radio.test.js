// Internet radio (desktop/radio.js), with the directory's answers made up here.
const test = require("node:test");
const assert = require("node:assert/strict");

const electron = require.resolve("electron");
require.cache[electron] = { id: electron, filename: electron, loaded: true, exports: { app: { getVersion: () => "0.0.0-test" }, net: {} } };
const R = require("../desktop/radio");

const st = (o) => ({ stationuuid: "11111111-aaaa", name: "Jazz FM", url: "http://a/stream", url_resolved: "https://a/stream.mp3", favicon: "https://a/i.png",
  homepage: "https://a", tags: "jazz,smooth jazz,news,more", country: "UK", countrycode: "gb", codec: "MP3", bitrate: 128, clickcount: 5, ...o });

function serve(routes, log = []) {
  R._reset();
  R.api.lookup = async () => ["de1.api.radio-browser.info", "fi1.api.radio-browser.info"];
  R.api.http = async (url, opt) => {
    log.push(url);
    assert.match(opt.headers["User-Agent"], /^PowerBeat X\//);
    const u = new URL(url);
    if (routes.down && routes.down.includes(u.host)) throw new Error("down");
    const body = routes[u.pathname](u.searchParams);
    return { ok: true, status: 200, json: async () => body };
  };
  return log;
}

test("a station is checked and trimmed", () => {
  assert.deepEqual(R.station(st()), { id: "11111111-aaaa", name: "Jazz FM", url: "https://a/stream.mp3", home: "https://a", icon: "https://a/i.png",
    tags: ["jazz", "smooth jazz", "news"], country: "UK", cc: "GB", codec: "MP3", bitrate: 128, clicks: 5 });
  assert.equal(R.station(st({ url: "javascript:alert(1)", url_resolved: "" })), null);
  assert.equal(R.station(st({ favicon: "http://a/i.png" })).icon, ""); // only https pictures
});

test("search asks by name and by genre, without doubles, most played first", async () => {
  const log = serve({ "/json/stations/search": (p) => p.get("name") ? [st({ clickcount: 1 }), st({ stationuuid: "22222222-bbbb", clickcount: 9 })] : [st({ stationuuid: "22222222-bbbb", clickcount: 9 }), st({ stationuuid: "33333333-cccc", clickcount: 3 })] });
  const r = await R.find("search", "Jazz");
  assert.deepEqual(r.map((s) => s.id), ["22222222-bbbb", "33333333-cccc", "11111111-aaaa"]);
  assert.ok(log.every((u) => /hidebroken=true/.test(u)));
  assert.ok(log.some((u) => /tag=jazz/.test(u)));
  assert.deepEqual(await R.find("search", "  "), []);
  assert.deepEqual(await R.find("country", "x'; drop"), []);
});

test("the next server is tried when one is down", async () => {
  const log = serve({ down: ["de1.api.radio-browser.info"], "/json/stations/search": () => [st()] });
  for (let i = 0; i < 3; i++) assert.equal((await R.find("top")).length, 1);
  assert.ok(log.some((u) => u.includes("fi1.")));
});

test("genres for the chips", async () => {
  serve({ "/json/tags": () => [{ name: "pop" }, { name: "" }, { name: "x".repeat(40) }, { name: "rock" }] });
  assert.deepEqual(await R.find("tags"), ["pop", "rock"]);
});
