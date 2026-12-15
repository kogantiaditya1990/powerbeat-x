// Discord status (Settings > Taskbar and tray): shows "Listening to <song>" on the user's Discord profile while music
// plays, through the Discord app on this PC (its local pipe, Rich Presence). Nothing goes to the internet from here.
// Discord needs an application of its own for this: create one at discord.com/developers/applications and put its
// Application ID in APP_ID (or POWERBEAT_DISCORD_ID). Without one, the setting isn't shown.
const net = require("net");

const APP_ID = process.env.POWERBEAT_DISCORD_ID || "";
const PIPE = process.env.POWERBEAT_DISCORD_PIPE || "\\\\?\\pipe\\discord-ipc-";

function frame(op, data) {
  const json = Buffer.from(JSON.stringify(data), "utf8"), b = Buffer.alloc(8 + json.length);
  b.writeUInt32LE(op, 0); b.writeUInt32LE(json.length, 4); json.copy(b, 8);
  return b;
}

function createDiscord({ clientId = APP_ID, pipe = PIPE, retry = 30000 } = {}) {
  let sock = null, ready = false, on = false, want = null, sentKey = "", timer = null, n = 0;

  function connect(i = 0) {
    if (!on || sock || !clientId) return;
    if (i > 9) { timer = setTimeout(() => connect(0), retry); return; } // Discord isn't running: try again later
    const s = net.connect(pipe + i);
    s.once("error", () => { s.destroy(); if (sock === s) sock = null; if (!ready) connect(i + 1); });
    s.once("connect", () => {
      sock = s;
      s.write(frame(0, { v: 1, client_id: clientId }));
      let buf = Buffer.alloc(0);
      s.on("data", (c) => {
        buf = Buffer.concat([buf, c]);
        while (buf.length >= 8 && buf.length >= 8 + buf.readUInt32LE(4)) {
          const op = buf.readUInt32LE(0), len = buf.readUInt32LE(4), body = buf.subarray(8, 8 + len);
          buf = buf.subarray(8 + len);
          let msg = {}; try { msg = JSON.parse(body.toString("utf8")); } catch {}
          if (op === 1 && msg.evt === "READY") { ready = true; sentKey = ""; send(); }
          else if (op === 2) s.destroy(); // closed by Discord (a wrong application ID, for one)
          else if (op === 3) s.write(frame(4, msg)); // ping
        }
      });
      s.on("close", () => { if (sock === s) { sock = null; ready = false; if (on) timer = setTimeout(() => connect(0), retry); } });
    });
  }
  function activity() {
    const st = want;
    if (!st || !st.has || !st.playing || !st.title) return null; // paused or nothing: no status
    const a = { type: 2, details: st.title.slice(0, 128), state: (st.artist ? "by " + st.artist : "PowerBeat X").slice(0, 128),
      assets: { large_image: "logo", large_text: (st.album || "PowerBeat X").slice(0, 128) } };
    if (st.dur > 0) { const start = Date.now() - st.cur * 1000; a.timestamps = { start: Math.round(start), end: Math.round(start + st.dur * 1000) }; }
    return a;
  }
  function send() {
    if (!ready || !sock) return;
    const a = activity(), key = a ? `${a.details}|${a.state}|${a.timestamps ? Math.round(a.timestamps.start / 3000) : ""}` : "none"; // a seek moves the start
    if (key === sentKey) return;
    sentKey = key;
    sock.write(frame(1, { cmd: "SET_ACTIVITY", args: { pid: process.pid, activity: a }, nonce: String(++n) }));
  }
  return {
    available: !!clientId,
    setOn(v) {
      on = !!v && !!clientId;
      if (on) connect(0);
      else { clearTimeout(timer); if (sock) { if (ready) sock.write(frame(1, { cmd: "SET_ACTIVITY", args: { pid: process.pid, activity: null }, nonce: String(++n) })); sock.end(); } sock = null; ready = false; sentKey = ""; }
    },
    update(st) { want = st; send(); },
    get connected() { return ready; },
  };
}

module.exports = { createDiscord, frame, APP_ID };
