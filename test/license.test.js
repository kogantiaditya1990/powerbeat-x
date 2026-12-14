const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { machineCode, normalizeCode, generateKeys, signLicense, checkLicense } = require("../desktop/license-core");

const DIR = path.join(__dirname, "..", "desktop");
const FORMAT = { prefix: "PB1", algorithm: "ecdsa-p256" }; // as in license.js
const pc = machineCode("6f1c2b3a-1111-2222-3333-444455556666", "powerbeat-x");
const record = { id: "PB-0001", product: "powerbeat-x", name: "Buyer", pc, issued: "2026-12-14" };
const { privateKey, publicKey } = generateKeys("ecdsa-p256");
const spki = publicKey.export({ type: "spki", format: "der" }).toString("base64");
const key = signLicense(record, privateKey, FORMAT);

// guard.js is a plain page script: run it as the page would, with the browser's WebCrypto.
function loadGuard() {
  const window = {};
  vm.runInNewContext(fs.readFileSync(path.join(DIR, "guard.js"), "utf8"), { window, crypto: globalThis.crypto, atob, TextDecoder, Uint8Array, JSON, String, Date });
  return window.licenceAllows;
}

test("license.js uses the key format the page checks", () => {
  assert.match(fs.readFileSync(path.join(DIR, "license.js"), "utf8"), /KEY_FORMAT = \{ prefix: "PB1", algorithm: "ecdsa-p256" \}/);
  assert.match(fs.readFileSync(path.join(DIR, "guard.js"), "utf8"), /prefix !== "PB1"/);
});

test("PC codes are PowerBeat X's own", () => {
  assert.match(pc, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  assert.notEqual(pc, machineCode("6f1c2b3a-1111-2222-3333-444455556666", "desktop-pet"));
  assert.equal(normalizeCode(pc.toLowerCase().replace("-", " ")), pc);
});

test("the main process accepts a key for this PC only", () => {
  assert.deepEqual(checkLicense(key, publicKey, pc, FORMAT).record, record);
  assert.equal(checkLicense(key, publicKey, machineCode("another-pc", "powerbeat-x"), FORMAT).reason, "other-pc");
  assert.equal(checkLicense(key.replace(/^PB1/, "DP1"), publicKey, pc, FORMAT).reason, "format");
  const forged = signLicense(record, generateKeys("ecdsa-p256").privateKey, FORMAT);
  assert.equal(checkLicense(forged, publicKey, pc, FORMAT).reason, "signature");
});

test("the page (guard.js) agrees: trial, licence, other PC, revoked, forged", async () => {
  const licenceAllows = loadGuard();
  const after = { until: Date.now() - 1000, key, pc, revoked: [] };
  assert.equal(await licenceAllows(null), true, "personal edition");
  assert.equal(await licenceAllows({ ...after, until: Date.now() + 60_000, key: "" }), true, "during the trial");
  assert.equal(await licenceAllows({ ...after, key: "" }), false, "trial over, no key");
  assert.equal(await licenceAllows(after, spki), true, "licensed");
  assert.equal(await licenceAllows({ ...after, pc: pc.toLowerCase() }, spki), true, "any spelling of the PC code");
  assert.equal(await licenceAllows({ ...after, pc: machineCode("another-pc", "powerbeat-x") }, spki), false, "another PC");
  assert.equal(await licenceAllows({ ...after, revoked: ["PB-0001"] }, spki), false, "revoked");
  assert.equal(await licenceAllows(after), false, "signed with another key than the app's");
  const [prefix, , signature] = key.split(".");
  const edited = Buffer.from(JSON.stringify({ ...record, pc: "ZZZZ-ZZZZ" })).toString("base64url");
  assert.equal(await licenceAllows({ ...after, key: `${prefix}.${edited}.${signature}`, pc: "ZZZZ-ZZZZ" }, spki), false, "edited");
});

test("the main process and the page hold the same ECDSA P-256 public key", () => {
  const pem = crypto.createPublicKey(require("../desktop/license-key"));
  const page = /const PUBLIC_KEY = "([^"]+)"/.exec(fs.readFileSync(path.join(DIR, "guard.js"), "utf8"))[1];
  assert.equal(pem.asymmetricKeyType, "ec");
  assert.equal(pem.asymmetricKeyDetails.namedCurve, "prime256v1");
  assert.equal(pem.export({ type: "spki", format: "der" }).toString("base64"), page);
});

test("license-core.js is the License Issuer's own copy", { skip: !fs.existsSync(path.join(__dirname, "..", "..", "LicenseIssuer", "src", "license-core.js")) }, () => {
  const strip = (f) => fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");
  assert.equal(strip(path.join(DIR, "license-core.js")), strip(path.join(__dirname, "..", "..", "LicenseIssuer", "src", "license-core.js")));
});

test("the Licence page has the price and the UPI ID", () => {
  const SELLER = require("../desktop/seller");
  assert.equal(SELLER.upi, "kogantiaditya1@ybl");
  assert.equal(SELLER.price, "₹499");
});
