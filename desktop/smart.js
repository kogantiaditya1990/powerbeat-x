// Smart playlists: playlists made from rules, worked out again each time they are shown, so they keep themselves up
// to date. Used by the page (window.Smart) and by the tests.
// A smart playlist has pl.smart = { match: "all" | "any", rules: [{ f, op, v }], sort, limit }.
(function (api) {
  const DAY = 864e5;
  // f: [name, kind]. Text fields compare without case; "is" also matches one of several artists ("A; B").
  const FIELDS = {
    title: ["Title", "text"], artist: ["Artist", "text"], albumArtist: ["Album artist", "text"], album: ["Album", "text"],
    genre: ["Genre", "text"], composer: ["Composer", "text"], folder: ["Folder", "text"],
    year: ["Year", "num"], duration: ["Length (minutes)", "num"], plays: ["Times played", "num"],
    added: ["Added", "date"], played: ["Last played", "date"],
  };
  const OPS = {
    text: [["is", "is"], ["isnot", "is not"], ["has", "contains"], ["hasnot", "doesn't contain"]],
    num: [["eq", "is"], ["gt", "is more than"], ["lt", "is less than"]],
    date: [["within", "in the last … days"], ["notwithin", "not in the last … days"]],
  };
  const SORTS = [["added", "Newest added first"], ["plays", "Most played first"], ["played", "Last played first"], ["artist", "Artist"],
    ["album", "Album"], ["title", "Title"], ["year", "Newest year first"], ["duration", "Longest first"]];
  const UNKNOWN = /^Unknown (artist|album|genre|composer|year)$/;

  const low = (s) => String(s ?? "").toLowerCase().trim();
  function text(t, f) {
    if (f === "folder") return String(t.dir || t.path || "");
    const v = t[f];
    return v == null || UNKNOWN.test(v) ? "" : String(v);
  }
  function value(t, f, stats) {
    const s = stats[t.key] || {};
    if (f === "year") return parseInt(t.year, 10) || 0;
    if (f === "duration") return (t.duration || 0) / 60;
    if (f === "plays") return s.plays || 0;
    if (f === "added") return s.added || 0;
    if (f === "played") return s.last || 0;
    return text(t, f);
  }
  function test(rule, t, stats, now) {
    const kind = FIELDS[rule.f] && FIELDS[rule.f][1];
    if (!kind) return true; // a rule this version doesn't know: ignored rather than emptying the playlist
    const got = value(t, rule.f, stats);
    if (kind === "text") {
      const a = low(got), b = low(rule.v);
      const is = a === b || a.split(/\s*;\s*/).includes(b);
      if (rule.op === "is") return is;
      if (rule.op === "isnot") return !is;
      if (rule.op === "has") return a.includes(b);
      if (rule.op === "hasnot") return !a.includes(b);
      return true;
    }
    const n = Number(rule.v);
    if (!Number.isFinite(n)) return true;
    if (kind === "num") return rule.op === "gt" ? got > n : rule.op === "lt" ? got < n : Math.round(got) === n;
    const recent = got > 0 && now - got <= n * DAY;
    return rule.op === "notwithin" ? !recent : recent;
  }
  const byText = (f) => (a, b) => { const x = low(text(a, f)), y = low(text(b, f)); return !x - !y || x.localeCompare(y); }; // empty last
  function sorter(sort, stats) {
    const v = (f) => (a, b) => value(b, f, stats) - value(a, f, stats); // biggest first
    if (sort === "artist") return (a, b) => byText("artist")(a, b) || byText("album")(a, b) || (a.track || 0) - (b.track || 0);
    if (sort === "album") return (a, b) => byText("album")(a, b) || (a.track || 0) - (b.track || 0);
    if (sort === "title") return byText("title");
    if (FIELDS[sort] && sort !== "folder") return v(sort);
    return null;
  }

  function tracks(smart, list, stats = {}, now = Date.now()) {
    const rules = (smart && Array.isArray(smart.rules) ? smart.rules : []).filter((r) => r && FIELDS[r.f]);
    const any = smart && smart.match === "any";
    let out = list.filter((t) => !rules.length || (any ? rules.some((r) => test(r, t, stats, now)) : rules.every((r) => test(r, t, stats, now))));
    const s = sorter(smart && smart.sort, stats);
    if (s) out = out.slice().sort(s);
    const limit = Math.floor(Number(smart && smart.limit) || 0);
    return limit > 0 ? out.slice(0, limit) : out;
  }
  // A clean copy of what was saved or typed, so a damaged settings file can't break the page.
  function tidy(smart) {
    const s = smart && typeof smart === "object" ? smart : {};
    const rules = (Array.isArray(s.rules) ? s.rules : []).filter((r) => r && FIELDS[r.f]).slice(0, 20).map((r) => {
      const kind = FIELDS[r.f][1], ops = OPS[kind].map((o) => o[0]);
      return { f: r.f, op: ops.includes(r.op) ? r.op : ops[0], v: String(r.v ?? "").slice(0, 200) };
    });
    return { match: s.match === "any" ? "any" : "all", rules, sort: SORTS.some((o) => o[0] === s.sort) ? s.sort : "", limit: Math.max(0, Math.min(10000, Math.floor(Number(s.limit) || 0))) };
  }
  // In words, for the playlist's subtitle: "Genre is Jazz and Added in the last 30 days".
  function describe(smart) {
    const s = tidy(smart);
    if (!s.rules.length) return "All songs";
    return s.rules.map((r) => {
      const [name, kind] = FIELDS[r.f], op = OPS[kind].find((o) => o[0] === r.op)[1];
      return kind === "date" ? `${name} ${op.replace("…", r.v)}` : `${name} ${op} ${r.v}`;
    }).join(s.match === "any" ? " or " : " and ");
  }

  Object.assign(api, { FIELDS, OPS, SORTS, tracks, tidy, describe });
})(typeof module !== "undefined" ? module.exports : (window.Smart = {}));
