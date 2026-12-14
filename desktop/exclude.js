// Which subfolders of a music folder are left out. Used by the page, by the scanner (folders.js) and by the tests.
// A rule set is { paths, names }: paths are subfolders inside one music folder, such as "Sounds/Ringtones",
// and names are folder names that are skipped wherever they are. Case and slash direction don't matter, as on Windows.
(function (api) {
  const parts = (p) => String(p || "").split(/[\\/]+/).filter(Boolean);
  const low = (s) => s.toLowerCase();
  const clean = (p) => parts(p).join("/");
  const under = (a, b) => low(a) === low(b) || low(a).startsWith(low(b) + "/"); // a is b or lies inside it
  const network = (p) => /^[\\/]{2}/.test(p);

  // Where p is inside root ("" for root itself), or null when it is somewhere else.
  function relOf(root, p) {
    const r = parts(root), a = parts(p);
    if (network(root) !== network(p) || a.length < r.length || r.some((x, i) => low(x) !== low(a[i]))) return null;
    return a.slice(r.length).join("/");
  }
  const same = (a, b) => relOf(a, b) === "";

  // Saved paths put in order: no doubles, nothing that is already inside another one, nothing that leads outside.
  function tidy(list) {
    const all = (Array.isArray(list) ? list : []).filter((p) => typeof p === "string").map(clean).filter((p) => p && !parts(p).some((s) => s === ".." || s === "."));
    all.sort((a, b) => a.length - b.length);
    return all.reduce((out, p) => (out.some((o) => under(p, o)) ? out : [...out, p]), []).sort((a, b) => a.localeCompare(b));
  }
  // The names typed in the "skip folders named" box.
  function names(text) {
    const out = new Map();
    for (const n of String(text || "").split(/[,;\n]+/).map((x) => x.trim())) if (n && !/[\\/]/.test(n) && !out.has(low(n))) out.set(low(n), n);
    return [...out.values()];
  }

  const byName = (rel, rules) => { const no = new Set((rules?.names || []).map(low)); return parts(rel).some((s) => no.has(low(s))); };
  const byPath = (rel, rules) => (rules?.paths || []).some((p) => under(rel, clean(p)));
  // Is this subfolder left out? The music folder itself never is.
  const excluded = (rel, rules) => !!clean(rel) && (byName(rel, rules) || byPath(clean(rel), rules));
  // Is this song left out? Only the folders on its way count, not its file name.
  function hidden(root, file, rules) {
    const rel = relOf(root, file);
    return rel !== null && excluded(parts(rel).slice(0, -1).join("/"), rules);
  }
  // For the checkbox of a subfolder: "on", "off" or "some" (something inside it is unticked).
  function state(rel, rules) {
    if (excluded(rel, rules)) return "off";
    return (rules?.paths || []).some((p) => under(clean(p), clean(rel))) ? "some" : "on";
  }
  // Ticks or unticks one subfolder and returns the new list of paths. childrenOf(rel) gives the subfolder names of rel;
  // it is needed when something inside an unticked folder is ticked, so that everything beside it stays unticked.
  function toggle(list, rel, on, childrenOf) {
    const target = clean(rel);
    if (!on) return tidy([...list, target]);
    let out = tidy(list).filter((p) => !under(p, target));
    const above = out.find((p) => under(target, p));
    if (above === undefined) return out;
    out = out.filter((p) => p !== above);
    const way = parts(target);
    for (let i = parts(above).length; i < way.length; i++) {
      const at = way.slice(0, i).join("/");
      for (const child of childrenOf(at)) if (low(child) !== low(way[i])) out.push(at + "/" + child);
    }
    return tidy(out);
  }

  Object.assign(api, { relOf, same, tidy, names, excluded, byName, hidden, state, toggle });
})(typeof module !== "undefined" ? module.exports : (window.Exclude = {}));
