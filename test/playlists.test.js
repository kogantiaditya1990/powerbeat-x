const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { decodeText, toLocation, readPlaylist, writePlaylist, FORMATS } = require("../desktop/playlist-formats");
const { createResolver } = require("../desktop/playlist-resolve");

const sample = (name) => readPlaylist(fs.readFileSync(path.join(__dirname, "playlists", name)), path.join(__dirname, "playlists", name));
const locs = (list) => list.entries.map((e) => e.loc);
const telugu = "\u0c2a\u0c3e\u0c1f";

test("M3U8: title tag, EXTINF and every kind of location", () => {
  const [l] = sample("sample.m3u8");
  assert.strictEqual(l.name, "Road Trip");
  assert.strictEqual(l.entries.length, 4);
  assert.deepStrictEqual([l.entries[0].artist, l.entries[0].title, l.entries[0].duration], ["Asha", "Morning Song", 215]);
  assert.deepStrictEqual([l.entries[1].title, l.entries[1].duration], ["Night Radio", 0]);
  assert.strictEqual(l.entries[2].artist, "Beyoncé");
  assert.strictEqual(toLocation(l.entries[3].loc).path, `C:/Users/Me/My Music/${telugu}.mp3`);
});

test("M3U: ANSI, UTF-16 and UTF-8 with a mark are all read", () => {
  const [ansi] = sample("ansi.m3u");
  assert.strictEqual(ansi.name, "ansi");
  assert.strictEqual(ansi.entries[0].artist, "René");
  assert.deepStrictEqual(locs(ansi), ["Musique\\Déjà vu.mp3"]);
  for (const name of ["utf16le.m3u8", "utf16be-nobom.m3u", "utf8-bom.m3u8"]) {
    const [l] = sample(name);
    assert.deepStrictEqual(locs(l), [`${telugu}.mp3`], name);
    assert.strictEqual(l.entries[0].title, telugu, name);
  }
});

test("PLS keeps the numbered order", () => {
  const [l] = sample("sample.pls");
  assert.strictEqual(l.name, "sample");
  assert.deepStrictEqual(locs(l), ["http://radio.example.com/live", "Albums\\First\\02 Second.mp3"]);
  assert.strictEqual(l.entries[1].duration, 200);
});

test("XSPF decodes addresses", () => {
  const [l] = sample("sample.xspf");
  assert.strictEqual(l.name, "Evening & Night");
  assert.strictEqual(l.entries[0].loc, "Albums/First/01 Morning.mp3");
  assert.strictEqual(l.entries[0].duration, 215);
  assert.strictEqual(toLocation(l.entries[1].loc).path, "D:/Music/a & b.mp3");
});

test("WPL and ZPL", () => {
  const [w] = sample("sample.wpl");
  assert.strictEqual(w.name, "Old Favourites");
  assert.deepStrictEqual(locs(w), ["..\\Music\\Rock & Roll\\01 Go.mp3", "\\\\nas\\share\\Music\\02 Stop.wma"]);
  const [z] = sample("sample.zpl");
  assert.strictEqual(z.name, "Zune Mix");
  assert.deepStrictEqual([z.entries[0].title, z.entries[0].artist, z.entries[0].album, z.entries[0].duration], ["Go", "The Band", "Rock & Roll", 62]);
});

test("ASX, with loose XML, and the old reference form", () => {
  const [a] = sample("sample.asx");
  assert.strictEqual(a.name, "Stations & Songs");
  assert.deepStrictEqual(locs(a), ["http://radio.example.com/live?a=1&b=2", "song.mp3"]);
  assert.strictEqual(a.entries[0].artist, "Someone");
  assert.strictEqual(a.entries[1].duration, 90);
  assert.deepStrictEqual(locs(sample("sample.wvx")[0]), ["http://radio.example.com/a"]);
});

test("CUE lists each audio file once", () => {
  const [l] = sample("sample.cue");
  assert.strictEqual(l.name, "Live Night");
  assert.deepStrictEqual(locs(l), ["live.flac", "bonus.mp3"]);
  assert.deepStrictEqual([l.entries[1].title, l.entries[1].artist], ["Bonus", "Guest"]);
});

