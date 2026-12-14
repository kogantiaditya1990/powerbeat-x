// Automatic updates through the update gate (src/update-gate.js) in front of the private powerbeat-x-releases repo
// ("publish" in package.json's build section still publishes there): the licensed app
// checks at start-up and every few hours, downloads a new version in the background, and installs it when the
// app quits, or straight away on "Restart to update". Only the paid edition updates itself: the releases are
// paid builds, which a personal install must not turn into. The trial has no updates: the gate wants a licence
// key. Running from source, it does nothing.
const { app } = require("electron");
const { EDITION, PRODUCT, updateKey } = require("./license");
const { UPDATE_GATE_URL } = require("./update-gate");

const FIRST_CHECK = 15_000;
const EVERY = 6 * 60 * 60 * 1000;

let updater = null;
let onChange = () => {};
const status = { state: "idle", version: null, percent: 0, checkedAt: null };

function set(patch) {
  Object.assign(status, patch);
  onChange();
}

function initUpdates(changed) {
  onChange = changed;
  if (!app.isPackaged || EDITION !== "paid") {
    status.state = app.isPackaged ? "personal" : "dev";
    return;
  }
  updater = require("electron-updater").autoUpdater;
  updater.logger = null;
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.on("checking-for-update", () => set({ state: "checking" }));
  updater.on("update-not-available", () => set({ state: "latest", checkedAt: Date.now() }));
  updater.on("update-available", (info) => set({ state: "downloading", version: info.version, percent: 0, checkedAt: Date.now() }));
  updater.on("download-progress", (p) => {
    const percent = Math.floor(p.percent);
    if (percent !== status.percent) set({ percent });
  });
  updater.on("update-downloaded", (info) => set({ state: "ready", version: info.version, percent: 100 }));
  updater.on("error", (err) => {
    console.warn(`Update check failed: ${String(err?.message || err).split("\n")[0]}`);
    set({ state: "error" });
  });
  setTimeout(checkForUpdates, FIRST_CHECK);
  setInterval(checkForUpdates, EVERY);
}

function checkForUpdates() {
  if (!updater || ["checking", "downloading", "ready"].includes(status.state)) return;
  const key = updateKey();
  if (!key) return; // trial or no current licence: no updates, quietly
  // Set again every check: a key can be entered later. The gate answers 401 to a key that isn't valid.
  // setFeedURL ignores requestHeaders (only the constructor reads them): this property is what sends the key.
  updater.requestHeaders = { Authorization: `Bearer ${key}` };
  updater.setFeedURL({ provider: "generic", url: `${UPDATE_GATE_URL}/v1/${PRODUCT}/files/` });
  updater.checkForUpdates().catch(() => {}); // failures arrive as "error" events
}

// Quits, installs silently and starts the new version.
function installUpdate() {
  if (updater && status.state === "ready") updater.quitAndInstall(true, true);
}

const updateStatus = () => ({ ...status, current: app.getVersion() });

module.exports = { initUpdates, checkForUpdates, installUpdate, updateStatus };
