// Signal-processing primitives for camera-based photoplethysmography (rPPG).
// Pure functions, no DOM: safe to unit test in Node.

export const mean = (a) => a.reduce((s, v) => s + v, 0) / (a.length || 1);

export function std(a) {
  const m = mean(a);
  return Math.sqrt(mean(a.map((v) => (v - m) ** 2)));
}

export function median(a) {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}

export function percentile(a, p) {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const i = (s.length - 1) * p;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return s[lo] + (s[hi] - s[lo]) * (i - lo);
}

/** Resample irregular samples (t in seconds) onto a uniform grid at fs Hz. */
export function resample(t, x, fs) {
  const n = Math.floor((t[t.length - 1] - t[0]) * fs) + 1;
  const out = new Float64Array(n);
  let j = 0;
  for (let i = 0; i < n; i++) {
    const ti = t[0] + i / fs;
    while (j < t.length - 2 && t[j + 1] < ti) j++;
    const dt = t[j + 1] - t[j] || 1e-9;
    const f = Math.min(1, Math.max(0, (ti - t[j]) / dt));
    out[i] = x[j] + (x[j + 1] - x[j]) * f;
  }
  return out;
}

/** Remove slow drift with a centred moving average of `win` samples. */
export function detrend(x, win) {
  const n = x.length;
  const out = new Float64Array(n);
  const half = Math.max(1, Math.floor(win / 2));
  const cs = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) cs[i + 1] = cs[i] + x[i];
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - half);
    const b = Math.min(n, i + half + 1);
    out[i] = x[i] - (cs[b] - cs[a]) / (b - a);
  }
  return out;
}

export function zscore(x) {
  const m = mean(x);
  const s = std(x) || 1;
  return Float64Array.from(x, (v) => (v - m) / s);
}

// ---------- Filtering (RBJ biquads, run forward and backward for zero phase) ----------

function biquad(type, f0, fs, q = Math.SQRT1_2) {
  const w = (2 * Math.PI * f0) / fs;
  const cos = Math.cos(w);
  const alpha = Math.sin(w) / (2 * q);
  let b0, b1, b2;
  if (type === 'low') {
    b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2;
  } else {
    b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2;
  }
  const a0 = 1 + alpha;
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: (-2 * cos) / a0, a2: (1 - alpha) / a0 };
}

