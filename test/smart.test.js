// Smart playlists (desktop/smart.js): rules, any or all, sort order and limit.
const test = require("node:test");
const assert = require("node:assert/strict");
const { tracks, tidy, describe } = require("../desktop/smart");

const DAY = 864e5, now = Date.UTC(2026, 11, 15);
const songs = [
  { key: "a", title: "Blue", artist: "Miles; Bill", album: "Kind", genre: "Jazz", year: "1959", duration: 560, track: 1, dir: "D:/Music/Jazz" },
  { key: "b", title: "So What", artist: "Miles", album: "Kind", genre: "Jazz", year: "1959", duration: 545, track: 2, dir: "D:/Music/Jazz" },
  { key: "c", title: "Song 2", artist: "Blur", album: "Blur", genre: "Rock", year: "1997", duration: 122, track: 2, dir: "D:/Music/Rock" },
  { key: "d", title: "Intro", artist: "Unknown artist", album: "Unknown album", genre: "Unknown genre", year: "Unknown year", duration: 30, dir: "D:/Music/Other" },
];
const stats = { a: { plays: 12, last: now - 2 * DAY, added: now - 400 * DAY }, b: { plays: 3, last: now - 90 * DAY, added: now - 5 * DAY }, c: { added: now - 1 * DAY } };
const keys = (smart) => tracks(smart, songs, stats, now).map((t) => t.key);

test("text rules", () => {
  assert.deepEqual(keys({ rules: [{ f: "genre", op: "is", v: "jazz" }] }), ["a", "b"]);
  assert.deepEqual(keys({ rules: [{ f: "artist", op: "is", v: "Bill" }] }), ["a"]); // one of several artists
  assert.deepEqual(keys({ rules: [{ f: "title", op: "has", v: "o" }] }), ["b", "c", "d"]);
  assert.deepEqual(keys({ rules: [{ f: "genre", op: "isnot", v: "Jazz" }] }), ["c", "d"]);
  assert.deepEqual(keys({ rules: [{ f: "artist", op: "has", v: "unknown" }] }), []); // the "Unknown artist" placeholder isn't a name
  assert.deepEqual(keys({ rules: [{ f: "folder", op: "has", v: "music/rock" }] }), ["c"]);
});

test("number and date rules (a missing year counts as 0)", () => {
  assert.deepEqual(keys({ rules: [{ f: "year", op: "lt", v: "1990" }] }), ["a", "b", "d"]);
  assert.deepEqual(keys({ rules: [{ f: "duration", op: "gt", v: "5" }] }), ["a", "b"]);
  assert.deepEqual(keys({ rules: [{ f: "plays", op: "eq", v: "0" }] }), ["c", "d"]); // never played
  assert.deepEqual(keys({ rules: [{ f: "added", op: "within", v: "7" }] }), ["b", "c"]);
  assert.deepEqual(keys({ rules: [{ f: "played", op: "within", v: "30" }] }), ["a"]);
  assert.deepEqual(keys({ rules: [{ f: "played", op: "notwithin", v: "30" }] }), ["b", "c", "d"]); // includes never played
});

test("all or any, sort and limit", () => {
  const rules = [{ f: "genre", op: "is", v: "Rock" }, { f: "plays", op: "gt", v: "10" }];
  assert.deepEqual(keys({ rules }), []);
  assert.deepEqual(keys({ match: "any", rules }), ["a", "c"]);
  assert.deepEqual(keys({ sort: "plays", limit: 2 }), ["a", "b"]);
  assert.deepEqual(keys({ sort: "added" }), ["c", "b", "a", "d"]);
  assert.deepEqual(keys({ sort: "artist" }), ["c", "b", "a", "d"]); // no artist goes last
  assert.deepEqual(keys({}), ["a", "b", "c", "d"]);
});

test("damaged rules are cleaned or ignored", () => {
  assert.deepEqual(tidy({ match: "x", rules: [{ f: "nope" }, { f: "genre", op: "bad", v: 5 }, null], sort: "zzz", limit: "-3" }),
    { match: "all", rules: [{ f: "genre", op: "is", v: "5" }], sort: "", limit: 0 });
  assert.deepEqual(keys({ rules: [{ f: "nope", op: "is", v: "x" }] }), ["a", "b", "c", "d"]);
  assert.deepEqual(keys({ rules: [{ f: "year", op: "gt", v: "abc" }] }), ["a", "b", "c", "d"]);
});

test("described in words", () => {
  assert.equal(describe({ rules: [{ f: "genre", op: "is", v: "Jazz" }, { f: "added", op: "within", v: "30" }] }), "Genre is Jazz and Added in the last 30 days");
  assert.equal(describe({ match: "any", rules: [{ f: "plays", op: "eq", v: "0" }, { f: "artist", op: "has", v: "Blur" }] }), "Times played is 0 or Artist contains Blur");
  assert.equal(describe({}), "All songs");
});
