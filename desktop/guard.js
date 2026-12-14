// The page's own licence check (paid edition), separate from the main process's: the extras (Audio screen
// effects, videos, Last.fm, top bar, auto-hide) only work during the free trial, or with a licence key the seller
// signed for this PC, verified here with WebCrypto (ECDSA P-256) against the same public key as license-key.js.
// Patching one check alone isn't enough. A plain script (index.html also runs in a browser, where guard is null).
(() => {
  const PUBLIC_KEY = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEX1bje0e+A+DXS27tR9BVEJpAEfI5/+qPDdlMOlPg1SYB6cfVQ4G6hIiifSvIHyHYwu1BblUwxR48Tsitj++51Q==";
  const bytes = (b64) => Uint8Array.from(atob(b64.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(b64.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
  const code = (pc) => String(pc || "").toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  // guard: null (personal edition) or { until: end of the trial (ms), key, pc, revoked: [licence ids] }.
  // publicKey (SPKI, base64) is only ever swapped by the tests.
  window.licenceAllows = async (guard, publicKey = PUBLIC_KEY) => {
    if (!guard) return true;
    if (Date.now() < guard.until) return true;
    try {
      const [prefix, payload, signature] = String(guard.key || "").split(".");
      if (prefix !== "PB1" || !payload || !signature) return false;
      const key = await crypto.subtle.importKey("spki", bytes(publicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
      const data = bytes(payload);
      if (!(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, bytes(signature), data))) return false;
      const record = JSON.parse(new TextDecoder().decode(data));
      return code(record.pc) === code(guard.pc) && !(guard.revoked || []).includes(record.id);
    } catch {
      return false;
    }
  };
})();
