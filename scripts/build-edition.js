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

console.log(`Building the ${edition} edition ${pkg.version}…`);
if (edition === "paid") scramble();
build({ projectDir: ROOT, targets: Platform.WINDOWS.createTarget(), config: configFile, publish: publish ? "always" : "never" })
  .then((files) => console.log(files.filter((f) => f.endsWith(".exe")).join("\n")))
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(unscramble);
