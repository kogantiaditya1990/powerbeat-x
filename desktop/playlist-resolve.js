// Finds the songs that a playlist names, also when it was made on another PC or a phone.
const path = require("path");
const { toLocation, slashes } = require("./playlist-formats");
const win = path.win32;

const AUDIO = /\.(mp3|m4a|aac|flac|ogg|oga|opus|wav|webm|mp4|weba)$/i;
const fold = (p) => slashes(p).normalize("NFC").toLowerCase();
const parts = (p) => fold(p).split("/").filter((s) => s && s !== "." && s !== "..");
const share = (p) => /^\/\/[^/]+\/[^/]+/.exec(fold(p))?.[0] || null;

// library: [{ path, duration }]. exists(file): is there a file at this place?
function createResolver({ dir, library, exists }) {
  const byPath = new Map(), byName = new Map();
  for (const t of library) {
    byPath.set(fold(t.path), t);
    const p = parts(t.path), name = p[p.length - 1];
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push({ t, p });
  }
  const home = share(dir);
  // A path on a network computer is only tried when the playlist is there too: opening one tells that computer who you are.
  const probe = async (p) => {
    if (!AUDIO.test(p) || (slashes(p).startsWith("//") && share(p) !== home)) return null;
    const known = byPath.get(fold(p));
    if (known) return { path: known.path, inLibrary: true };
    return (await exists(p)) ? { path: slashes(p), inLibrary: false } : null;
  };

  // The song whose path has the most folders in common with the entry, counted back from the file name.
  function search(want, duration) {
    const c = byName.get(want[want.length - 1]);
    if (!c) return null;
    let best = [], most = 0;
    for (const x of c) {
      let k = 0;
      while (k < x.p.length && k < want.length && x.p[x.p.length - 1 - k] === want[want.length - 1 - k]) k++;
      if (k > most) { most = k; best = [x]; } else if (k === most) best.push(x);
    }
    if (best.length > 1 && duration) {
      const near = best.filter((x) => x.t.duration && Math.abs(x.t.duration - duration) <= 2);
      if (near.length) return near[0].t;
    }
    // The same file name in several unrelated folders: don't guess.
    return best.length > 1 && most === 1 && want.length > 1 ? null : best[0].t;
  }

  // One entry: { status: "matched" | "name" | "stream" | "missing", path or url, title, artist, album, duration }.
  return async function resolve(e) {
    const meta = { title: e.title, artist: e.artist, album: e.album, duration: e.duration };
    const at = toLocation(e.loc);
    if (at.kind === "url") return { status: "stream", url: at.url, ...meta };
    if (at.kind === "other") return { status: "missing", path: at.url, ...meta };
    const tries = [at.path, ...(at.alt ? [at.alt] : [])];
    const drive = (p) => /^[a-z]:\//i.test(p), rooted = (p) => p.startsWith("/") || drive(p);
    for (const p of tries) {
      // As written: a full Windows path, or a path from the playlist's folder.
      const hit = !rooted(p) ? await probe(win.join(dir, p)) : drive(p) || p.startsWith("//") ? await probe(p) : null;
      if (hit) return { status: "matched", ...hit, ...meta };
    }
    for (const p of tries) {
      if (!rooted(p)) continue;
      // From another device: the end of the path, looked for next to the playlist, longest first.
      const seg = slashes(p).split("/").filter(Boolean).slice(1);
      for (let k = Math.min(seg.length, 8); k > 0; k--) {
        const tail = seg.slice(-k);
        if (tail.includes("..")) continue;
        const hit = await probe(win.join(dir, ...tail));
        if (hit) return { status: "matched", ...hit, ...meta };
      }
    }
    for (const p of tries) {
      const t = search(parts(p), e.duration);
      if (t) return { status: "name", path: t.path, inLibrary: true, ...meta };
    }
    // Kept with the place it should be, so it plays again once the file is there.
    const lost = at.alt || at.path;
    return { status: "missing", path: rooted(lost) ? lost : slashes(win.join(dir, lost)), ...meta };
  };
}

module.exports = { createResolver };
