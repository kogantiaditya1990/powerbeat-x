"use strict";
// Subtitles from speech, made on this PC with whisper.cpp (MIT). Neither the program nor its speech models are in the
// installer: both are downloaded when the user first asks, the program from whisper.cpp's GitHub releases and the
// models from its page on Hugging Face, where each model's SHA-256 is published and checked.
// The steps: the video's sound is written as a 16 kHz WAV (audio-extract.js), Whisper writes an .srt from it, and the
// video player adds it. The .srt is kept next to the video (or in the app's own folder when that isn't possible).
const { app, utilityProcess } = require("electron");
const path = require("path");
const fs = require("fs");
const fsp = require("fs/promises");
const os = require("os");
const crypto = require("crypto");
const { spawn, execFile } = require("child_process");

const REPO = process.env.POWERBEAT_WHISPER_REPO || "https://github.com/ggml-org/whisper.cpp/releases";
const HF = process.env.POWERBEAT_WHISPER_HF || "https://huggingface.co/ggerganov/whisper.cpp";
const MODELS = { tiny: { label: "Fast", mb: 75 }, base: { label: "Good", mb: 142 }, small: { label: "Best", mb: 466 } };
const dir = () => path.join(app.getPath("userData"), "tools", "whisper");
const infoFile = () => path.join(dir(), "whisper.json");
const info = () => { try { return JSON.parse(fs.readFileSync(infoFile(), "utf8")); } catch { return {}; } };
const modelFile = (m) => path.join(dir(), `ggml-${m}.bin`);
// The tests use a stand-in program (a .js file run by Electron's own Node).
const cli = () => process.env.POWERBEAT_WHISPER_CLI || (info().cli ? path.join(dir(), info().cli) : "");
const have = () => { const c = cli(); return !!c && fs.existsSync(c); };

function state() {
  return { tool: have(), models: Object.fromEntries(Object.entries(MODELS).map(([k, v]) => [k, { ...v, have: fs.existsSync(modelFile(k)) }])), busy: !!job };
}

