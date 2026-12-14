// Import and export of single playlists, in the page. The files are read and written by playlist-files.js.
// Loaded before the page's own script, so everything here is only used once that script has run.

// Entries of a playlist that are not library songs live in pl.extra[key]: streams ({ url }) and songs that
// were missing when the playlist was imported ({ path, missing }). A missing song that is added to the
// library later has the same key, so it plays without anything else to do.
const streamTracks = new Map();
function streamTrack(key, e) {
  let t = streamTracks.get(key);
  if (!t) {
    let name = e.url;
    try { const u = new URL(e.url); name = decodeURIComponent(u.pathname.split("/").filter(Boolean).pop() || "") || u.host; } catch {}
    t = { id: nextId++, key, root: null, stream: true, url: e.url, path: e.url, dir: "Streams", size: 0, mtime: 0, cover: null, art: null, lyrics: "", track: 0, loud: null,
      title: e.title || name, artist: e.artist || "Stream", albumArtist: "", album: e.album || "Internet stream", genre: "Unknown genre", composer: "Unknown composer", year: "Unknown year", duration: e.duration || 0 };
    streamTracks.set(key, t);
    S.byId.set(t.id, t);
  }
  return t;
}
function addStreams(map) {
  for (const pl of S.playlists) for (const k of pl.keys) { const e = pl.extra?.[k]; if (e?.url && !map.has(k)) map.set(k, streamTrack(k, e)); }
  return map;
}
// A stream put into another playlist takes its address along.
function keepStreams(pl, tracks) {
  for (const t of tracks) if (t.stream) (pl.extra ||= {})[t.key] = { url: t.url, title: t.title, artist: t.artist, album: t.album, duration: t.duration };
}
const lostKeys = (pl, map) => pl.keys.filter((k) => !map.has(k) && pl.extra?.[k]?.missing);

// For the line under the playlist's name: songs of it that can't be played now.
function playlistNote(pl, list) {
  const lost = lostKeys(pl, tracksByKey()).length, away = pl.keys.length - list.length - lost;
  return (away > 0 ? ` · ${away} not loaded` : "") + (lost ? ` · ${lost} not found` : "");
}

// The songs that were missing, under the playlist's song list.
function playlistExtras(after, pl) {
  const map = tracksByKey(), lost = lostKeys(pl, map);
  if (!lost.length) return;
  const box = document.createElement("div");
  box.className = "lostlist";
  box.innerHTML = `<h3>Not found on this PC (${lost.length})</h3>` + lost.map((k, i) => {
    const e = pl.extra[k];
    return `<div class="vrow"><div class="grow"><b>${esc(e.title || e.path.split("/").pop())}</b><small title="${esc(e.path)}">${esc(e.path)}</small></div><button class="btn" data-drop="${i}">Remove</button></div>`;
  }).join("");
  box.querySelectorAll("[data-drop]").forEach((b) => b.onclick = () => {
    const k = lost[+b.dataset.drop];
    pl.keys.splice(pl.keys.indexOf(k), 1);
    delete pl.extra[k];
    savePlaylists(); render();
  });
  after.after(box);
}

/* The dialog that both use. go: what OK does; it can throw to keep the dialog open. */
function playlistDialog(title, html, ok, go) {
  $("modalTitle").textContent = title;
  $("modalInput").classList.add("hidden"); $("modalText").classList.add("hidden");
  const B = $("modalBody"), OK = $("modalOk");
  B.classList.remove("hidden"); B.onchange = B.onclick = null; B.innerHTML = html;
  OK.textContent = ok; OK.disabled = false;
  $("modal").classList.remove("hidden"); OK.focus();
  $("modalCancel").onclick = () => { if (!OK.disabled) $("modal").classList.add("hidden"); };
  $("modalForm").onsubmit = async (e) => {
    e.preventDefault();
    if (OK.disabled) return;
    OK.disabled = true; OK.textContent = "Working…";
    try { if ((await go()) !== false) $("modal").classList.add("hidden"); } catch (x) { toast(x.message); }
    OK.disabled = false; OK.textContent = ok;
  };
  return B;
}

