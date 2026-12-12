// Measures how loud a song sounds (integrated loudness, ITU-R BS.1770) away from the window.
// In: { id, rate, channels: one Float32Array per channel }. Out: { id, loud: LUFS or null for silence, peak: 0..1 }.
// The two filters of the standard, worked out for the sample rate: a treble shelf, then a low cut (as in libebur128).
function filters(rate) {
  let K = Math.tan(Math.PI * 1681.974450955533 / rate), Q = 0.7071752369554196, Vh = Math.pow(10, 3.999843853973347 / 20), Vb = Math.pow(Vh, 0.4996667741545416);
  let d = 1 + K / Q + K * K;
  const shelf = [(Vh + Vb * K / Q + K * K) / d, 2 * (K * K - Vh) / d, (Vh - Vb * K / Q + K * K) / d, 2 * (K * K - 1) / d, (1 - K / Q + K * K) / d];
  K = Math.tan(Math.PI * 38.13547087602444 / rate); Q = 0.5003270373238773; d = 1 + K / Q + K * K;
  return { shelf, cut: [2 * (K * K - 1) / d, (1 - K / Q + K * K) / d] };
}
function energy(x, steps, STEP, f) { // weighted energy of each 100 ms
  const out = new Float64Array(steps), [a0, a1, a2, a3, a4] = f.shelf, [c3, c4] = f.cut;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0, z1 = 0, z2 = 0, peak = 0, i = 0;
  for (let s = 0; s < steps; s++) {
    let sum = 0;
    for (const end = i + STEP; i < end; i++) {
      const v = x[i], y = a0 * v + a1 * x1 + a2 * x2 - a3 * y1 - a4 * y2, z = y - 2 * y1 + y2 - c3 * z1 - c4 * z2;
      x2 = x1; x1 = v; y2 = y1; y1 = y; z2 = z1; z1 = z; sum += z * z;
      const p = v < 0 ? -v : v; if (p > peak) peak = p;
    }
    out[s] = sum / STEP;
  }
  return { out, peak };
}
const lufs = (e) => -0.691 + 10 * Math.log10(e), mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
self.onmessage = ({ data: { id, rate, channels } }) => {
  const STEP = Math.round(rate / 10), f = filters(rate), steps = Math.floor(channels[0].length / STEP), parts = channels.map((c) => energy(c, steps, STEP, f)), twice = channels.length === 1 ? 2 : 1; // mono plays on both speakers
  let blocks = [];
  for (let s = 0; s + 4 <= steps; s++) {
    let e = 0;
    for (const p of parts) e += (p.out[s] + p.out[s + 1] + p.out[s + 2] + p.out[s + 3]) / 4;
    if (e > 0 && lufs(e * twice) > -70) blocks.push(e * twice);
  }
  if (blocks.length) { const gate = lufs(mean(blocks)) - 10; blocks = blocks.filter((e) => lufs(e) > gate); } // quiet passages don't count
  self.postMessage({ id, loud: blocks.length ? Math.round(lufs(mean(blocks)) * 100) / 100 : null, peak: Math.max(0, ...parts.map((p) => p.peak)) });
};
