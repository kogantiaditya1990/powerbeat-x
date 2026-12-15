// Changes the pitch without changing the speed (Audio > Tone > Pitch). Two read heads move through a short delay
// line at a different speed from the writing; each fades in and out (sin²), and as they are half a window apart their
// gains always add up to one. Simple and light, best for a few semitones either way.
class PitchShift extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [{ name: "ratio", defaultValue: 1, minValue: 0.25, maxValue: 4, automationRate: "k-rate" }]; }
  constructor() {
    super();
    this.W = Math.round(sampleRate * 0.05); // 50 ms window
    this.N = 1 << Math.ceil(Math.log2(this.W * 2 + 4));
    this.buf = [new Float32Array(this.N), new Float32Array(this.N)];
    this.wi = 0;
    this.ph = 0;
  }
  read(b, pos) {
    const m = this.N - 1, i = Math.floor(pos), f = pos - i;
    const a = b[i & m], c = b[(i + 1) & m];
    return a + (c - a) * f;
  }
  process(inputs, outputs, parameters) {
    const inp = inputs[0], out = outputs[0], n = out[0].length, W = this.W, N = this.N, ratio = parameters.ratio[0];
    if (ratio === 1) { // nothing to change: copy straight through
      for (let c = 0; c < out.length; c++) { const x = inp[c] || inp[0]; if (x) out[c].set(x); else out[c].fill(0); }
      return true;
    }
    const step = 1 - ratio;
    for (let s = 0; s < n; s++) {
      const d1 = this.ph, d2 = (this.ph + W / 2) % W;
      const g1 = Math.sin((Math.PI * d1) / W) ** 2, g2 = 1 - g1;
      for (let c = 0; c < out.length && c < 2; c++) {
        const x = inp[c] || inp[0], b = this.buf[c];
        b[this.wi] = x ? x[s] : 0;
        const base = this.wi + N - 1;
        out[c][s] = g1 * this.read(b, base - d1) + g2 * this.read(b, base - d2);
      }
      this.wi = (this.wi + 1) & (N - 1);
      this.ph += step;
      if (this.ph >= W) this.ph -= W; else if (this.ph < 0) this.ph += W;
    }
    return true;
  }
}
registerProcessor("pitch-shift", PitchShift);