function runBiquad(c, x) {
  const y = new Float64Array(x.length);
  let x1 = x[0], x2 = x[0], y1 = x[0], y2 = x[0];
  if (c.b0 + c.b1 + c.b2 < 0.5) { y1 = 0; y2 = 0; } // high-pass: steady state is 0
  for (let i = 0; i < x.length; i++) {
    const v = c.b0 * x[i] + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}

function filtfilt(stages, x) {
  let y = Float64Array.from(x);
  for (const s of stages) y = runBiquad(s, y);
  y.reverse();
  for (const s of stages) y = runBiquad(s, y);
  return y.reverse();
}

/** Zero-phase band-pass (4th order each side, applied forward and backward). */
export function bandpass(x, fs, lo, hi) {
  const stages = [biquad('high', lo, fs), biquad('high', lo, fs), biquad('low', hi, fs), biquad('low', hi, fs)];
  // pad with reflected signal to tame edge transients
  const pad = Math.min(x.length - 1, Math.round(fs / lo));
  const ext = new Float64Array(x.length + 2 * pad);
  for (let i = 0; i < pad; i++) {
    ext[i] = 2 * x[0] - x[pad - i];
    ext[ext.length - 1 - i] = 2 * x[x.length - 1] - x[x.length - 1 - (pad - i)];
  }
  ext.set(x, pad);
  return filtfilt(stages, ext).slice(pad, pad + x.length);
}

// ---------- Spectrum ----------

function fftInPlace(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

/** Hann-windowed, zero-padded power spectrum. Returns {freqs, power}. */
export function spectrum(x, fs, minBins = 8192) {
  const n = x.length;
  let size = 1;
  while (size < Math.max(n * 4, minBins)) size <<= 1;
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  const m = mean(x);
  for (let i = 0; i < n; i++) re[i] = (x[i] - m) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
  fftInPlace(re, im);
  const half = size / 2;
  const freqs = new Float64Array(half);
  const power = new Float64Array(half);
  for (let k = 0; k < half; k++) {
    freqs[k] = (k * fs) / size;
    power[k] = re[k] * re[k] + im[k] * im[k];
  }
  return { freqs, power };
}

/** Strongest peak of a spectrum inside [lo, hi] Hz, with SNR (dB) and a 0..1 prominence. */
export function dominantFrequency(spec, lo, hi, harmonic = true) {
  const { freqs, power } = spec;
  let best = -1, bestP = -Infinity;
  let total = 0;
  const inBand = [];
  for (let k = 0; k < freqs.length; k++) {
    if (freqs[k] < lo || freqs[k] > hi) continue;
    inBand.push(k);
    total += power[k];
    if (power[k] > bestP) { bestP = power[k]; best = k; }
  }
  if (best < 0) return { freq: NaN, snr: -Infinity, prominence: 0 };
  // parabolic interpolation for sub-bin accuracy
  let f = freqs[best];
  if (best > 0 && best < freqs.length - 1) {
    const a = power[best - 1], b = power[best], c = power[best + 1];
    const d = (a - 2 * b + c);
    if (d !== 0) f += (0.5 * (a - c) / d) * (freqs[1] - freqs[0]);
  }
  const bw = 0.1 * (hi > 1 ? 1 : 0.5); // signal window half-width in Hz
  let sig = 0;
  for (const k of inBand) {
    const fk = freqs[k];
    if (Math.abs(fk - f) <= bw || (harmonic && Math.abs(fk - 2 * f) <= bw)) sig += power[k];
  }
  const noise = Math.max(total - sig, 1e-12);
  return { freq: f, snr: 10 * Math.log10(sig / noise), prominence: total ? sig / total : 0 };
}

// ---------- rPPG: Plane-Orthogonal-to-Skin (Wang et al., 2017) ----------

/** POS pulse extraction from mean R, G, B traces sampled uniformly at fs. */
export function pos(r, g, b, fs, winSec = 1.6) {
  const n = r.length;
  const l = Math.max(2, Math.round(winSec * fs));
  const h = new Float64Array(n);
  for (let start = 0; start + l <= n; start++) {
    let mr = 0, mg = 0, mb = 0;
    for (let i = start; i < start + l; i++) { mr += r[i]; mg += g[i]; mb += b[i]; }
    mr /= l; mg /= l; mb /= l;
    if (!mr || !mg || !mb) continue;
    const s1 = new Float64Array(l), s2 = new Float64Array(l);
    for (let i = 0; i < l; i++) {
      const cr = r[start + i] / mr, cg = g[start + i] / mg, cb = b[start + i] / mb;
      s1[i] = cg - cb;
      s2[i] = -2 * cr + cg + cb;
    }
    const alpha = std(s1) / (std(s2) || 1e-9);
    const seg = new Float64Array(l);
    for (let i = 0; i < l; i++) seg[i] = s1[i] + alpha * s2[i];
    const m = mean(seg);
    for (let i = 0; i < l; i++) h[start + i] += seg[i] - m;
  }
  return h;
}

// ---------- Beats ----------

/** Local maxima at least minDist samples apart, refined with parabolic interpolation. */
export function findPeaks(x, minDist) {
  const cand = [];
  for (let i = 1; i < x.length - 1; i++) {
    if (x[i] > x[i - 1] && x[i] >= x[i + 1] && x[i] > 0) cand.push(i);
  }
  // keep the tallest peak in each neighbourhood
  cand.sort((a, b) => x[b] - x[a]);
  const taken = new Uint8Array(x.length);
  const peaks = [];
  for (const i of cand) {
    let ok = true;
    for (let k = Math.max(0, i - minDist + 1); k < Math.min(x.length, i + minDist); k++) {
      if (taken[k]) { ok = false; break; }
    }
    if (!ok) continue;
    taken[i] = 1;
    const a = x[i - 1], b = x[i], c = x[i + 1];
    const d = a - 2 * b + c;
    const off = d ? (0.5 * (a - c)) / d : 0;
    peaks.push({ index: i + off, amp: b });
  }
  return peaks.sort((p, q) => p.index - q.index);
}

/** Inter-beat intervals (ms) with outliers relative to the expected beat period removed. */
export function cleanIntervals(peaks, fs, expectedHz) {
  const raw = [];
  for (let i = 1; i < peaks.length; i++) {
    raw.push({ t: peaks[i].index / fs, ibi: ((peaks[i].index - peaks[i - 1].index) / fs) * 1000 });
  }
  const ref = expectedHz ? 1000 / expectedHz : median(raw.map((r) => r.ibi));
  const kept = raw.filter((r) => Math.abs(r.ibi - ref) / ref < 0.3);
  // successive-difference filter: drop isolated jumps > 25% (missed or extra beats)
  const out = [];
  for (let i = 0; i < kept.length; i++) {
    const prev = out.length ? out[out.length - 1].ibi : ref;
    if (Math.abs(kept[i].ibi - prev) / prev < 0.25) out.push(kept[i]);
  }
  return out;
}

export function hrvMetrics(ibis) {
  const v = ibis.map((r) => r.ibi);
  if (v.length < 6) return null;
  const diffs = [];
  for (let i = 1; i < v.length; i++) diffs.push(v[i] - v[i - 1]);
  const rmssd = Math.sqrt(mean(diffs.map((d) => d * d)));
  const sdnn = std(v);
  const pnn50 = (diffs.filter((d) => Math.abs(d) > 50).length / diffs.length) * 100;
  return { rmssd, sdnn, pnn50, meanIbi: mean(v), beats: v.length + 1 };
}

/**
 * Baevsky stress index, reported as its square root (the convention used by Kubios HRV),
 * so typical resting values fall roughly between 7 and 12.
 */
export function stressIndex(ibis) {
  const v = ibis.map((r) => r.ibi);
  if (v.length < 6) return NaN;
  const bin = 50; // ms
  const hist = new Map();
  for (const x of v) {
    const k = Math.round(x / bin);
    hist.set(k, (hist.get(k) || 0) + 1);
  }
  let modeK = 0, modeC = 0;
  for (const [k, c] of hist) if (c > modeC) { modeC = c; modeK = k; }
  const mo = (modeK * bin) / 1000; // s
  const amo = (modeC / v.length) * 100; // %
  const mxdmn = Math.max((percentile(v, 0.97) - percentile(v, 0.03)) / 1000, 0.02); // s, robust range
  const si = amo / (2 * mo * mxdmn);
  return Math.sqrt(si);
}

/** Evenly sample a value series defined at times t (s) at fs Hz between t0 and t1. */
export function evenSeries(t, x, fs, t0, t1) {
  if (t.length < 2) return new Float64Array(0);
  const tt = [t0, ...t, t1];
  const xx = [x[0], ...x, x[x.length - 1]];
  return resample(tt, xx, fs);
}
