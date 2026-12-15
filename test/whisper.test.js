// Subtitles from speech (desktop/whisper.js): where the .srt goes. The whole run (libmpv for the sound, then Whisper)
// needs Electron and is tried by hand with a stand-in Whisper (POWERBEAT_WHISPER_CLI).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const home = fs.mkdtempSync(path.join(os.tmpdir(), "pbx-whisper-"));
const electron = require.resolve("electron");
require.cache[electron] = { id: electron, filename: electron, loaded: true, exports: { app: { getPath: () => home }, utilityProcess: {} } };
const W = require("../desktop/whisper");

test("the .srt goes next to the video, and never over another file", async () => {
  const videos = path.join(home, "Videos"), srt = path.join(home, "out.srt");
  fs.mkdirSync(videos); fs.writeFileSync(srt, "1\n");
  const v = path.join(videos, "My Film (2020).mkv");
  assert.equal(await W._place(srt, v, false), path.join(videos, "My Film (2020).whisper.srt"));
  assert.equal(await W._place(srt, v, false), path.join(videos, "My Film (2020).whisper-2.srt"));
  assert.equal(await W._place(srt, v, true), path.join(videos, "My Film (2020).en.whisper.srt"));
});

test("a video from the internet gets its .srt in the app's subtitles folder", async () => {
  const srt = path.join(home, "out2.srt"); fs.writeFileSync(srt, "1\n");
  assert.equal(await W._place(srt, "https://example.com/watch?v=1", false), path.join(home, "subtitles", "video.whisper.srt"));
});

test("nothing is installed at first", () => {
  const s = W.state();
  assert.equal(s.tool, false);
  assert.deepEqual(Object.keys(s.models), ["tiny", "base", "small"]);
  assert.ok(Object.values(s.models).every((m) => !m.have));
});
