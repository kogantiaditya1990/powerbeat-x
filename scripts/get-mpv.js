// Downloads the video engine, libmpv (LGPL build), into vendor/mpv. It is too big for git (103 MB).
// The build is fixed by name and checksum, so everyone gets the same file. Run: npm run get-mpv
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

const TAG = "2026-12-13-55de5f1627";
const FILE = "mpv-dev-lgpl-x86_64-20261213-git-55de5f1627.7z";
const SHA256 = "75e04f585df219aba663f00121834955e4e838eb9a419f60af2ed27e1865c6d9";
const URL = `https://github.com/zhongfly/mpv-winbuild/releases/download/${TAG}/${FILE}`;
const LICENSE = "https://raw.githubusercontent.com/mpv-player/mpv/55de5f1627/LICENSE.LGPL";

const root = path.join(__dirname, "..");
const dest = path.join(root, "vendor", "mpv");
const dll = path.join(dest, "libmpv-2.dll");

async function get(url) {
  const r = await fetch(url, { headers: { "User-Agent": "powerbeat-x-build" } });
  if (!r.ok) throw new Error(`${url}: ${r.status} ${r.statusText}`);
  return Buffer.from(await r.arrayBuffer());
}

(async () => {
  const force = process.argv.includes("--force"), license = path.join(dest, "LICENSE.LGPL");
  fs.mkdirSync(dest, { recursive: true });
  if (force || !fs.existsSync(license)) fs.writeFileSync(license, await get(LICENSE));
  if (fs.existsSync(dll) && !force) { console.log("libmpv is in vendor/mpv"); return; }
  console.log("Downloading", FILE);
  const data = await get(URL);
  const sum = crypto.createHash("sha256").update(data).digest("hex");
  if (sum !== SHA256) throw new Error(`Checksum does not match: ${sum}`);
  const tmp = fs.mkdtempSync(path.join(require("os").tmpdir(), "mpv-"));
  try {
    const archive = path.join(tmp, FILE);
    fs.writeFileSync(archive, data);
    execFileSync(require("7zip-bin").path7za, ["e", "-y", `-o${tmp}`, archive, "libmpv-2.dll"], { stdio: "ignore" });
    fs.copyFileSync(path.join(tmp, "libmpv-2.dll"), dll);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  console.log("libmpv is in vendor/mpv");
})().catch((e) => { console.error(e.message); process.exit(1); });
