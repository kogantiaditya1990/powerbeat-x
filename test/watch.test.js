// The library updating itself (desktop/watch.js): a change in a watched music folder calls back once, after a pause.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createWatcher } = require("../desktop/watch");

const AUDIO = /\.(mp3|flac|m4a|ogg|opus|wav)$/i;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("only songs, lyrics, playlists and folders count", () => {
  const w = createWatcher({ audio: AUDIO, onChange() {} });
  assert.deepStrictEqual(["a.mp3", "b.lrc", "c.m3u8", "Album", "cover.jpg", "notes.txt", ".a.pbx-tags.mp3"].map(w.relevant), [true, true, true, true, false, false, false]);
});

test("several changes close together call back once", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pbx-watch-"));
  let calls = 0;
  const w = createWatcher({ audio: AUDIO, onChange: () => calls++, settle: 300 });
  assert.strictEqual(w.set([dir]), 1);
  fs.mkdirSync(path.join(dir, "Album"));
  for (const n of ["1.mp3", "2.mp3", "3.mp3"]) { fs.writeFileSync(path.join(dir, "Album", n), "x"); await wait(30); }
  await wait(900);
  assert.strictEqual(calls, 1);
  fs.writeFileSync(path.join(dir, "cover.jpg"), "x"); // not music
  await wait(700);
  assert.strictEqual(calls, 1);
  fs.rmSync(path.join(dir, "Album", "2.mp3"));
  await wait(900);
  assert.strictEqual(calls, 2);
  w.stop();
  fs.writeFileSync(path.join(dir, "4.mp3"), "x");
  await wait(700);
  assert.strictEqual(calls, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a folder that isn't there is checked now and then instead", async () => {
  let calls = 0;
  const w = createWatcher({ audio: AUDIO, onChange: () => calls++, settle: 10, netEvery: 100 });
  w.set([path.join(os.tmpdir(), "pbx-no-such-folder-" + Date.now())]);
  await wait(350);
  w.stop();
  assert.ok(calls >= 2, `called ${calls} times`);
});
