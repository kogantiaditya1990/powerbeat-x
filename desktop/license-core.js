// Signed licence keys, shared by every product. A key is "<PREFIX>.<record>.<signature>": a small JSON record
// ({ id, product, name, pc, issued }) signed with that product's private key, which never leaves the
// seller's PC. Each app holds only its product's public key, so nobody else can make keys, and a key for one
// product can't unlock another. Keys are tied to one PC by a short code from Windows' machine id.
// Algorithms: 'ed25519' (Electron apps) or 'ecdsa-p256' (raw 64-byte r||s, which .NET verifies natively).
const crypto = require('crypto');

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32: no I, L, O or U to misread

// A PC's code, e.g. "7F3K-92XQ". salt is the product's (Reminder Companion's is "reminder-companion").
function machineCode(machineId, salt) {
  const hash = crypto.createHash('sha256').update(`${salt}:${String(machineId).trim().toLowerCase()}`).digest();
  let out = '';
  let value = 0;
  let bits = 0;
  for (const byte of hash.subarray(0, 5)) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >> (bits - 5)) & 31];
      bits -= 5;
      value &= (1 << bits) - 1;
    }
  }
  return `${out.slice(0, 4)}-${out.slice(4, 8)}`;
}

// Tidies a typed code: any case, spaces or dashes, and the letters people confuse with digits.
function normalizeCode(code) {
  const raw = String(code || '')
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  return raw.length === 8 && [...raw].every((c) => ALPHABET.includes(c)) ? `${raw.slice(0, 4)}-${raw.slice(4)}` : null;
}

const SIGNERS = {
  ed25519: {
    generate: () => crypto.generateKeyPairSync('ed25519'),
    sign: (data, key) => crypto.sign(null, data, key),
    verify: (data, key, sig) => sig.length === 64 && crypto.verify(null, data, key, sig),
  },
  'ecdsa-p256': {
    generate: () => crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }),
    sign: (data, key) => crypto.sign('sha256', data, { key, dsaEncoding: 'ieee-p1363' }),
    verify: (data, key, sig) => sig.length === 64 && crypto.verify('sha256', data, { key, dsaEncoding: 'ieee-p1363' }, sig),
  },
};

const signer = (algorithm) => {
  if (!SIGNERS[algorithm]) throw new Error(`Unknown algorithm: ${algorithm}`);
  return SIGNERS[algorithm];
};

const generateKeys = (algorithm) => signer(algorithm).generate();

function signLicense(record, privateKey, { prefix, algorithm }) {
  const payload = Buffer.from(JSON.stringify(record));
  return `${prefix}.${payload.toString('base64url')}.${signer(algorithm).sign(payload, privateKey).toString('base64url')}`;
}

// The record inside a key, if it's this product's and was signed by its key: { ok, record } or { ok: false, reason }.
function readLicense(key, publicKey, { prefix, algorithm }) {
  const parts = String(key || '')
    .replace(/\s+/g, '')
    .split('.');
  if (parts.length !== 3 || parts[0] !== prefix || !parts[1] || !parts[2]) return { ok: false, reason: 'format' };
  const payload = Buffer.from(parts[1], 'base64url');
  let signed = false;
  try {
    signed = signer(algorithm).verify(payload, publicKey, Buffer.from(parts[2], 'base64url'));
  } catch {
    signed = false;
  }
  if (!signed) return { ok: false, reason: 'signature' };
  try {
    return { ok: true, record: JSON.parse(payload.toString('utf8')) };
  } catch {
    return { ok: false, reason: 'format' };
  }
}

function checkLicense(key, publicKey, code, options) {
  const result = readLicense(key, publicKey, options);
  if (!result.ok) return result;
  if (normalizeCode(result.record.pc) !== normalizeCode(code)) return { ok: false, reason: 'other-pc', record: result.record };
  return result;
}

module.exports = { machineCode, normalizeCode, generateKeys, signLicense, readLicense, checkLicense };
