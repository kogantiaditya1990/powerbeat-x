// Discord status (desktop/discord.js), against a stand-in for the Discord app's local pipe.
const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("net");
const { createDiscord, frame } = require("../desktop/discord");

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const pipe = (process.platform === "win32" ? "\\\\?\\pipe\\" : require("os").tmpdir() + "/") + "pbx-test-discord-" + process.pid + "-";

test("says hello, then shows the song while it plays and clears it when paused", async () => {
  const got = [];
  const server = net.createServer((s) => {
    let buf = Buffer.alloc(0);
    s.on("data", (c) => {
      buf = Buffer.concat([buf, c]);
      while (buf.length >= 8 && buf.length >= 8 + buf.readUInt32LE(4)) {
        const op = buf.readUInt32LE(0), len = buf.readUInt32LE(4), m = JSON.parse(buf.subarray(8, 8 + len));
        buf = buf.subarray(8 + len);
        got.push([op, m]);
        if (op === 0) s.write(frame(1, { cmd: "DISPATCH", evt: "READY" }));
      }
    });
  });
  await new Promise((r) => server.listen(pipe + "0", r));
  const d = createDiscord({ clientId: "123456789", pipe, retry: 50 });
  assert.equal(d.available, true);
  d.update({ has: true, playing: true, cur: 10, dur: 200, title: "Song", artist: "Band", album: "Album" });
  d.setOn(true);
  await wait(300);
  assert.deepEqual(got[0], [0, { v: 1, client_id: "123456789" }]);
  const act = got[1][1].args.activity;
  assert.equal(got[1][1].cmd, "SET_ACTIVITY");
  assert.deepEqual([act.type, act.details, act.state, act.assets.large_text], [2, "Song", "by Band", "Album"]);
  assert.equal(act.timestamps.end - act.timestamps.start, 200000);
  // The same song a second later: nothing new to send.
  d.update({ has: true, playing: true, cur: 11, dur: 200, title: "Song", artist: "Band" });
  await wait(100);
  assert.equal(got.length, 2);
  d.update({ has: true, playing: false, cur: 11, dur: 200, title: "Song", artist: "Band" });
  await wait(100);
  assert.equal(got[2][1].args.activity, null);
  d.setOn(false);
  await wait(100);
  server.close();
});

test("without an application ID it stays off", () => {
  const d = createDiscord({ clientId: "" });
  assert.equal(d.available, false);
  d.setOn(true);
  assert.equal(d.connected, false);
});
