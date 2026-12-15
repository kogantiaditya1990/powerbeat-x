// The duplicate finder: songs that are the same recording in several files. Used by the page (window.Dupes) and the tests.
// Two songs match when their titles and artists agree once cleaned up ("Song (Remastered 2011)" is "Song") and their
// lengths are within a few seconds. The best copy of each group comes first: lossless, then the highest bitrate.
(function (api) {
  const LOSSLESS = /\.(flac|wav|aiff?|ape|wv|dsf|alac)$/i;
  const NOISE = /\s*[([](?:[^)\]]*\b(?:remaster(?:ed)?|live|mono|stereo|version|edit|mix|explicit|clean|bonus|deluxe|hd|hq|official|audio|video|lyrics?)\b[^)\]]*)[)\]]/gi;
  const SPAN = 3; // seconds

  function cleanTitle(s) {
    return String(s || "").toLowerCase()
      .replace(NOISE, "")
      .replace(/\s+-\s+(?:\d{4}\s+)?remaster(?:ed)?.*$/i, "")
      .replace(/\s*[([]?\b(?:feat|ft|featuring)\.?\s.*$/i, "")
      .replace(/^\d{1,3}\s*[-._)]\s*/, "") // "01 - Song" from a file name
      .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  }
  function cleanArtist(s) {
    const a = String(s || "");
    if (/^Unknown artist$/i.test(a)) return "";
    return a.toLowerCase().split(/\s*(?:;|,|&|\/|\bfeat\.?|\bft\.?|\bfeaturing)\s*/)[0].replace(/^the\s+/, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  }
  const kbps = (t) => (t.duration > 0 && t.size > 0 ? Math.round((t.size * 8) / t.duration / 1000) : 0);
  const lossless = (t) => LOSSLESS.test(t.path || "");
  // Best first: lossless, higher bitrate, has cover art, then the bigger file.
  const better = (a, b) => lossless(b) - lossless(a) || kbps(b) - kbps(a) || !!b.art - !!a.art || (b.size || 0) - (a.size || 0) || String(a.path).localeCompare(String(b.path));

  // ignored: group ids the user said are not duplicates.
  function find(tracks, ignored = new Set()) {
    const by = new Map();
    for (const t of tracks) {
      if (!t || t.stream || !t.path) continue;
      const title = cleanTitle(t.title);
      if (!title) continue;
      const k = title + "\n" + cleanArtist(t.artist);
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(t);
    }
    const groups = [];
    for (const list of by.values()) {
      if (list.length < 2) continue;
      // Songs of the same name can be different recordings: split them by length.
      const sorted = list.slice().sort((a, b) => (a.duration || 0) - (b.duration || 0));
      let cur = [sorted[0]];
      const flush = () => {
        const paths = new Set(cur.map((t) => String(t.path).toLowerCase()));
        if (paths.size < 2) return;
        const tracks = cur.slice().sort(better), id = tracks.map((t) => t.key).sort().join("|");
        if (!ignored.has(id)) groups.push({ id, tracks });
      };
      for (const t of sorted.slice(1)) {
        const prev = cur[cur.length - 1];
        if (!t.duration || !prev.duration || Math.abs(t.duration - prev.duration) <= SPAN) cur.push(t);
        else { flush(); cur = [t]; }
      }
      flush();
    }
    return groups.sort((a, b) => cleanTitle(a.tracks[0].title).localeCompare(cleanTitle(b.tracks[0].title)));
  }

  Object.assign(api, { find, cleanTitle, cleanArtist, kbps, lossless });
})(typeof module !== "undefined" ? module.exports : (window.Dupes = {}));
