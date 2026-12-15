// Builds one edition:
//   personal  no licensing, never updates itself (your own copy): installer + portable    npm run dist
//   paid      the 3-day trial and licence keys, hardened, updates itself: installer      npm run dist:paid
//             and, with --publish, released to the private releases repo                npm run release
// Usage: node scripts/build-edition.js personal|paid [--publish]
// The paid edition has no portable exe: a portable copy can't update itself.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { build, Platform } = require("electron-builder");

const ROOT = path.join(__dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const edition = process.argv[2] === "paid" ? "paid" : "personal";
const publish = process.argv.includes("--publish");
if (publish && edition !== "paid") {
  console.error("Only the paid edition is published.");
  process.exit(2);
}

const config = {
  ...pkg.build,
  extraMetadata: { edition }, // read at run time by desktop/license.js
  win: { ...pkg.build.win, target: edition === "paid" ? ["nsis"] : ["nsis", "portable"] },
  nsis: {
    ...pkg.build.nsis,
    // No spaces: GitHub turns them into dots, and latest.yml must name the installer exactly.
    artifactName: edition === "paid" ? "PowerBeat-X-Setup-${version}.${ext}" : "PowerBeat-X-Personal-Setup-${version}.${ext}"
  },
  portable: { artifactName: "PowerBeat-X-Personal-${version}.${ext}" }
};
if (edition === "paid") {
  // Harder to tamper with: it can't be run as plain Node or debugged, and its files are checked at start-up.
  config.electronFuses = {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true
  };
}

// Handed over as a file of its own: given as an object, electron-builder would merge it into package.json's
// "build" section, adding lists together and nesting "publish".
const configFile = path.join(os.tmpdir(), `powerbeat-x-${edition}-build.json`);
fs.writeFileSync(configFile, JSON.stringify(config, null, 2));

// The paid build's licence checks are scrambled (javascript-obfuscator), so they're much harder to find and
// edit: heavily for the licence code itself and the page's check, lightly for main.js (which holds the second
// check). The files are changed in place for the build and always put back afterwards (a copy waits in the temp
// folder too).
const SCRAMBLE = {
  "desktop/license.js": "strong",
  "desktop/license-core.js": "strong",
  "desktop/guard.js": "strong-browser",
  "desktop/main.js": "light"
};
const OPTIONS = require("./obfuscation");
const originals = new Map();
const backupDir = path.join(os.tmpdir(), "powerbeat-x-unscrambled");

function scramble() {
  const JavaScriptObfuscator = require("javascript-obfuscator");
  fs.mkdirSync(backupDir, { recursive: true });
  for (const [file, level] of Object.entries(SCRAMBLE)) {
    const full = path.join(ROOT, file);
    const source = fs.readFileSync(full, "utf8");
    originals.set(full, source);
    fs.writeFileSync(path.join(backupDir, file.replace(/[\\/]/g, "_")), source);
    fs.writeFileSync(full, JavaScriptObfuscator.obfuscate(source, OPTIONS[level]).getObfuscatedCode());
  }
}

function unscramble() {
  for (const [full, source] of originals) fs.writeFileSync(full, source);
  originals.clear();
}

process.on("SIGINT", () => {
  unscramble();
  process.exit(130);
});

// After publishing, the release must hold all three files the updater needs. electron-builder can lose an upload
// (two uploads racing to create a new release) and still look finished, so GitHub itself is asked.
async function checkRelease() {
  const { owner, repo } = pkg.build.publish[0];
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/releases/tags/v${pkg.version}`, {
    headers: { Accept: "application/vnd.github+json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }
  });
  if (!res.ok) throw new Error(`GitHub has no release v${pkg.version} in ${repo} (HTTP ${res.status}).`);
  const release = await res.json();
  const exe = `PowerBeat-X-Setup-${pkg.version}.exe`;
  const assets = new Map(release.assets.map((a) => [a.name, a.size]));
  const missing = [exe, `${exe}.blockmap`, "latest.yml"].filter((n) => !assets.has(n));
  if (missing.length) throw new Error(`Release v${pkg.version} is missing ${missing.join(", ")}.`);
  const size = fs.statSync(path.join(ROOT, "dist", exe)).size;
  if (assets.get(exe) !== size) throw new Error(`The uploaded ${exe} is ${assets.get(exe)} bytes, but the one built is ${size}.`);
  if (release.draft) throw new Error(`Release v${pkg.version} is still a draft.`);
  console.log(`Release v${pkg.version} has the installer, its blockmap and latest.yml.`);
}

// A failed build must end with exit code 1, and two things get in the way:
// - a failed upload can leave electron-builder's promise unsettled: Node then runs out of work and exits with 0;
// - electron-builder's temp-file package (async-exit-hook) calls process.exit(0) when Node runs out of work, which
//   throws away process.exitCode = 1 set on a failure.
// So the outcome is set here, in the last thing to run before Node exits.
let finished = false, failed = false;
process.on("exit", () => {
  if (!finished) {
    unscramble();
    console.error("The build stopped before it finished.");
    failed = true;
  }
  if (failed) process.exitCode = 1;
});

console.log(`Building the ${edition} edition ${pkg.version}…`);
if (edition === "paid") scramble();
build({ projectDir: ROOT, targets: Platform.WINDOWS.createTarget(), config: configFile, publish: publish ? "always" : "never" })
  .then(async (files) => {
    console.log(files.filter((f) => f.endsWith(".exe")).join("\n"));
    if (publish) await checkRelease();
  })
  .catch((err) => {
    console.error(err);
    console.error(publish ? "The release FAILED: check it on GitHub before trying again." : "The build FAILED.");
    failed = true;
    process.exitCode = 1;
  })
  .finally(() => {
    unscramble();
    finished = true;
  });