/* ---------- Export ---------- */
const PLAYLIST_FORMATS = [["m3u8", "M3U8 (most players and phones)"], ["m3u", "M3U"], ["pls", "PLS"], ["xspf", "XSPF (VLC)"], ["wpl", "WPL (Windows Media Player)"], ["zpl", "ZPL (Zune, Groove)"], ["asx", "ASX (Windows Media)"], ["json", "PowerBeat X (keeps all song details)"]];
function exportTracks(pl, map) {
  return pl.keys.map((k) => {
    const t = map.get(k);
    // A stream's "Stream" and "Internet stream" are only shown in the app, so they are not written.
    if (t) return { path: t.stream ? t.url : t.path, title: t.title, artist: t.stream && t.artist === "Stream" ? "" : t.artist, albumArtist: t.albumArtist, album: t.stream && t.album === "Internet stream" ? "" : t.album, genre: t.genre, composer: t.composer, year: t.year, track: t.track, duration: t.duration };
    const e = pl.extra?.[k], path = e?.url || e?.path || k.slice(0, k.lastIndexOf("|"));
    return { path, title: e?.title || path.split("/").pop(), artist: e?.artist || "", album: e?.album || "", duration: e?.duration || 0 };
  });
}
function exportPlaylists(only) {
  if (!S.playlists.length) { toast("There are no playlists to export yet"); return; }
  const format = store.get("plFormat", "m3u8"), relative = store.get("plRelative", true);
  const boxes = only ? "" : `<div class="plpick">${S.playlists.map((p) => `<label><input type="checkbox" value="${esc(p.id)}"${p.hidden ? "" : " checked"}><span>${esc(p.name)}</span><small>${p.keys.length}${p.hidden ? " · hidden" : ""}</small></label>`).join("")}</div>`;
  const radio = (v, title, text) => `<label class="opt"><input type="radio" name="plpath" value="${v}"${(v === "rel") === relative ? " checked" : ""}><span><b>${title}</b><small>${text}</small></span></label>`;
  const B = playlistDialog(only ? `Export "${only.name}"` : "Export playlists",
    boxes + `<label class="plformat"><span>Format</span><select id="plFormat">${PLAYLIST_FORMATS.map(([v, n]) => `<option value="${v}"${v === format ? " selected" : ""}>${n}</option>`).join("")}</select></label>` +
    radio("rel", "Relative paths", "From the folder of the playlist file. Save it next to your music, and the two can be copied together to a USB drive or phone.") +
    radio("abs", "Full paths", "The place on this PC. Right for another player on this computer.") +
    `<p>Only the list is exported, not the music files.</p>`,
    "Export", async () => {
      const chosen = only ? [only] : [...B.querySelectorAll(".plpick input:checked")].map((x) => S.playlists.find((p) => p.id === x.value)).filter(Boolean);
      if (!chosen.length) { toast("Choose at least one playlist"); return false; }
      const opts = { format: B.querySelector("#plFormat").value, relative: B.querySelector('input[name="plpath"]:checked').value === "rel" };
      store.set("plFormat", opts.format); store.set("plRelative", opts.relative);
      const map = tracksByKey();
      const r = await desktop.playlists("save", opts, chosen.map((p) => ({ name: p.name, tracks: exportTracks(p, map) })));
      if (r.error) throw new Error(r.error);
      if (!r.ok) return false; // the file dialog was closed: stay here
      // A playlist saved into a music folder must not come back as a new one at the next rescan.
      store.set("playlistFiles", [...new Set([...store.get("playlistFiles", []), ...r.ok.files])]);
      const n = r.ok.files.length;
      toast((n === 1 ? `Saved ${r.ok.files[0].split("/").pop()}` : `Saved ${n} playlist files`) + (r.ok.full ? `. ${r.ok.full} on another drive kept the full path` : ""));
    });
}