async function latest() {
  const r = await fetch(REPO + "/latest", { redirect: "manual", signal: AbortSignal.timeout(15000) });
  const m = /\/tag\/([\w.-]+)$/.exec(r.headers.get("location") || "");
  if (!m) throw new Error("GitHub didn't say which version of Whisper is the newest.");
  return m[1];
}
// Streams a download to a file, at most `max` bytes, hashing it on the way. Resolves to its SHA-256.
async function downloadTo(url, file, max, onBytes, signal) {
  const r = await fetch(url, { redirect: "follow", signal });
  if (!r.ok) throw new Error("The download failed (HTTP " + r.status + ").");
  const total = +r.headers.get("content-length") || 0;
  if (total > max) throw new Error("The download is bigger than expected.");
  const hash = crypto.createHash("sha256"), out = fs.createWriteStream(file);
  let got = 0;
  try {
    for await (const c of r.body) {
      got += c.length;
      if (got > max) throw new Error("The download is bigger than expected.");
      hash.update(c);
      if (!out.write(c)) await new Promise((res) => out.once("drain", res));
      if (onBytes) onBytes(got, total);
    }
  } finally { await new Promise((res) => out.end(res)); }
  return hash.digest("hex");
}
const run = (exe, args, opt = {}) => new Promise((res, rej) => execFile(exe, args, { windowsHide: true, timeout: 120000, ...opt }, (e, so, se) => (e ? rej(e) : res(String(so) + String(se)))));
// The program: the Windows build in a zip, unpacked with Windows' own tar.
async function installTool(onProgress, signal) {
  const tag = await latest(), folder = "whisper-" + tag.replace(/[^\w.-]/g, "");
  await fsp.mkdir(dir(), { recursive: true });
  const zip = path.join(dir(), folder + ".zip.tmp");
  await downloadTo(`${REPO}/download/${tag}/whisper-bin-x64.zip`, zip, 200e6, (g, t) => onProgress && t && onProgress(g / t), signal);
  const to = path.join(dir(), folder);
  await fsp.rm(to, { recursive: true, force: true });
  await fsp.mkdir(to, { recursive: true });
  await run(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe"), ["-xf", zip, "-C", to]);
  await fsp.rm(zip, { force: true });
  const found = (await fsp.readdir(to, { recursive: true })).find((f) => /(^|[\\/])whisper-cli\.exe$/i.test(f));
  if (!found) throw new Error("The Whisper download has no whisper-cli.exe in it.");
  const exe = path.join(to, found);
  // Run once now: the virus scan checks a new program on its first start, and one it blocks is caught here.
  const out = await run(exe, ["--help"]).catch((e) => String(e.stdout || "") + String(e.stderr || ""));
  if (!/usage|whisper/i.test(out)) throw new Error("Whisper didn't start. Your antivirus may have stopped it.");
  fs.writeFileSync(infoFile(), JSON.stringify({ tag, cli: path.join(folder, found) }));
}
// A model, checked against the SHA-256 Hugging Face publishes for it.
async function installModel(m, onProgress, signal) {
  const list = await (await fetch(`${HF.replace("huggingface.co/", "huggingface.co/api/models/")}/tree/main`, { signal: AbortSignal.timeout(20000) })).json();
  const entry = (Array.isArray(list) ? list : []).find((e) => e.path === `ggml-${m}.bin`);
  const want = entry && entry.lfs && entry.lfs.oid;
  if (!/^[0-9a-f]{64}$/.test(want || "")) throw new Error("Hugging Face didn't give the model's checksum.");
  await fsp.mkdir(dir(), { recursive: true });
  const tmp = modelFile(m) + ".tmp";
  const got = await downloadTo(`${HF}/resolve/main/ggml-${m}.bin`, tmp, MODELS[m].mb * 1.2e6, (g, t) => onProgress && t && onProgress(g / t), signal);
  if (got !== want) { await fsp.rm(tmp, { force: true }); throw new Error("The model didn't match its checksum, so it wasn't kept."); }
  await fsp.rename(tmp, modelFile(m));
}

// Writes the video's sound to a WAV (audio-extract.js).
function extract(video, out, onProgress, signal) {
  return new Promise((resolve, reject) => {
    const p = utilityProcess.fork(path.join(__dirname, "audio-extract.js"), [], { serviceName: "PowerBeat X sound for subtitles" });
    const stop = () => { try { p.kill(); } catch {} };
    signal.addEventListener("abort", () => { stop(); reject(new Error("Stopped")); }, { once: true });
    p.on("message", (m) => {
      if (m.progress != null) onProgress(m.progress);
      else if (m.done) { stop(); resolve(); }
      else if (m.error) { stop(); reject(new Error(m.error)); }
    });
    p.on("exit", () => reject(new Error("The video's sound couldn't be read.")));
    p.postMessage({ path: video, out });
  });
}
// Runs Whisper on the WAV and resolves to the .srt it wrote.
function transcribe(wav, { model, lang, english }, onProgress, signal) {
  const base = wav.replace(/\.wav$/i, "");
  const args = ["-m", modelFile(model), "-f", wav, "-osrt", "-of", base, "-l", lang || "auto", "-t", String(Math.max(1, Math.min(8, os.cpus().length - 1))), "-pp", ...(english ? ["-tr"] : [])];
  const exe = cli(), js = /\.js$/i.test(exe);
  return new Promise((resolve, reject) => {
    const p = spawn(js ? process.execPath : exe, js ? [exe, ...args] : args, { windowsHide: true, env: js ? { ...process.env, ELECTRON_RUN_AS_NODE: "1" } : process.env });
    signal.addEventListener("abort", () => { try { p.kill(); } catch {} reject(new Error("Stopped")); }, { once: true });
    let tail = "";
    const read = (c) => { const s = String(c); tail = (tail + s).slice(-2000); for (const m of s.matchAll(/progress\s*=\s*(\d+)%/g)) onProgress(+m[1] / 100); };
    p.stdout.on("data", read); p.stderr.on("data", read);
    p.on("error", () => reject(new Error("Whisper didn't start. Your antivirus may have stopped it.")));
    p.on("close", (code) => {
      if (signal.aborted) return;
      if (code === 0 && fs.existsSync(base + ".srt")) resolve(base + ".srt");
      else reject(new Error(/failed to (load|initialize)|invalid model/i.test(tail) ? "The speech model couldn't be loaded. Download it again." : "Whisper couldn't finish."));
    });
  });
}
// Where the .srt goes: next to a video on this PC, else in the app's subtitles folder. Never over another file.
async function place(srt, video, english) {
  const local = !/^[a-z][\w+.-]*:\/\//i.test(video);
  const name = (local ? path.basename(video) : "video").replace(/\.[^.]+$/, "").replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").slice(0, 120) + (english ? ".en" : "") + ".whisper";
  const dirs = [...(local ? [path.dirname(video)] : []), path.join(app.getPath("userData"), "subtitles")];
  for (const d of dirs) {
    try {
      await fsp.mkdir(d, { recursive: true });
      for (let i = 0; i < 100; i++) {
        const to = path.join(d, name + (i ? "-" + (i + 1) : "") + ".srt");
        if (fs.existsSync(to)) continue;
        await fsp.copyFile(srt, to, fs.constants.COPYFILE_EXCL);
        return to;
      }
    } catch {}
  }
  throw new Error("The subtitles couldn't be saved.");
}

let job = null;
// opt: { model, lang, english }. tell({ phase, progress }) while it works. Resolves to the .srt's path.
function make(video, opt, tell) {
  if (job) return Promise.reject(new Error("Already making subtitles."));
  const model = MODELS[opt.model] ? opt.model : "base", ctl = new AbortController(), signal = ctl.signal;
  const lang = /^(auto|[a-z]{2,3})$/.test(opt.lang || "") ? opt.lang : "auto";
  const work = path.join(os.tmpdir(), "powerbeat-whisper-" + process.pid + "-" + Date.now().toString(36));
  const p = (async () => {
    if (!have()) { tell({ phase: "tool", progress: 0 }); await installTool((x) => tell({ phase: "tool", progress: x }), signal); }
    if (!fs.existsSync(modelFile(model))) { tell({ phase: "model", progress: 0 }); await installModel(model, (x) => tell({ phase: "model", progress: x }), signal); }
    await fsp.mkdir(work, { recursive: true });
    const wav = path.join(work, "sound.wav");
    tell({ phase: "sound", progress: 0 });
    await extract(video, wav, (x) => tell({ phase: "sound", progress: x }), signal);
    tell({ phase: "listen", progress: 0 });
    const srt = await transcribe(wav, { model, lang, english: !!opt.english }, (x) => tell({ phase: "listen", progress: x }), signal);
    return place(srt, video, !!opt.english);
  })().finally(() => { job = null; fsp.rm(work, { recursive: true, force: true }).catch(() => {}); });
  job = { ctl, p };
  return p;
}
const stop = () => { if (job) job.ctl.abort(); };

module.exports = { state, make, stop, MODELS, _place: place };
