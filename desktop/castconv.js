"use strict";
// Converts a video for the TV while it plays: H.264 picture and AAC sound in 4-second HLS pieces, faster than real
// time, with the graphics card's encoder (NVIDIA, Intel or AMD) or else Windows' own. The TV gets the whole list of
// pieces from the start, so it can jump anywhere; a piece far ahead of the conversion starts it again from there.
const fs = require("fs");
const path = require("path");
const mpv = require("./mpv");

const SEG = 4;
const ENCODERS = ["h264_nvenc", "h264_qsv", "h264_amf", "h264_mf"];
const encOpts = (enc, g) => ({
  h264_nvenc: `b=8M,maxrate=10M,bufsize=16M,g=${g},no-scenecut=1,preset=p4,profile=high`,
  h264_qsv: `b=8M,maxrate=10M,g=${g},profile=high`,
  h264_amf: `b=8M,g=${g},profile=high`,
  h264_mf: `b=8M,g=${g}`
})[enc];

class Converter {
  // src: file or link; dur: its length; fps/height: its picture; aid/sid: tracks to use (sid is burned in);
  // subFiles: subtitle files beside it; dir: an empty folder of its own; enc: the encoder that worked last time.
  constructor({ src, dur, fps, height, aid, sid, subFiles, dir, enc, ytdl, onEncoder, onError }) {
    Object.assign(this, { src, dur, aid, sid, subFiles: subFiles || [], dir, ytdl, onEncoder, onError });
    this.fps = Math.min(60, Math.max(24, Math.round(fps || 30) || 30));
    this.height = height;
    this.encoders = enc && ENCODERS.includes(enc) ? [enc, ...ENCODERS.filter((e) => e !== enc)] : ENCODERS.slice();
    this.count = Math.max(1, Math.ceil(dur / SEG - 0.001));
    this.run = null; // { from, player, done, failed }
    this.gen = 0;
    fs.mkdirSync(dir, { recursive: true });
  }
  playlist() {
    let s = `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:${SEG}\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-MEDIA-SEQUENCE:0\n`;
    for (let i = 0; i < this.count; i++) s += `#EXTINF:${(i < this.count - 1 ? SEG : Math.max(0.1, this.dur - SEG * i)).toFixed(3)},\nseg${i}.ts\n`;
    return s + "#EXT-X-ENDLIST\n";
  }
  file(i) { return path.join(this.dir, `seg${i}.ts`); }
  ready(i) { return fs.existsSync(this.file(i)); }
  // The furthest piece of the running conversion that is done.
  reach() { const r = this.run; if (!r) return -1; let i = r.from; while (i < this.count && this.ready(i)) i++; return i - 1; }
  // Starts converting at piece i (the pieces from there on are made again).
  start(i, tryEnc = 0) {
    if (this.stopped) return; // a late request from the TV
    this.stop();
    const gen = ++this.gen, enc = this.encoders[tryEnc];
    if (!enc) { if (this.onError) this.onError("This PC couldn't convert the video for the TV."); return; }
    for (let j = i; j < this.count; j++) try { fs.rmSync(this.file(j), { force: true }); } catch {}
    const run = { from: i, enc, done: false, failed: false, made: false };
    const vf = [`fps=${this.fps}`, ...(this.height > 1080 ? ["scale=-2:1080"] : []), "format=nv12"].join(",");
    const options = {
      o: path.join(this.dir, "seg.m3u8"), of: "hls",
      ofopts: `hls_time=${SEG},hls_list_size=0,start_number=${i},output_ts_offset=${i * SEG},hls_flags=temp_file`,
      ovc: enc, ovcopts: encOpts(enc, this.fps * SEG), oac: "aac", oacopts: "b=192k", "audio-channels": "stereo",
      vf: `lavfi=[${vf}]`, start: String(i * SEG), aid: this.aid || "auto", sid: this.sid || "no",
      "sub-files": this.subFiles.join(";"), "load-scripts": "no", config: "no", terminal: "no", "msg-level": "all=error",
      "network-timeout": "20", ytdl: this.ytdl ? "yes" : "no", ...(this.ytdl || {})
    };
    if (!this.subFiles.length) delete options["sub-files"];
    let player;
    try {
      player = mpv.createPlayer({
        options,
        onEvent: (id, info) => {
          if (gen !== this.gen || id !== mpv.EVENT.END_FILE) return;
          run.made = run.made || this.ready(i);
          if (info && info.error && !run.made) { run.failed = true; this.start(i, tryEnc + 1); return; } // that encoder can't: the next
          run.done = true;
        }
      });
    } catch { player = null; }
    if (!player) { this.start(i, tryEnc + 1); return; }
    run.player = player;
    player.command("loadfile", this.src);
    this.run = run;
    // Once the first piece is out, this encoder works on this PC: remembered for next time.
    const watch = setInterval(() => {
      if (gen !== this.gen) return clearInterval(watch);
      if (this.ready(i)) { clearInterval(watch); run.made = true; if (this.onEncoder) this.onEncoder(enc); }
    }, 200);
  }
  // Waits for piece i; starts converting from it if the conversion isn't heading there.
  async segment(i) {
    if (this.stopped || !(i >= 0 && i < this.count)) return null;
    if (this.ready(i)) return this.file(i); // a restart deletes the pieces it makes again, so what is there is good
    const r = this.run;
    if (!r || i < r.from || i > this.reach() + 3) this.start(i);
    const t0 = Date.now();
    while (Date.now() - t0 < 90000) {
      if (this.ready(i)) return this.file(i);
      if (this.stopped) return null;
      if (this.run && this.run.done && !this.ready(i)) return null;
      await new Promise((res) => setTimeout(res, 120));
    }
    return null;
  }
  stop() {
    this.gen++;
    const p = this.run && this.run.player;
    this.run = null;
    if (!p) return Promise.resolve();
    p.destroy();
    return Promise.race([p.gone(), new Promise((r) => setTimeout(r, 15000))]);
  }
  end() {
    this.stopped = true;
    this.stop().then(() => clean(this.dir)); // once the converter has closed its files: it would make the folder again
  }
}
// The converter may still be finishing a piece: tried again a few times.
function clean(dir, tries = 0) {
  setTimeout(() => fs.rm(dir, { recursive: true, force: true }, () => { if (fs.existsSync(dir) && tries < 5) clean(dir, tries + 1); }), [200, 2000, 5000, 15000, 60000, 120000][tries]);
}
module.exports = { Converter, SEG, ENCODERS, clean };
