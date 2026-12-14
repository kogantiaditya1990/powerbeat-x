const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { relOf, same, tidy, names, excluded, hidden, state, toggle } = require("../desktop/exclude");
const { scan, subfolders } = require("../desktop/folders");

const rules = (paths = [], skip = []) => ({ paths, names: skip });

test("paths are compared as Windows does: case and slashes don't matter", () => {
  assert.equal(relOf("D:\\Music", "d:/music/Rock/a.mp3"), "Rock/a.mp3");
  assert.equal(relOf("D:\\", "d:\\Songs"), "Songs");
  assert.equal(relOf("D:\\Music", "D:\\Music 2\\a.mp3"), null);
  assert.equal(relOf("D:\\Music", "E:\\Music\\a.mp3"), null);
  assert.ok(same("D:\\Music\\", "d:/MUSIC"));
  assert.ok(!same("D:\\Music", "D:\\Music\\Rock"));
});

test("network folders", () => {
  assert.equal(relOf("\\\\PC\\share\\Music", "//pc/SHARE/music/Old/a.mp3"), "Old/a.mp3");
  assert.equal(relOf("\\\\PC\\share", "\\PC\\share\\a.mp3"), null);
  assert.ok(hidden("\\\\PC\\share", "//PC/share/Old/a.mp3", rules(["old"])));
});

test("an unticked folder leaves out everything under it, not folders that only start the same", () => {
  const r = rules(["Sounds/Ringtones"]);
  assert.ok(excluded("sounds/ringtones", r));
  assert.ok(excluded("Sounds/Ringtones/Old", r));
  assert.ok(!excluded("Sounds/Ringtones 2", r));
  assert.ok(!excluded("Sounds", r));
  assert.ok(!excluded("", rules([""], ["Music"])), "the music folder itself is never left out");
  assert.ok(hidden("D:/M", "D:/M/Sounds/Ringtones/a.mp3", r));
  assert.ok(!hidden("D:/M", "D:/M/Sounds/a.mp3", r));
});

test("folder names are skipped at any depth, but file names are not", () => {
  const r = rules([], names("Ringtones, whatsapp audio,, Ringtones, a/b"));
  assert.deepEqual(r.names, ["Ringtones", "whatsapp audio"]);
  assert.ok(hidden("D:/M", "D:/M/x/WhatsApp Audio/y/a.mp3", r));
  assert.ok(!hidden("D:/M", "D:/M/x/Ringtones", r));
  assert.ok(!hidden("D:/Ringtones", "D:/Ringtones/a.mp3", r));
});

test("saved paths are tidied", () => {
  assert.deepEqual(tidy(["B\\x", "a", "A/y", "a", "..\\z", "", 3]), ["a", "B/x"]);
  assert.deepEqual(tidy(undefined), []);
});

test("checkbox state", () => {
  const r = rules(["a/b"]);
  assert.equal(state("a", r), "some");
  assert.equal(state("a/b", r), "off");
  assert.equal(state("a/b/c", r), "off");
  assert.equal(state("a/d", r), "on");
});

test("ticking and unticking", () => {
  const tree = { a: ["b", "c"], "a/b": ["d", "e"] }, of = (p) => tree[p] || [];
  assert.deepEqual(toggle(["a/b/d"], "a", false, of), ["a"]);
  assert.deepEqual(toggle(["a"], "a/b", false, of), ["a"]);
  assert.deepEqual(toggle(["a/b/d", "a/c"], "a", true, of), []);
  assert.deepEqual(toggle(["a"], "a/b", true, of), ["a/c"]);
  assert.deepEqual(toggle(["a"], "a/b/d", true, of), ["a/b/e", "a/c"]);
  assert.deepEqual(toggle(["A"], "a/b/d", true, of), ["A/b/e", "A/c"].map((p) => p.replace("A", "a")));
});

test("the scan leaves out unticked folders, and the tree lists one level", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pbx-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const f of ["top.mp3", "Rock/r.mp3", "Rock/Live/l.mp3", "Rock/notes.txt", "Calls/Recordings/c.mp3", "Calls/keep.mp3"]) {
    fs.mkdirSync(path.join(root, path.dirname(f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), "x");
  }
  const how = { audio: /\.mp3$/i, item: async (p) => ({ path: p }) };
  const found = async (r, from) => (await scan(root, r, from, how)).items.map((i) => relOf(root, i.path)).sort();
  assert.deepEqual(await found(undefined), ["Calls/Recordings/c.mp3", "Calls/keep.mp3", "Rock/Live/l.mp3", "Rock/r.mp3", "top.mp3"]);
  assert.deepEqual(await found(rules(["rock/live"], ["recordings"])), ["Calls/keep.mp3", "Rock/r.mp3", "top.mp3"]);
  assert.deepEqual(await found(rules(["Rock/Live"]), "Rock"), ["Rock/r.mp3"]);
  assert.deepEqual(await found(rules(["Rock"]), "Rock"), []);
  assert.deepEqual(await found(rules(["Gone"])), await found(undefined));
  assert.equal((await scan(path.join(root, "nowhere"), undefined, "", how)).ok, false);
  assert.deepEqual(await subfolders(root), { ok: true, names: ["Calls", "Rock"] });
});
