// The phone remote (desktop/remote.js): the secret link, the state, the controls and the cover picture.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");
const { createRemote, lanAddresses } = require("../desktop/remote");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pbx-remote-"));
fs.writeFileSync(path.join(dir, "cover.jpg"), "jpegdata");
const outside = path.join(os.tmpdir(), "pbx-remote-outside.jpg");
fs.writeFileSync(outside, "secret");

test("home network addresses come first", () => {
  const nets = { "vEthernet (WSL)": [{ address: "172.20.1.1", family: "IPv4", internal: false }], "Wi-Fi": [{ address: "192.168.1.20", family: "IPv4", internal: false }, { address: "fe80::1", family: "IPv6", internal: false }],
    Loopback: [{ address: "127.0.0.1", family: "IPv4", internal: true }], Other: [{ address: "169.254.3.3", family: "IPv4", internal: false }] };
  assert.deepEqual(lanAddresses(nets), ["192.168.1.20", "172.20.1.1"]);
});

test("the remote answers only its link, and passes the controls on", async () => {
  const sent = [];
  const r = createRemote({ file: path.join(dir, "remote.json"), artRoot: dir, send: (w, v) => sent.push(v === undefined ? w : [w, v]), page: "<p>remote</p>", port: 5199 });
  const info = await r.start();
  if (info.error === "This PC isn't on a network.") return r.stop(); // a test machine without a network
  assert.ok(info.on && /^http:\/\/[\d.]+:5199\/r\/[\w-]{24}$/.test(info.url), info.url);
  assert.match(info.qr, /^data:image\/gif;base64,/);
  const local = info.url.replace(/\/\/[\d.]+:/, "//127.0.0.1:");
  const get = (u) => fetch(u).then(async (x) => [x.status, await x.text()]);
  assert.deepEqual(await get(local), [200, "<p>remote</p>"]);
  assert.equal((await get(local.slice(0, -1) + "x"))[0], 404);
  assert.equal((await get("http://127.0.0.1:5199/r/"))[0], 404);
  r.update({ has: true, playing: true, cur: 12, dur: 200, title: "Song", artist: "Band", vol: 55, art: pathToFileURL(path.join(dir, "cover.jpg")).href });
  const st = JSON.parse((await get(local + "/state"))[1]);
  assert.deepEqual([st.title, st.playing, st.vol, st.art > 0], ["Song", true, 55, true]);
  assert.deepEqual(await get(local + "/art"), [200, "jpegdata"]);
  r.update({ ...st, art: pathToFileURL(outside).href }); // only pictures in the app's own folder
  assert.equal((await get(local + "/art"))[0], 404);
  const post = (body) => fetch(local + "/do", { method: "POST", body: JSON.stringify(body) }).then((x) => x.status);
  for (const b of [{ what: "play" }, { what: "next" }, { what: "seek", value: 42.5 }, { what: "vol", value: 300 }, { what: "quit" }, { what: "seek", value: "x" }]) assert.equal(await post(b), 204);
  assert.deepEqual(sent, ["play", "next", ["seek", 42.5], ["vol", 100]]);
  // A new link stops the old one.
  const fresh = r.renew();
  assert.notEqual(fresh.url, info.url);
  assert.equal((await get(local))[0], 404);
  r.stop();
  assert.deepEqual(r.info(), { on: false });
  // The secret is kept for the next start.
  const again = createRemote({ file: path.join(dir, "remote.json"), artRoot: dir, send() {}, page: "", port: 5199 });
  assert.equal((await again.start()).url, fresh.url);
  again.stop();
});
