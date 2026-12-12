// Reads song tags away from the window, so big covers never freeze it. index.html runs a few of these side by side.
self.window = self; // jsmediatags looks for it
self.Buffer = class { static isBuffer(x) { return x instanceof Uint8Array; } }; // lets it read plain bytes
importScripts("../vendor/jsmediatags.min.js");

// Only what the app shows. The rest of a tag can be many megabytes.
const SIMPLE = ["title", "artist", "album", "genre", "year", "track"];
const FRAMES = ["TDRC", "TYER", "©day", "TPE2", "aART", "ALBUMARTIST", "albumartist", "TCOM", "©wrt", "COMPOSER", "composer"];
function pick(tags) {
  const out = {};
  for (const k of SIMPLE) if (tags[k] != null) out[k] = String(tags[k]);
  for (const k of FRAMES) {
    const f = tags[k], v = f != null && typeof f === "object" && "data" in f ? f.data : f;
    if (v != null) out[k] = String(v);
  }
  const l = tags.lyrics;
  if (l) out.lyrics = typeof l === "string" ? l : String(l.lyrics || "");
  const p = tags.picture;
  if (p && p.data) out.picture = { format: p.format, data: new Uint8Array(p.data) };
  return out;
}
// jsmediatags can also fail later, outside the try below. Answer then too, instead of taking the whole worker down.
const open = new Set();
self.addEventListener("error", (e) => { if (open.size) e.preventDefault(); for (const send of [...open]) send({}); });
self.onmessage = ({ data: { id, bytes } }) => {
  let sent = false;
  const send = (tags) => {
    if (sent) return;
    sent = true;
    open.delete(send);
    let out = {};
    try { out = pick(tags); } catch {}
    self.postMessage({ id, tags: out }, out.picture ? [out.picture.data.buffer] : []);
  };
  open.add(send);
  setTimeout(() => send({}), 5000); // jsmediatags does not always answer for damaged tags
  try { jsmediatags.read(bytes, { onSuccess: (r) => send(r.tags || {}), onError: () => send({}) }); } catch (e) { console.warn("Tags not read:", String(e.message).slice(0, 200)); send({}); }
};
