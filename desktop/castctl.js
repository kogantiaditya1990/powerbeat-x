"use strict";
// Casting from the video player: picks how the TV gets the video (as it is, or converted), drives the TV from the
// player's own controls, and hands back to the PC where the TV stopped.
const { app } = require("electron");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const cast = require("./cast");
const { Converter, clean } = require("./castconv");
const net = require("./net");
const ytdl = require("./ytdl");

// What Google's media player on a TV plays as it is.
const DIRECT_FORMAT = /(^|,)(mov|mp4|m4a|3gp|webm)(,|$)/;
const DIRECT_VIDEO = { mp4: ["h264"], webm: ["vp8", "vp9", "h264"] };
const DIRECT_AUDIO = ["aac", "mp3", "opus", "vorbis"];
const LINK_DIRECT = /\.(mp4|m4v|webm|m3u8|mpd)(\?|#|$)/i;
const typeOf = (u) => (/\.m3u8(\?|#|$)/i.test(u) ? "application/x-mpegURL" : /\.mpd(\?|#|$)/i.test(u) ? "application/dash+xml" : /\.webm(\?|#|$)/i.test(u) ? "video/webm" : "video/mp4");

// h: { player, cur, st, send, note, prefs, setPrefs, savePos, liveNow }
function createCaster(h) {
  // follow: the TV the next video goes to, set once a cast is under way; starting: a cast being set up.
  let dev = null, tv = null, conv = null, found = [], follow = null, starting = false, poll = 0, gen = 0, wanted = null, lastTv = {};
  const on = () => !!tv;
  const root = path.join(app.getPath("temp"), "PowerBeat X cast"), tmpDir = () => path.join(root, crypto.randomBytes(6).toString("hex"));
  try { for (const n of fs.readdirSync(root)) clean(path.join(root, n)); } catch {} // left from last time

  async function find() {
    h.send({ castLooking: true });
    try { found = await cast.discover(3000); } catch { found = []; }
    h.send({ castLooking: false, castList: found.map((d) => ({ id: d.id, name: d.name, model: d.model })) });
  }

  // How the current video should go to the TV.
  async function plan(v) {
    const p = h.player, s = h.st;
    const tracks = (() => { try { return JSON.parse(p.get("track-list") || "[]"); } catch { return []; } })();
    const vt = tracks.find((t) => t.type === "video" && t.selected && !t.image), at = tracks.find((t) => t.type === "audio" && t.selected);
    const firstAudio = tracks.find((t) => t.type === "audio");
    const sub = tracks.find((t) => t.type === "sub" && t.selected);
    const dur = s.dur || Number(p.get("duration")) || 0;
    const subText = sub && sub.external && /\.(srt|vtt)$/i.test(sub["external-filename"] || "") ? (() => {
      try { const t = fs.readFileSync(sub["external-filename"], "utf8"); return /\.vtt$/i.test(sub["external-filename"]) ? t : cast.srtToVtt(t); } catch { return null; }
    })() : null;
    if (net.isUrl(v.path)) {
      if (ytdl.isPage(v.path)) {
        // A video site: the TV gets the site's own MP4 or HLS address, found by yt-dlp.
        if (!ytdl.have()) throw new Error("Get yt-dlp first: this link is a web page.");
        const url = await new Promise((res) => execFile(ytdl.exe(), ["--no-playlist", "--no-warnings", "-f", "b[ext=mp4][vcodec^=avc1][acodec!=none][protocol^=http]/b[protocol^=m3u8][vcodec^=avc1]/b[ext=mp4][acodec!=none]", "-g", "--", v.path], { windowsHide: true, timeout: 60000 }, (e, so) => res(e ? null : String(so).trim().split(/\r?\n/)[0])));
        if (url) return { url, type: typeOf(url), live: !!s.live, title: s.title };
        // Picture and sound come separately (as on YouTube now): this PC joins and converts them.
        if (s.live || !(dur > 0)) throw new Error("The site didn't give a video the TV can play.");
        return { convert: true, src: v.path, dur, vt, at: null, sub: null, title: s.title };
      }
      if (LINK_DIRECT.test(v.path) || s.live) return { url: v.path, type: typeOf(v.path), live: !!s.live, title: s.title };
      return { convert: true, src: v.path, dur, vt, at, sub: null, title: s.title };
    }
    const fmt = String(p.get("file-format") || ""), ext = path.extname(v.path).toLowerCase();
    const kind = ext === ".webm" ? "webm" : DIRECT_FORMAT.test(fmt) && [".mp4", ".m4v", ".mov", ".m4a"].includes(ext) ? "mp4" : null;
    const vOk = !vt || (kind && DIRECT_VIDEO[kind].includes(vt.codec) && !/10|4:2:2|4:4:4/.test(vt["codec-profile"] || "") && (vt["demux-h"] || 0) <= 1080);
    const aOk = !at || (DIRECT_AUDIO.includes(at.codec) && (!firstAudio || at.id === firstAudio.id) && (at["demux-channel-count"] || 2) <= 2);
    const subOk = !sub || subText != null;
    if (kind && vOk && aOk && subOk && !s.audioOnly) return { file: v.path, type: cast.TYPES[ext] || "video/mp4", vtt: subText, title: s.title };
    return { convert: true, src: v.path, dur, vt, at, sub, subFiles: tracks.filter((t) => t.type === "sub" && t.external && t["external-filename"]).map((t) => t["external-filename"]), title: s.title };
  }

  async function start(id) {
    const d = found.find((x) => x.id === id) || (follow && follow.id === id ? follow : null);
    const v = h.cur();
    if (!d || !v) return;
    const my = ++gen;
    starting = true; // from here the PC's own time and pause are not shown
    await stopTv(false);
    if (my !== gen) return;
    const at = h.st.time || 0;
    wanted = null;
    h.player.set("pause", "yes");
    h.send({ cast: { name: d.name, phase: "connecting" } });
    try {
      const tvNow = new cast.Device(d);
      tvNow.on("status", (x) => { if (tv === tvNow) status(x); });
      tvNow.on("close", (why) => { if (tv === tvNow) { tv = null; ended(why === "stopped" ? null : "The TV stopped casting."); } });
      await tvNow.connect();
      if (my !== gen) return tvNow.end("stopped");
      tv = tvNow; dev = d;
      const via = tvNow.sock.localAddress.replace(/^::ffff:/, "");
      const pl = await plan(v);
      if (my !== gen) return;
      let url, subs = null, start = at;
      if (pl.convert) {
        h.send({ cast: { name: d.name, phase: "converting" } });
        conv = new Converter({
          src: pl.src, dur: pl.dur, fps: pl.vt && (pl.vt["demux-fps"] || 0), height: pl.vt && (pl.vt["demux-h"] || 0),
          aid: pl.at ? String(pl.at.id) : "no", sid: pl.sub ? String(pl.sub.id) : "no", subFiles: pl.subFiles, dir: tmpDir(),
          enc: h.prefs().castEnc, ytdl: net.isUrl(pl.src) && ytdl.isPage(pl.src) ? h.ytdlOptions() : null,
          onEncoder: (e) => { if (h.prefs().castEnc !== e) h.setPrefs({ castEnc: e }); },
          onError: (m) => { stop(); h.note(m); }
        });
        conv.start(Math.floor(at / 4));
        ({ url } = await cast.share({ conv, allow: d.host, via }));
      } else if (pl.file) {
        ({ url, subs } = await cast.share({ file: pl.file, vtt: pl.vtt, allow: d.host, via }));
      } else { url = pl.url; if (pl.live) start = 0; }
      if (my !== gen) return;
      await tv.load({ url, type: pl.convert ? "application/x-mpegURL" : pl.type, title: pl.title || v.name, start, live: !!pl.live, subs });
      if (my !== gen) return;
      follow = d; starting = false;
      h.send({ cast: { name: d.name, phase: "playing", conv: !!pl.convert, live: !!pl.live } });
      clearInterval(poll);
      poll = setInterval(() => { if (tv) tv.media_("GET_STATUS"); }, 1000);
      h.keepAwake(true); // the PC sends the video, so it mustn't sleep
    } catch (e) {
      if (my !== gen) return;
      gen++; follow = null; starting = false;
      await stopTv(true);
      h.send({ cast: null });
      h.note(e.message || "Casting didn't work.");
    }
  }
  function status(x) {
    if (x.error) { h.note("The TV couldn't play this video."); return stop(); }
    if (x.idle && x.reason === "stopped") { tv && tv.end("stopped"); return; }
    if (x.state) {
      lastTv = x;
      const s = { pause: x.state === "PAUSED", buffering: x.state === "BUFFERING", ready: true };
      if (x.time != null && !(wanted != null && Math.abs(x.time - wanted) > 2 && Date.now() - wantedAt < 4000)) s.time = x.time;
      if (x.dur > 0 && !conv) s.dur = x.dur;
      h.send(s);
      if (x.state === "IDLE" && x.idleReason === "FINISHED") return finished();
      if (x.state === "IDLE" && x.idleReason === "ERROR") { h.note("The TV couldn't play this video."); return stop(); }
    }
    if (x.volume != null) h.send({ castVol: Math.round(x.volume * 100), castMute: !!x.muted });
  }
  let wantedAt = 0;
  // The TV played to the end: the player goes on as it would on the PC (the next video goes to the TV too).
  function finished() {
    const keep = follow, my = gen;
    if (!keep) return;
    stopTv(true).then(() => {
      if (my !== gen) return; // stopped or closed meanwhile
      if (h.prefs().loop === "one") { h.send({ time: 0 }); return start(keep.id); }
      h.send({ cast: null, time: h.st.dur }); h.ended();
      if (h.st.ended) follow = null; // nothing next: the PC has the player again
    });
  }
  // The connection ended by itself.
  function ended(msg) {
    gen++; starting = false;
    clearInterval(poll);
    if (conv) { conv.end(); conv = null; }
    cast.unshare();
    follow = null;
    h.send({ cast: null });
    handBack();
    if (msg) h.note(msg);
  }
  // Back on the PC, at the TV's place.
  function handBack() {
    const t = h.st.time || 0;
    if (h.player && t > 0 && !h.st.live) h.player.command("seek", String(t), "absolute");
    h.savePos();
  }
  async function stopTv(quiet) {
    clearInterval(poll);
    const t = tv; tv = null;
    if (t) { t.stop(); await new Promise((r) => setTimeout(r, 350)); }
    if (conv) { conv.end(); conv = null; }
    cast.unshare();
    h.keepAwake(false);
    if (!quiet && t) h.send({ cast: null });
  }
  // The user stops casting: the PC takes over, paused.
  function stop() { gen++; follow = null; starting = false; stopTv(false).then(handBack); }

  // The player's controls while casting.
  const ROUTE = {
    toggle: () => { if (!tv) return; if (lastTv.state === "PAUSED") tv.play(); else tv.pause(); },
    seek: (s) => DO_seekTo((h.st.time || 0) + (+s || 0)),
    seekTo: (t) => DO_seekTo(+t || 0),
    seekFrac: (f) => { if (h.st.dur > 0) DO_seekTo(h.st.dur * Math.min(1, Math.max(0, +f))); },
    volume: (d) => { if (tv) tv.volume(((h.st.castVol ?? 50) + (+d || 0)) / 100); },
    setVolume: (v) => { if (tv) tv.volume(Math.min(100, +v) / 100); },
    mute: () => { if (tv) tv.mute(!h.st.castMute); },
  };
  function DO_seekTo(t) {
    if (!tv || h.st.live) return;
    t = Math.max(0, Math.min(t, (h.st.dur || t + 1) - 1));
    wanted = t; wantedAt = Date.now();
    h.send({ time: t });
    tv.seek(t);
  }
  const routes = (name) => on() && name in ROUTE;
  const run = (name, ...a) => ROUTE[name](...a);
  // A new video in the player: it goes to the same TV.
  function loaded() { if (follow && !starting) { h.player.set("pause", "yes"); start(follow.id); } }
  function close() { gen++; follow = null; starting = false; stopTv(true); h.send({ cast: null }); }

  return { find, start, stop, routes, run, loaded, close, on, following: () => !!follow || starting, shutdown: () => { close(); cast.stopServer(); } };
}
module.exports = { createCaster };
