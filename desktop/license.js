// Licensing for the paid edition: a 3-day free trial, then a licence key for this PC (see license-core.js).
// Once the trial is over without a licence, the music side keeps working but the extras stop (main.js, guard.js):
// the Audio screen's effects, the video player, Last.fm, the top bar and auto-hide.
// The personal edition (the default, and what runs from source) has no licensing at all. The edition is
// baked into the packaged package.json by scripts/build-edition.js; running from source,
// POWERBEAT_EDITION=paid tries the paid edition out.
const { app, net } = require("electron");
const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { checkLicense, machineCode } = require("./license-core");
const PUBLIC_KEY = require("./license-key");
const SELLER = require("./seller");
const { UPDATE_GATE_URL } = require("./update-gate");

const PRODUCT = "powerbeat-x"; // also salts the PC code, so it differs from other products' codes
const KEY_FORMAT = { prefix: "PB1", algorithm: "ecdsa-p256" };
const TRIAL_DAYS = 3;
const DAY = 24 * 60 * 60 * 1000;
const TRIAL_MS = TRIAL_DAYS * DAY;
// Licences the seller has withdrawn (e.g. a key shared online): { "revoked": ["PB-0007", …] }, published by
// the License Issuer and served by the update gate. Fetched now and then and remembered, so it also applies offline.
const REVOKED_URL = `${UPDATE_GATE_URL}/v1/${PRODUCT}/revoked.json`;
// Hourly at most, and at once when Settings › Licence opens. The gate keeps the list for 5 minutes.
const REVOKED_EVERY = 60 * 60 * 1000;
// A second copy of the trial's start, so deleting the app's data folder doesn't restart the trial.
const REG_KEY = "HKCU\\Software\\PowerBeat X";

const EDITION = (app.isPackaged ? require("../package.json").edition : process.env.POWERBEAT_EDITION) === "paid" ? "paid" : "personal";

// { trialStart, license: { key, activatedAt }, revoked: [ids] } in userData/licence.json, apart from the
// settings, which "Import settings" and the page can change.
let data = {};
let onChange = () => {};
let pc = null; // this PC's code
let checked = null; // { key, result } for the saved key

const dataFile = () => path.join(app.getPath("userData"), "licence.json");

function save() {
  fs.mkdirSync(path.dirname(dataFile()), { recursive: true });
  fs.writeFileSync(`${dataFile()}.tmp`, JSON.stringify(data, null, 2));
  fs.renameSync(`${dataFile()}.tmp`, dataFile());
}

const reg = (args) =>
  new Promise((resolve) => execFile("reg", args, { windowsHide: true }, (err, out) => resolve(err ? "" : String(out))));

async function initLicense(changed) {
  onChange = changed || onChange;
  if (EDITION !== "paid") return;
  try {
    data = JSON.parse(fs.readFileSync(dataFile(), "utf8")) || {};
  } catch {
    data = {};
  }
  refreshRevocations();
  setInterval(refreshRevocations, REVOKED_EVERY).unref?.();
  const guid = /MachineGuid\s+REG_SZ\s+(\S+)/.exec(await reg(["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"]));
  pc = machineCode(guid ? guid[1] : `${os.hostname()}|${os.userInfo().username}`, PRODUCT);
  // Running from source (trying the paid edition out) leaves the registry copy alone.
  const useRegistry = app.isPackaged;
  const saved = useRegistry && /TrialStart\s+REG_SZ\s+(\d+)/.exec(await reg(["query", REG_KEY, "/v", "TrialStart"]));
  const start = Math.min(data.trialStart || Date.now(), saved ? Number(saved[1]) : Infinity);
  if (data.trialStart !== start) {
    data.trialStart = start;
    save();
  }
  if (useRegistry && (!saved || Number(saved[1]) !== start)) {
    await reg(["add", REG_KEY, "/v", "TrialStart", "/t", "REG_SZ", "/d", String(start), "/f"]);
  }
}

// What main.js's own check works from.
const licenceData = () => ({ trialStart: data.trialStart || 0, key: data.license?.key || "", revoked: data.revoked || [] });

