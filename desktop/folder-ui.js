// Choosing which subfolders of a music folder are in the library. Loaded by index.html before its own script;
// everything here runs later and uses the page's own store, S, ingest, removeTracks and so on.

// Saved next to the music folders: "excluded" is { music folder: [subfolder paths] }, "skipNames" a list of folder names.
const folderRules = (root) => ({ paths: Exclude.tidy(store.get("excluded", {})[root]), names: store.get("skipNames", []) });
function setExcluded(root, paths) {
  const all = store.get("excluded", {});
  if (paths.length) all[root] = paths; else delete all[root];
  store.set("excluded", all);
}
const leftOut = (root, file) => Exclude.hidden(root, file, folderRules(root));
// The music folder as it was saved, when it is added again with other capitals or slashes.
const savedFolder = (dir) => store.get("folders", []).find((f) => Exclude.same(f, dir));
const insideFolder = (root, rel) => rel ? root.replace(/[\\/]+$/, "") + "\\" + rel.replace(/\//g, "\\") : root;

// Takes the songs of unticked folders out of the library. Playlists keep their entries. root: one music folder, or all.
function hideExcluded(root) {
  const rules = new Map(), of = (f) => rules.get(f) || rules.set(f, folderRules(f)).get(f);
  const gone = S.tracks.filter((t) => t.root && (root === undefined || t.root === root) && Exclude.hidden(t.root, t.path, of(t.root)));
  if (gone.length) { removeTracks(gone); render(); }
  return gone.length;
}
// Looks through one subfolder ("" for everything) and adds the songs that are not in the library yet.
async function addBack(root, rel = "") {
  const gen = folderGen, r = await desktop.scanFolder(root, folderRules(root), rel);
  if (gen !== folderGen) return true;
  await ingest(r.items, root, true);
  return r.ok;
}
async function applyExcluded(root, paths) {
  const before = folderRules(root).paths, after = { ...folderRules(root), paths };
  setExcluded(root, paths);
  const gone = hideExcluded(root);
  if (gone) toast(`${gone} song${gone === 1 ? "" : "s"} taken out of the library`);
  let off = false;
  for (const rel of before) if (!Exclude.excluded(rel, after)) off = !(await addBack(root, rel)) || off;
  // A song that is also inside another music folder stays in the library through that one.
  if (gone) for (const f of store.get("folders", [])) if (f !== root && (Exclude.relOf(root, f) !== null || Exclude.relOf(f, root) !== null)) await addBack(f);
  if (off) toast("Can't open that folder. Is the drive connected?");
  if (S.route.page === "settings") render();
}
// Forgets unticked folders that were renamed or deleted. Nothing is forgotten while the drive is not connected.
async function pruneExcluded(root) {
  const paths = folderRules(root).paths; if (!paths.length) return;
  const gone = new Set(await desktop.missingFiles(paths.map((p) => insideFolder(root, p))));
  if (gone.size) setExcluded(root, folderRules(root).paths.filter((p) => !gone.has(insideFolder(root, p))));
}

// The tree. Resolves to the new list of unticked paths, or null when it was closed without saving.
// skipIfEmpty: a folder without subfolders has nothing to choose.
async function folderTree(root, { title, ok, skipIfEmpty = false }) {
  const kids = new Map(), rules = folderRules(root);
  const load = async (rel) => {
    if (!kids.has(rel)) { const r = await desktop.subfolders(insideFolder(root, rel)); if (!r.ok) return null; kids.set(rel, r.names); }
    return kids.get(rel);
  };
  const top = await load("");
  if (skipIfEmpty && (!top || !top.length)) return rules.paths;
  folderTreeStyle();
  const modal = $("modal"), body = $("modalBody"), btn = $("modalOk");
  $("modalTitle").textContent = title; $("modalInput").classList.add("hidden"); $("modalText").classList.add("hidden");
  body.onclick = body.onchange = null;
  body.innerHTML = `<p class="ftpath">${esc(root)}</p><p>Untick a folder to leave it, and everything in it, out of the library. Your files are not touched.</p><div class="ftree"></div><p class="ftnote"></p><button type="button" class="btn ftall">Tick everything</button>`;
  const tree = body.querySelector(".ftree"), note = body.querySelector(".ftnote");

  const paint = () => {
    for (const box of tree.querySelectorAll("input")) {
      const rel = box.dataset.rel, is = Exclude.state(rel, rules), named = Exclude.byName(rel, rules);
      box.checked = is === "on"; box.indeterminate = is === "some"; box.disabled = named;
      box.closest("label").classList.toggle("ftoff", is === "off");
      box.closest("label").title = named ? "Skipped by its name. Change this in Settings, Library." : "";
    }
    note.textContent = rules.paths.length ? "A folder shown with a dash has some folders inside it left out. Songs lying directly in it are included." : "";
  };
  const level = (rel, names) => {
    const ul = document.createElement("ul");
    for (const name of names) {
      const at = rel ? rel + "/" + name : name, li = document.createElement("li");
      li.innerHTML = `<div class="ftrow"><button type="button" class="ftx" aria-expanded="false" aria-label="Show folders in ${esc(name)}">${icon("down")}</button><label><input type="checkbox" data-rel="${esc(at)}"><span>${esc(name)}</span></label></div>`;
      const open = li.querySelector(".ftx"), box = li.querySelector("input");
      box.onchange = () => { rules.paths = Exclude.toggle(rules.paths, at, box.checked, (d) => kids.get(d) || []); paint(); };
      open.onclick = async () => {
        let sub = li.querySelector(":scope>ul");
        if (sub) { sub.hidden = !sub.hidden; open.setAttribute("aria-expanded", !sub.hidden); return; }
        open.disabled = true;
        const inside = await load(at);
        open.disabled = false;
        if (!inside) { toast("Can't open this folder"); return; }
        if (li.querySelector(":scope>ul")) return;
        if (!inside.length) { open.style.visibility = "hidden"; return; }
        li.append(level(at, inside)); open.setAttribute("aria-expanded", "true"); paint();
      };
      ul.append(li);
    }
    return ul;
  };
  if (top && top.length) tree.append(level("", top)); else tree.innerHTML = `<p>${top ? "There are no folders inside this one." : "This folder can't be opened. Is the drive connected?"}</p>`;
  paint();
  body.querySelector(".ftall").onclick = () => { rules.paths = []; paint(); };
  body.classList.remove("hidden"); btn.textContent = ok; btn.disabled = false; modal.classList.remove("hidden"); btn.focus();

  return new Promise((done) => {
    let saved = false;
    // Cancel, Esc and Save all close the box by hiding it.
    const watch = new MutationObserver(() => { if (!modal.classList.contains("hidden")) return; watch.disconnect(); done(saved ? rules.paths : null); });
    watch.observe(modal, { attributes: true, attributeFilter: ["class"] });
    $("modalForm").onsubmit = (e) => { e.preventDefault(); saved = true; modal.classList.add("hidden"); };
    $("modalCancel").onclick = () => modal.classList.add("hidden");
  });
}
function folderTreeStyle() {
  if (document.getElementById("ftStyle")) return;
  const s = document.createElement("style"); s.id = "ftStyle";
  s.textContent = `.ftree{max-height:min(44vh,420px);overflow:auto;background:var(--field);border:1px solid var(--line);border-radius:14px;padding:6px}
.ftree ul{list-style:none;margin:0;padding:0}.ftree ul ul{padding-left:20px}
.ftrow{display:flex;align-items:center;gap:2px}
.ftrow .ftx{flex:none;width:30px;height:30px;border:0;border-radius:50%;background:none;color:var(--muted);display:grid;place-items:center;cursor:pointer}
.ftrow .ftx svg{width:18px;height:18px;fill:currentColor;transform:rotate(-90deg);transition:transform .15s}.ftrow .ftx[aria-expanded="true"] svg{transform:none}
.ftrow label{flex:1;min-width:0;display:flex;align-items:center;gap:10px;padding:5px 6px;border-radius:8px;cursor:pointer}.ftrow label:hover{background:rgb(var(--fg)/7%)}
#modal .ftrow input{flex:none;width:18px;height:18px;padding:0;margin:0;accent-color:var(--accent)}
.ftrow span{overflow-wrap:anywhere;font-size:calc(14.5px*var(--ts))}.ftrow .ftoff span{color:var(--dim)}
#modal .ftpath{color:var(--text);font-weight:600;overflow-wrap:anywhere}.ftnote:empty{display:none}.ftall{justify-self:start}`;
  document.head.append(s);
}

// Reopens the tree for a music folder that is already in the library.
async function chooseSubfolders(root) {
  const paths = await folderTree(root, { title: "Folders in your library", ok: "Save" });
  if (paths) await applyExcluded(root, paths);
}
function editSkipNames() {
  const before = store.get("skipNames", []);
  confirmBox("Skip folders named", `<p>Folders with these names are left out, wherever they are inside your music folders. Separate names with commas.</p><input id="skipInput" autocomplete="off" spellcheck="false" aria-label="Folder names to skip" placeholder="Ringtones, Recordings, WhatsApp Audio" value="${esc(before.join(", "))}">`, "Save", async () => {
    const names = Exclude.names($("skipInput").value), now = new Set(names.map((n) => n.toLowerCase()));
    store.set("skipNames", names);
    const gone = hideExcluded();
    if (gone) toast(`${gone} song${gone === 1 ? "" : "s"} taken out of the library`);
    if (S.route.page === "settings") render();
    if (before.some((n) => !now.has(n.toLowerCase()))) for (const f of store.get("folders", [])) await addBack(f);
    if (S.route.page === "settings") render();
  });
  $("skipInput").focus();
}
// The rows under "Music folders" in Settings.
function folderSettingsRows() {
  const names = store.get("skipNames", []);
  return store.get("folders", []).map((f, i) => {
    const n = folderRules(f).paths.length;
    return `<div class="setrow sub"><div><span>${esc(f)}</span>${n ? `<small>${n} folder${n === 1 ? "" : "s"} inside left out</small>` : ""}</div><button class="btn" data-fsub="${i}">Subfolders…</button></div>`;
  }).join("") + `<div class="setrow"><div>Skip folders named<small>${names.length ? esc(names.join(", ")) : "None. For example Ringtones or Recordings."}</small></div><button class="btn" id="sSkip">Change</button></div>`;
}
function bindFolderSettings(page) {
  page.querySelectorAll("[data-fsub]").forEach((b) => (b.onclick = () => chooseSubfolders(store.get("folders", [])[+b.dataset.fsub])));
  const skip = page.querySelector("#sSkip"); if (skip) skip.onclick = editSkipNames;
}
