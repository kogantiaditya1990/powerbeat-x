// The tag editor's reading and writing (desktop/tags.js), on small real MP3, FLAC and WAV files made here.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const tags = require("../desktop/tags");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pbx-tags-"));

// 40 silent MPEG-1 Layer III frames (128 kbit/s, 44.1 kHz): 417 bytes each.
function mp3(name) {
  const frame = Buffer.alloc(417); frame.writeUInt32BE(0xfffb9064, 0);
  const p = path.join(dir, name); fs.writeFileSync(p, Buffer.concat(Array(40).fill(frame))); return p;
}
// 1 s of 8-bit mono silence.
function wav(name) {
  const n = 8000, b = Buffer.alloc(44 + n, 128);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n, 4); b.write("WAVE", 8); b.write("fmt ", 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write("data", 36); b.writeUInt32LE(n, 40);
  const p = path.join(dir, name); fs.writeFileSync(p, b); return p;
}
// A FLAC file with only its STREAMINFO block (44.1 kHz, 16-bit stereo) and no audio frames.
function flac(name) {
  const info = Buffer.alloc(34);
  info.writeUInt16BE(4096, 0); info.writeUInt16BE(4096, 2);
  // sample rate 44100 (20 bits), channels-1 = 1 (3 bits), bits-1 = 15 (5 bits), total samples 0 (36 bits)
  const v = (44100n << 44n) | (1n << 41n) | (15n << 36n); info.writeBigUInt64BE(v, 10);
  const head = Buffer.from([0x80, 0, 0, 34]); // last metadata block, STREAMINFO, 34 bytes
  const p = path.join(dir, name); fs.writeFileSync(p, Buffer.concat([Buffer.from("fLaC"), head, info])); return p;
}
// A 1×1 PNG for covers.
const png = path.join(dir, "cover.png");
fs.writeFileSync(png, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));

for (const [kind, make] of [["MP3", mp3], ["FLAC", flac], ["WAV", wav]]) {
  test(`${kind}: write the fields, read them back`, async () => {
    const p = make(`song.${kind.toLowerCase()}`);
    const w = await tags.write(p, { title: "Blue Sky", artist: "The Band; Guest", albumArtist: "The Band", album: "Days", genre: "Rock", composer: "Writer", year: "1999", track: "7", disc: "2" });
    assert.strictEqual(w.ok, true, w.error);
    const r = await tags.read(p);
    assert.deepStrictEqual({ title: r.title, artist: r.artist, albumArtist: r.albumArtist, album: r.album, genre: r.genre, composer: r.composer, year: r.year, track: r.track, disc: r.disc },
      { title: "Blue Sky", artist: "The Band; Guest", albumArtist: "The Band", album: "Days", genre: "Rock", composer: "Writer", year: 1999, track: 7, disc: 2 });
    // Only the fields given change; an empty one is cleared.
    await tags.write(p, { album: "Nights", composer: "" });
    const r2 = await tags.read(p);
    assert.deepStrictEqual([r2.title, r2.album, r2.composer, r2.track], ["Blue Sky", "Nights", "", 7]);
    // No copy is left behind.
    assert.deepStrictEqual(fs.readdirSync(dir).filter((n) => n.includes(".pbx-tags")), []);
  });
}

test("MP3 genres are written as words, not ID3 numbers", async () => {
  const p = mp3("genre.mp3");
  await tags.write(p, { genre: "Jazz" });
  const b = fs.readFileSync(p), i = b.indexOf("TCON");
  assert.ok(i > 0);
  assert.ok(!b.slice(i, i + 40).toString("utf16le").includes("(8)") && !b.slice(i, i + 40).toString("latin1").includes("(8)"));
  assert.strictEqual((await tags.read(p)).genre, "Jazz");
});

test("a cover can be set and removed", async () => {
  const p = mp3("cover.mp3");
  assert.strictEqual((await tags.write(p, {}, { set: png })).ok, true);
  assert.strictEqual((await tags.read(p)).covers, 1);
  await tags.write(p, {}, { remove: true });
  assert.strictEqual((await tags.read(p)).covers, 0);
  assert.strictEqual((await tags.write(p, {}, { set: path.join(dir, "notes.txt") })).ok, false);
});

test("the result says the new size and time, for the library", async () => {
  const p = mp3("size.mp3"), before = fs.statSync(p).size;
  const r = await tags.write(p, { title: "A longer title than before" });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.size, fs.statSync(p).size);
  assert.ok(r.size > before);
});

test("only song files, and a clear message when a file is missing", async () => {
  await assert.rejects(tags.write("relative.mp3", { title: "x" }), /Not a song file/);
  await assert.rejects(tags.read(path.join(dir, "notes.txt")), /Not a song file/);
  const r = await tags.write(path.join(dir, "gone.mp3"), { title: "x" });
  assert.deepStrictEqual([r.ok, r.error], [false, "The file isn't there any more."]);
});