function check(key) {
  if (checked?.key !== key) checked = { key, result: checkLicense(key, PUBLIC_KEY, pc, KEY_FORMAT) };
  return checked.result;
}

const isRevoked = (id) => (data.revoked || []).includes(id);

async function refreshRevocations() {
  if (EDITION !== "paid") return;
  try {
    const res = await net.fetch(REVOKED_URL, { cache: "no-store" });
    if (!res.ok) return; // not published: keep what we had
    const list = (await res.json()).revoked;
    if (!Array.isArray(list)) return;
    const next = list.map(String).slice(0, 10_000);
    if (JSON.stringify(next) === JSON.stringify(data.revoked || [])) return;
    data.revoked = next;
    save();
    onChange();
  } catch {
    // offline: keep what we had
  }
}

// { edition, state: 'personal' | 'trial' | 'licensed' | 'expired', ... } for the page.
function licenseStatus() {
  if (EDITION !== "paid") return { edition: EDITION, state: "personal" };
  const base = { edition: EDITION, pc, price: SELLER.price, whatsapp: SELLER.whatsappLabel, email: SELLER.email, upi: SELLER.upi, canPay: !!SELLER.payPage };
  const key = data.license?.key;
  if (key) {
    const result = check(key);
    if (result.ok && !isRevoked(result.record.id)) return { ...base, state: "licensed", name: result.record.name, id: result.record.id };
    if (result.ok) base.revoked = true;
  }
  const ends = (data.trialStart || Date.now()) + TRIAL_MS;
  return ends > Date.now()
    ? { ...base, state: "trial", trialEndsAt: ends, daysLeft: Math.ceil((ends - Date.now()) / DAY) }
    : { ...base, state: "expired", trialEndsAt: ends };
}

// The saved licence key while its licence is current (licensed, not withdrawn), for the update check; else null.
const updateKey = () => (licenseStatus().state === "licensed" ? data.license.key : null);

// The trial is over and there's no licence: the extras stop until a key is entered.
const licenseLocked = () => licenseStatus().state === "expired";

const PROBLEMS = {
  format: "That doesn't look like a PowerBeat X licence key. Copy the whole key: it starts with PB1.",
  signature: "This key isn't valid. Check that you copied all of it.",
  "other-pc": "This key is for another PC. Each key works on one PC, so send us this PC's code to get a key for it."
};

function activateLicense(key) {
  if (EDITION !== "paid") return { ok: false, error: "This edition needs no licence." };
  const clean = String(key || "").replace(/\s+/g, "");
  const result = check(clean);
  if (!result.ok) return { ok: false, error: PROBLEMS[result.reason] || PROBLEMS.signature };
  if (isRevoked(result.record.id)) return { ok: false, error: "This licence key has been withdrawn. Message us if you think that is a mistake." };
  data.license = { key: clean, activatedAt: Date.now() };
  save();
  return { ok: true, name: result.record.name };
}

// The payment page, or a WhatsApp or email message to the seller, with this PC's code filled in. Razorpay fills a
// page's field from the address: its name in lower case with underscores (device_code, app).
function contactLink(kind) {
  if (kind === "pay" && SELLER.payPage) return `${SELLER.payPage}?device_code=${encodeURIComponent(pc)}&app=${encodeURIComponent("PowerBeat X for Windows")}`;
  const text = `Hi! I'd like to buy PowerBeat X (${SELLER.price}).\nMy PC code: ${pc}\nPayment reference: `;
  if (kind === "whatsapp") return `https://wa.me/${SELLER.whatsapp}?text=${encodeURIComponent(text)}`;
  return `mailto:${SELLER.email}?subject=${encodeURIComponent("PowerBeat X licence")}&body=${encodeURIComponent(text)}`;
}

module.exports = { EDITION, PRODUCT, KEY_FORMAT, TRIAL_MS, initLicense, licenceData, licenseStatus, licenseLocked, updateKey, activateLicense, contactLink, refreshRevocations };
