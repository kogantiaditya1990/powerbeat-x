// Runs in its own process (Electron's utilityProcess): writes a video's sound as a 16 kHz mono WAV file, which is what
// Whisper listens to (whisper.js). libmpv decodes it as fast as it can, with no picture and no speakers.
// Messages in: { path, out }. Out: { progress: 0…1 } while it works, then { done: true } or { error }.
const fs = require("fs");
const mpv = require("./mpv");

let player = null, job = null;
const reply = (m) => process.parentPort.postMessage(m);

function start() {
  player = mpv.createPlayer({
    options: {
      ao: "pcm", "ao-pcm-waveheader": "yes", "audio-samplerate": 16000, "audio-channels": "mono", "audio-format": "s16",
      vid: "no", sid: "no", vo: "null", idle: "yes", "load-scripts": "no", config: "no", "input-default-bindings": "no",
      "audio-display": "no", "hr-seek": "no", volume: 100, "replaygain": "no",
    },
    observe: { "time-pos": "DOUBLE", duration: "DOUBLE" },
    onProp(name, v) {
      if (!job) return;
      if (name === "duration" && v > 0) job.dur = v;
      else if (name === "time-pos" && job.dur > 0 && v >= 0) {
        const p = Math.min(1, v / job.dur);
        if (p - job.sent >= 0.01) { job.sent = p; reply({ progress: p }); }
      }
    },
    onEvent(id, info) {
      if (!job || id !== mpv.EVENT.END_FILE) return;
      const done = job; job = null;
      let size = 0; try { size = fs.statSync(done.out).size; } catch {}
      if (size > 44 + 16000) reply({ done: true }); // more than the header and half a second of sound
      else reply({ error: info?.error && !/no audio or video/i.test(info.error) ? "This video can't be read." : "This video has no sound to listen to." }); // "no audio or video data played": it opened, but there is nothing to hear
    },
  });
  if (!player) throw new Error("libmpv is missing");
}

process.parentPort.on("message", ({ data }) => {
  try {
    if (!player) start();
    job = { path: data.path, out: data.out, dur: 0, sent: 0 };
    player.set("ao-pcm-file", data.out);
    if (player.command("loadfile", data.path) < 0) { job = null; reply({ error: "This video can't be read." }); }
  } catch (e) { reply({ error: e.message }); }
});
