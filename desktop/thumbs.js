// Runs in its own process (Electron's utilityProcess), so a damaged video that upsets mpv can't take the app down.
// For each video it is sent, it saves a picture (from 10 % into the video unless a start is given) and reads its length and size.
// The video player uses a second copy of it for the pictures over the seek bar.
// mpv decodes in software here and jumps to the nearest keyframe: a 4K file takes about half a second.
const fs = require("fs");
const path = require("path");
const mpv = require("./mpv");

let player = null, job = null, tmp = null;
const reply = (m) => process.parentPort.postMessage(m);

function start(dir) {
  tmp = path.join(dir, ".tmp-" + process.pid); // its own folder: two copies can run at once
  fs.mkdirSync(tmp, { recursive: true });
  player = mpv.createPlayer({
    options: {
      vo: "image", "vo-image-format": "jpg", "vo-image-jpeg-quality": 82, "vo-image-outdir": tmp,
      frames: 1, start: "10%", "hr-seek": "no", hwdec: "no", vf: "scale=w=480:h=-2",
      aid: "no", sid: "no", ao: "null", idle: "yes", "load-scripts": "no", config: "no", "input-default-bindings": "no"
    },
    // Sent by mpv in order with its events, so they always belong to the file being read (asking for them later can come too late).
    observe: { duration: "DOUBLE", width: "INT64", height: "INT64" },
    onProp(name, v) {
      if (!job || !(v > 0)) return;
      if (name === "duration") job.dur = v; else if (name === "width") job.w = v; else if (name === "height") job.h = v;
    },
    onEvent(id, info) {
      if (!job) return;
      if (id === mpv.EVENT.END_FILE) {
        const img = path.join(tmp, "00000001.jpg"), done = job;
        job = null;
        let thumb = false;
        try { if (fs.statSync(img).size > 0) { fs.renameSync(img, done.out); thumb = true; } } catch {}
        reply({ path: done.path, ok: !info?.error || thumb || done.dur > 0, dur: done.dur || 0, w: done.w || 0, h: done.h || 0, thumb });
      }
    }
  });
  if (!player) throw new Error("libmpv is missing");
}

process.parentPort.on("message", ({ data }) => {
  try {
    if (!player) start(data.dir);
    try { fs.rmSync(path.join(tmp, "00000001.jpg"), { force: true }); } catch {}
    job = { path: data.path, out: data.out };
    player.set("start", data.start != null ? String(data.start) : "10%");
    player.set("vf", `scale=w=${data.width || 480}:h=-2`);
    if (player.command("loadfile", data.path) < 0) { job = null; reply({ path: data.path, ok: false }); }
  } catch (e) { reply({ path: data.path, ok: false, error: e.message }); }
});