/* ---------- Import ---------- */
async function importPlaylistFiles() {
  const library = S.tracks.filter((t) => !t.file && t.path).map((t) => ({ path: t.path, duration: t.duration }));
  const r = await desktop.playlists("open", library);
  if (r.error) { toast(r.error); return; }
  if (!r.ok) return;
  const { lists, errors } = r.ok, full = lists.filter((l) => l.entries.length);
  if (!full.length) { toast(errors[0] ? `${errors[0].file}: ${errors[0].message}` : "There are no songs in that playlist"); return; }
  const count = (l, s) => l.entries.filter((e) => e.status === s).length;
  const lost = full.flatMap((l) => l.entries.filter((e) => e.status === "missing"));
  const summary = full.map((l) => {
    const parts = [[count(l, "matched"), "matched"], [count(l, "name"), "found by name"], [count(l, "stream"), "stream"], [count(l, "missing"), "missing"]].filter(([n]) => n).map(([n, w]) => `${n} ${w}${w === "stream" && n > 1 ? "s" : ""}`);
    return `<div class="vrow"><div class="grow"><b>${esc(l.name)}</b><small>${parts.join(" · ")}</small></div></div>`;
  }).join("");
  const radio = (v, title, text) => `<label class="opt"><input type="radio" name="pllost" value="${v}"${v === "keep" ? " checked" : ""}><span><b>${title}</b><small>${text}</small></span></label>`;
  const B = playlistDialog(full.length === 1 ? "Import this playlist?" : `Import ${full.length} playlists?`,
    `<div class="plsum">${summary}</div>` +
    (lost.length ? `<details><summary>Show the ${lost.length} missing</summary><div class="plpick">${lost.slice(0, 200).map((e) => `<small>${esc(e.path)}</small>`).join("")}${lost.length > 200 ? `<small>and ${lost.length - 200} more</small>` : ""}</div></details>` +
      radio("keep", "Keep the missing songs", "They are listed with the playlist and play once their files are in your library.") +
      radio("drop", "Drop them", "Only the songs that were found go into the playlist.") : "") +
    errors.map((e) => `<p>${esc(e.file)}: ${esc(e.message)}</p>`).join(""),
    "Import", () => addImported(full, !B.querySelector('input[value="drop"]:checked')));
}
async function addImported(lists, keep) {
  let added = 0, songs = 0;
  const seen = store.get("playlistFiles", []);
  const known = new Set(S.tracks.map((t) => t.key));
  for (const l of lists) {
    const keys = new Set(), extra = {};
    for (const e of l.entries) {
      const meta = { title: e.title, artist: e.artist, album: e.album, duration: e.duration };
      if (e.status === "stream") { const k = e.url + "|"; keys.add(k); extra[k] = { url: e.url, ...meta }; }
      else if (e.status === "missing") { if (keep) { const k = e.path + "|"; keys.add(k); extra[k] = { path: e.path, missing: true, ...meta }; } }
      else {
        const k = e.path + "|";
        if (!known.has(k) && e.item) { await addTrack(e.item, null); known.add(k); songs++; }
        if (known.has(k)) keys.add(k);
      }
    }
    if (!keys.size) continue;
    const taken = (n) => S.playlists.some((p) => p.name === n);
    let name = l.name;
    for (let i = 2; taken(name); i++) name = `${l.name} (${i})`;
    S.playlists.push({ id: "p" + Date.now() + "-" + added, name, keys: [...keys], ...(Object.keys(extra).length ? { extra } : {}) });
    added++;
  }
  savePlaylists();
  store.set("playlistFiles", [...new Set([...seen, ...lists.map((l) => l.file)])]); // not imported a second time by a folder rescan
  if (songs) fillDurations();
  render();
  toast(added ? `Imported ${added} playlist${added === 1 ? "" : "s"}` : "Nothing to import: none of those songs were found");
}