test("own format holds several playlists; other JSON is refused", () => {
  const lists = sample("sample.json");
  assert.deepStrictEqual(lists.map((l) => l.name), ["One", "Two"]);
  assert.throws(() => readPlaylist(Buffer.from('{"app":"powerbeat-x","kind":"backup","store":{}}'), "x.json"), /full export/);
  assert.throws(() => readPlaylist(Buffer.from("{}"), "x.json"), /isn't a PowerBeat X playlist/);
  assert.throws(() => readPlaylist(Buffer.from("#EXTM3U\n#EXT-X-TARGETDURATION:6\na.ts\n"), "x.m3u8"), /live stream/);
});

test("locations: file addresses, shares, streams and other schemes", () => {
  assert.strictEqual(toLocation("file://server/share/a.mp3").path, "//server/share/a.mp3");
  assert.strictEqual(toLocation("file://localhost/C:/a.mp3").path, "C:/a.mp3");
  assert.strictEqual(toLocation("file:///sdcard/Music/a.mp3").path, "/sdcard/Music/a.mp3");
  assert.strictEqual(toLocation("HTTPS://x.example/a").kind, "url");
  assert.strictEqual(toLocation("content://media/1").kind, "other");
  assert.strictEqual(toLocation("My%20Song.mp3").alt, "My Song.mp3");
  assert.strictEqual(decodeText(Buffer.from("plain")), "plain");
});

const tracks = [
  { path: "E:/USB/Music/Albums/A & B/01 Déjà.mp3", title: "Déjà", artist: "René", album: "Ünder", duration: 61 },
  { path: `E:/USB/Music/#1 ${telugu}.mp3`, title: telugu, artist: "Unknown artist", album: "Unknown album", duration: 0 },
  { path: "D:/Other/far.mp3", title: "Far", artist: "X", duration: 5 },
  { path: "http://radio.example.com/live?a=1&b=2", title: "Night Radio", artist: "Stream", duration: 0 }
];
const lists = [{ name: "Mix <1>", tracks }];
const out = "E:\\USB\\Music\\mix";

test("every format reads back what it wrote, relative and absolute", () => {
  for (const format of Object.keys(FORMATS)) {
    for (const relative of [true, false]) {
      const file = `${out}.${format}`;
      const { text, full } = writePlaylist(format, lists, { file, relative });
      const [l] = readPlaylist(Buffer.from(text), file);
      const got = l.entries.map((e) => { const at = toLocation(e.loc); return at.kind === "url" ? at.url : path.win32.resolve("E:\\USB\\Music", at.path).replace(/\\/g, "/"); });
      assert.deepStrictEqual(got, tracks.map((t) => t.path), `${format} relative=${relative}`);
      assert.strictEqual(full, relative ? 1 : 0, format); // the song on D: can't be made relative
      assert.strictEqual(l.name, format === "pls" ? "mix" : "Mix <1>", format);
      if (format !== "m3u" && format !== "m3u8") assert.ok(!text.startsWith("\ufeff"), format);
    }
  }
});

test("relative paths, encodings and marks in the written files", () => {
  const m = writePlaylist("m3u8", lists, { file: `${out}.m3u8`, relative: true }).text;
  assert.ok(m.startsWith("#EXTM3U\r\n#PLAYLIST:Mix <1>\r\n#EXTINF:61,René - Déjà\r\nAlbums/A & B/01 Déjà.mp3\r\n"));
  assert.ok(m.includes(`\r\n./#1 ${telugu}.mp3\r\n`));
  assert.ok(writePlaylist("m3u", lists, { file: `${out}.m3u`, relative: true }).text.startsWith("\ufeff#EXTM3U"));
  assert.ok(writePlaylist("m3u8", lists, { file: `${out}.m3u8`, relative: false }).text.includes("E:\\USB\\Music\\Albums\\A & B\\01 Déjà.mp3"));
  assert.ok(writePlaylist("wpl", lists, { file: `${out}.wpl`, relative: true }).text.includes('src="Albums\\A &amp; B\\01 Déjà.mp3"'));
  assert.ok(writePlaylist("xspf", lists, { file: `${out}.xspf`, relative: false }).text.includes("<location>file:///E:/USB/Music/Albums/A%20%26%20B/01%20D%C3%A9j%C3%A0.mp3</location>"));
});

test("a path from another device is written as it was", () => {
  const phone = [{ name: "p", tracks: [{ path: "/storage/emulated/0/Music/a.mp3", title: "a" }] }];
  assert.ok(writePlaylist("m3u8", phone, { file: `${out}.m3u8`, relative: true }).text.includes("\r\n/storage/emulated/0/Music/a.mp3\r\n"));
});

// A pretend disk and library.
function resolver(files, library, dir = "E:\\Lists") {
  const there = new Set(files.map((f) => f.toLowerCase())), asked = [];
  const resolve = createResolver({ dir, library, exists: async (p) => { asked.push(p); return there.has(p.replace(/\\/g, "/").toLowerCase()); } });
  return { resolve: (loc, duration = 0) => resolve({ loc, title: "", artist: "", album: "", duration }), asked };
}
const library = [
  { path: "C:/Music/Rock/01 Track.mp3", duration: 100 },
  { path: "C:/Music/Pop/01 Track.mp3", duration: 200 },
  { path: "C:/Music/Solo/only.mp3", duration: 50 }
];

test("matched: as written, from the playlist's folder, and by the end of a phone's path", async () => {
  const r = resolver(["E:/Lists/Rock/a.mp3", "F:/x/b.mp3", "E:/Lists/c.mp3"], library);
  assert.deepStrictEqual([(await r.resolve("Rock\\a.mp3")).status, (await r.resolve("F:\\x\\b.mp3")).status], ["matched", "matched"]);
  const phone = await r.resolve("/storage/emulated/0/Music/Rock/a.mp3");
  assert.deepStrictEqual([phone.status, phone.path, phone.inLibrary], ["matched", "E:/Lists/Rock/a.mp3", false]);
  assert.strictEqual((await r.resolve("/sdcard/Music/c.mp3")).path, "E:/Lists/c.mp3");
  const known = await r.resolve("c:\\music\\solo\\ONLY.mp3");
  assert.deepStrictEqual([known.status, known.path, known.inLibrary], ["matched", "C:/Music/Solo/only.mp3", true]);
});

test("found by name, with the folder and then the length deciding between two", async () => {
  const r = resolver([], library);
  assert.strictEqual((await r.resolve("/sdcard/Music/Pop/01 Track.mp3")).path, "C:/Music/Pop/01 Track.mp3");
  assert.strictEqual((await r.resolve("D:\\Stuff\\Other\\01 Track.mp3", 101)).path, "C:/Music/Rock/01 Track.mp3");
  assert.strictEqual((await r.resolve("D:\\Stuff\\Other\\01 Track.mp3")).status, "missing");
  const one = await r.resolve("/storage/emulated/0/Music/Download/only.mp3");
  assert.deepStrictEqual([one.status, one.path], ["name", "C:/Music/Solo/only.mp3"]);
});

test("missing and streams; other computers on the network are not contacted", async () => {
  const r = resolver([], library);
  assert.deepStrictEqual([(await r.resolve("sub\\gone.mp3")).path, (await r.resolve("sub\\gone.mp3")).status], ["E:/Lists/sub/gone.mp3", "missing"]);
  assert.strictEqual((await r.resolve("http://radio.example.com/live")).status, "stream");
  assert.strictEqual((await r.resolve("\\\\evil\\share\\x.mp3")).status, "missing");
  assert.ok(!r.asked.some((p) => p.replace(/\\/g, "/").startsWith("//")));
  const notAudio = resolver(["E:/Lists/secret.txt"], library);
  assert.strictEqual((await notAudio.resolve("secret.txt")).status, "missing");
});
