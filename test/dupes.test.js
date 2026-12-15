// The duplicate finder (desktop/dupes.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const { find, cleanTitle, cleanArtist } = require("../desktop/dupes");

let n = 0;
const song = (title, artist, duration, path, size = 4e6, more = {}) => ({ key: "k" + ++n, title, artist, duration, path, size, ...more });

test("titles and artists are cleaned up", () => {
  assert.equal(cleanTitle("Come Together (Remastered 2009)"), "come together");
  assert.equal(cleanTitle("Come Together - 2009 Remaster"), "come together");
  assert.equal(cleanTitle("01 - Come Together"), "come together");
  assert.equal(cleanTitle("Song [Official Audio]"), "song");
  assert.equal(cleanTitle("Song (feat. Someone)"), "song");
  assert.equal(cleanTitle("Song (Part 2)"), "song part 2"); // not noise
  assert.equal(cleanArtist("The Beatles"), "beatles");
  assert.equal(cleanArtist("Daft Punk; Pharrell"), "daft punk");
  assert.equal(cleanArtist("Unknown artist"), "");
});

test("copies of a song are found, best first", () => {
  const mp3 = song("Come Together", "The Beatles", 259.6, "D:/M/a/Come Together.mp3", 4.1e6);
  const flac = song("Come Together (Remastered)", "Beatles", 259.9, "D:/M/b/Come Together.flac", 30e6);
  const low = song("01 - Come Together", "The Beatles", 260.1, "D:/M/c/01 Come Together.mp3", 2e6);
  const other = song("Something", "The Beatles", 182, "D:/M/a/Something.mp3");
  const [g, ...rest] = find([mp3, other, low, flac]);
  assert.equal(rest.length, 0);
  assert.deepEqual(g.tracks, [flac, mp3, low]);
});

test("same name but a different recording, or the same file twice, is not a duplicate", () => {
  const studio = song("Song", "Band", 200, "D:/M/1.mp3"), live = song("Song", "Band", 320, "D:/M/2.mp3");
  assert.deepEqual(find([studio, live]), []);
  const a = song("Song", "Band", 200, "D:/M/x.mp3"), b = song("Song", "Band", 200, "d:/m/X.mp3");
  assert.deepEqual(find([a, b]), []);
  assert.deepEqual(find([song("Song", "Band", 200, "D:/M/s.mp3"), song("Song", "Other band", 200, "D:/M/t.mp3")]), []);
  assert.deepEqual(find([song("Radio", "Internet radio", 0, "http://a", 0, { stream: true }), song("Radio", "Internet radio", 0, "http://b", 0, { stream: true })]), []);
});

test("groups marked as not duplicates stay hidden", () => {
  const a = song("Song", "Band", 200, "D:/M/x.mp3"), b = song("Song", "Band", 201, "D:/N/x.mp3");
  const [g] = find([a, b]);
  assert.ok(g);
  assert.deepEqual(find([a, b], new Set([g.id])), []);
});

test("a bigger bitrate wins when neither is lossless", () => {
  const small = song("Tune", "X", 100, "D:/a.mp3", 1.6e6), big = song("Tune", "X", 100, "D:/b.m4a", 4e6);
  assert.deepEqual(find([small, big])[0].tracks, [big, small]);
});
