// Lyrics from LRCLIB (desktop/lyrics.js), with a stand-in for LRCLIB and for Electron's app.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const home = fs.mkdtempSync(path.join(os.tmpdir(), "pbx-lyrics-"));
const electronPath = require.resolve("electron");
require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true,
  exports: { app: { getPath: () => home, getVersion: () => "0.0.0-test" }, net: { fetch: () => { throw new Error("no network in tests"); } } } };
const L = require("../desktop/lyrics");

// LRCLIB stand-in: answers from `routes` and notes every request.
let calls = [];
function serve(routes) {
  calls = [];
  L.api.http = async (url, opt) => {
    const u = new URL(url), route = u.pathname.split("/").pop();
    calls.push({ route, q: Object.fromEntries(u.searchParams), ua: opt.headers["User-Agent"] });
    const body = routes[route] ? routes[route](Object.fromEntries(u.searchParams)) : null;
    if (body === "offline") throw new TypeError("fetch failed");
    return body == null ? { ok: false, status: 404, json: async () => ({}) } : { ok: true, status: 200, json: async () => body };
  };
}
const song = (o = {}) => ({ title: "Blue Sky", artist: "The Band", album: "Days", duration: 200, path: "", ...o });
const SYNCED = "[00:01.00]First line\n[00:05.50]Second line";

test("an exact match by title, artist, album and length", async () => {
  serve({ get: (q) => (q.track_name === "Blue Sky" && q.duration === "200" ? { syncedLyrics: SYNCED, plainLyrics: "First line" } : null) });
  const r = await L.find(song());
  assert.deepStrictEqual([r.found, r.synced], [true, SYNCED]);
  assert.strictEqual(calls[0].ua, "PowerBeat X/0.0.0-test");
  assert.deepStrictEqual(Object.keys(calls[0].q).sort(), ["album_name", "artist_name", "duration", "track_name"]);
});

test("the answer is kept: the same song isn't asked about twice", async () => {
  serve({});
  const r = await L.find(song());
  assert.strictEqual(r.cached, true);
  assert.strictEqual(calls.length, 0);
});

test("search picks synced lyrics of about the same length, by the right artist", async () => {
  serve({ search: () => [
    { artistName: "Someone Else", duration: 201, syncedLyrics: "[00:01]wrong artist" },
    { artistName: "The Band", duration: 260, syncedLyrics: "[00:01]too long" },
    { artistName: "The Band", duration: 203, plainLyrics: "plain only" },
    { artistName: "The Band", duration: 197, syncedLyrics: "[00:01]right one" }] });
  const r = await L.find(song({ title: "Searched", album: "Unknown album" }));
  assert.strictEqual(r.synced, "[00:01]right one");
  assert.deepStrictEqual(calls.map((c) => c.route), ["search"]);
});

test("titles like 'Song (Official Video)' are tried again without the extras", async () => {
  serve({ search: (q) => (q.track_name === "Rain" ? [{ artistName: "The Band", duration: 200, syncedLyrics: "[00:02]rain" }] : []) });
  const r = await L.find(song({ title: "Rain (Official Video) [Remastered 2011]", album: "" }));
  assert.strictEqual(r.synced, "[00:02]rain");
  assert.strictEqual(L.cleanTitle("Song - 2011 Remaster"), "Song");
  assert.strictEqual(L.cleanTitle("Song feat. Guest"), "Song");
});

test("nothing found is kept for two weeks; offline isn't kept at all", async () => {
  serve({ search: () => [] });
  assert.strictEqual((await L.find(song({ title: "Nothing" }))).found, false);
  serve({});
  assert.strictEqual((await L.find(song({ title: "Nothing" }))).cached, true);
  serve({ get: () => "offline", search: () => "offline" });
  assert.strictEqual((await L.find(song({ title: "Offline" }))).error, "offline");
  serve({ search: () => [{ artistName: "The Band", duration: 200, plainLyrics: "back online" }] });
  assert.strictEqual((await L.find(song({ title: "Offline" }))).plain, "back online");
});

test("'not right' forgets the lyrics and stops asking", async () => {
  await L.wrong(song());
  serve({ get: () => ({ syncedLyrics: SYNCED }) });
  const r = await L.find(song());
  assert.deepStrictEqual([r.found, r.wrong, calls.length], [false, true, 0]);
});

test("instrumentals and a song without a title", async () => {
  serve({ get: () => ({ instrumental: true }) });
  assert.deepStrictEqual(await L.find(song({ title: "Interlude" })), { found: true, instrumental: true });
  assert.deepStrictEqual(await L.find(song({ title: "  " })), { found: false });
});

test("saving next to the song never replaces a .lrc that's there", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pbx-music-"));
  const a = path.join(dir, "a.mp3"), b = path.join(dir, "b.flac");
  fs.writeFileSync(a, "x"); fs.writeFileSync(b, "x"); fs.writeFileSync(path.join(dir, "b.lrc"), "mine");
  serve({ search: () => [{ artistName: "The Band", duration: 200, syncedLyrics: "[00:03]saved" }] });
  await L.find(song({ title: "Save A", path: a, album: "" }), { save: true });
  await L.find(song({ title: "Save B", path: b, album: "" }), { save: true });
  assert.strictEqual(fs.readFileSync(path.join(dir, "a.lrc"), "utf8"), "[00:03]saved");
  assert.strictEqual(fs.readFileSync(path.join(dir, "b.lrc"), "utf8"), "mine");
  // Lyrics found earlier, before saving was turned on, are saved the next time too.
  const c = path.join(dir, "c.mp3"); fs.writeFileSync(c, "x");
  serve({ search: () => [{ artistName: "The Band", duration: 200, syncedLyrics: "[00:04]later" }] });
  await L.find(song({ title: "Save C", path: c, album: "" }));
  assert.strictEqual(fs.existsSync(path.join(dir, "c.lrc")), false);
  serve({});
  await L.find(song({ title: "Save C", path: c, album: "" }), { save: true });
  assert.deepStrictEqual([fs.readFileSync(path.join(dir, "c.lrc"), "utf8"), calls.length], ["[00:04]later", 0]);
});
