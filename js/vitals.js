// Turns raw per-frame skin-colour samples into vitals, ranges and a wellness score.
import {
  resample, bandpass, pos, spectrum, dominantFrequency, findPeaks, cleanIntervals,
  hrvMetrics, stressIndex, evenSeries, detrend, zscore, median, mean,
} from './dsp.js';

export const FS = 30;

/**
 * samples: [{t, r, g, b, y, motion, lum}] with t in seconds.
 * Returns everything the report needs, including the cleaned pulse waveform.
 */
export function analyze(samples) {
  const s = samples.filter((x) => x.r > 0);
  if (s.length < FS * 15) throw new Error('Not enough face data was captured. Keep your face inside the guide and try again.');
  const t = s.map((x) => x.t);
  const r = resample(t, s.map((x) => x.r), FS);
  const g = resample(t, s.map((x) => x.g), FS);
  const b = resample(t, s.map((x) => x.b), FS);
  const y = resample(t, s.map((x) => x.y), FS);
  const skip = FS; // drop the first second while auto-exposure settles
  const R = r.slice(skip), G = g.slice(skip), B = b.slice(skip), Y = y.slice(skip);
  const duration = R.length / FS;

  // Two pulse candidates: POS (robust to lighting) and plain green. Keep the cleaner one.
  const posSig = bandpass(pos(R, G, B, FS), FS, 0.7, 3.5);
  const greenSig = bandpass(Float64Array.from(G, (v, i) => -v / (mean(G) || 1)), FS, 0.7, 3.5);
  const cands = [
    { name: 'POS', sig: posSig },
    { name: 'Green', sig: greenSig },
  ].map((c) => ({ ...c, peak: dominantFrequency(spectrum(c.sig, FS), 0.7, 3.5) }));
  cands.sort((p, q) => q.peak.snr - p.peak.snr);
  const best = cands[0];
  const pulse = zscore(best.sig);
  const hrHz = best.peak.freq;
  const heartRate = hrHz * 60;

  // Beat detection for heart-rate variability and stress.
  const peaks = findPeaks(pulse, Math.max(3, Math.round((0.6 * FS) / hrHz)));
  const ibis = cleanIntervals(peaks, FS, hrHz);
  const hrv = hrvMetrics(ibis);
  const stress = stressIndex(ibis);

  // Breathing: fuse four respiratory surrogates in the 6-30 breaths/min band.
  const RF = 4;
  const t0 = 0, t1 = duration;
  const decim = (x) => resample(Array.from(x, (_, i) => i / FS), Array.from(x), RF);
  const surrogates = [];
  if (ibis.length > 8) {
    surrogates.push({ name: 'beat intervals', x: evenSeries(ibis.map((q) => q.t), ibis.map((q) => q.ibi), RF, t0, t1) });
    const ap = peaks.filter((p) => p.index > 0);
    surrogates.push({ name: 'pulse amplitude', x: evenSeries(ap.map((p) => p.index / FS), ap.map((p) => p.amp), RF, t0, t1) });
  }
  surrogates.push({ name: 'skin baseline', x: decim(Float64Array.from(G, (v) => v / (mean(G) || 1))) });
  surrogates.push({ name: 'head motion', x: decim(Y) });
  let fused = null, freqs = null;
  const parts = [];
  for (const sg of surrogates) {
    if (sg.x.length < RF * 12) continue;
    const xs = bandpass(detrend(sg.x, RF * 12), RF, 0.1, 0.5);
    const sp = spectrum(xs, RF, 4096);
    const dom = dominantFrequency(sp, 0.1, 0.5, false);
    let tot = 0;
    for (let k = 0; k < sp.freqs.length; k++) if (sp.freqs[k] >= 0.1 && sp.freqs[k] <= 0.5) tot += sp.power[k];
    const w = dom.prominence ** 2;
    parts.push({ name: sg.name, rate: dom.freq * 60, weight: w });
    if (!fused) { fused = new Float64Array(sp.power.length); freqs = sp.freqs; }
    for (let k = 0; k < sp.power.length; k++) fused[k] += (w * sp.power[k]) / (tot || 1);
  }
  let respRate = NaN, respConf = 0;
  if (fused) {
    const dom = dominantFrequency({ freqs, power: fused }, 0.1, 0.5, false);
    respRate = dom.freq * 60;
    respConf = dom.prominence;
  }

  const motion = mean(s.map((x) => x.motion));
  const lum = mean(s.map((x) => x.lum));
  const snr = best.peak.snr;
  const quality = snr >= 3 && motion < 0.004 ? 'High' : snr >= 0 ? 'Medium' : 'Low';

  return {
    takenAt: new Date().toISOString(),
    duration,
    heartRate,
    respRate,
    respConfidence: respConf,
    hrv: hrv ? hrv.rmssd : NaN,
    sdnn: hrv ? hrv.sdnn : NaN,
    stress,
    beats: hrv ? hrv.beats : peaks.length,
    method: best.name,
    snr,
    quality,
    motion,
    lum,
    pulse: Array.from(pulse.slice(-FS * 12), (v) => +v.toFixed(3)), // last 12 s for the chart
    ibis: ibis.map((q) => Math.round(q.ibi)),
    respParts: parts,
  };
}

/** Live heart-rate estimate from the most recent window (for the scan screen). */
export function liveHeartRate(samples, windowSec = 10) {
  const s = samples.filter((x) => x.r > 0);
  if (s.length < FS * 6) return null;
  const tEnd = s[s.length - 1].t;
  const w = s.filter((x) => x.t >= tEnd - windowSec);
  const t = w.map((x) => x.t);
  const R = resample(t, w.map((x) => x.r), FS);
  const G = resample(t, w.map((x) => x.g), FS);
  const B = resample(t, w.map((x) => x.b), FS);
  const sig = bandpass(pos(R, G, B, FS), FS, 0.7, 3.5);
  const d = dominantFrequency(spectrum(sig, FS), 0.7, 3.5);
  return { bpm: d.freq * 60, snr: d.snr, wave: Array.from(zscore(sig).slice(-FS * 5)) };
}

// ---------- Reference ranges (resting adult, general wellness) ----------

export const VITALS = [
  {
    key: 'heartRate', label: 'Heart rate', unit: 'bpm', group: 'Heart', digits: 0,
    scale: [40, 130],
    bands: [
      { to: 50, label: 'Low', tone: 'warn' },
      { to: 90, label: 'Normal', tone: 'good' },
      { to: 100, label: 'Slightly high', tone: 'warn' },
      { to: Infinity, label: 'High', tone: 'bad' },
    ],
    about: 'Beats per minute, read from tiny colour changes in your skin as blood pulses through it. A resting adult is usually between 60 and 100; fitter people sit lower.',
  },
  {
    key: 'respRate', label: 'Breathing rate', unit: 'br/min', group: 'Breathing', digits: 0,
    scale: [4, 32],
    bands: [
      { to: 10, label: 'Low', tone: 'warn' },
      { to: 20, label: 'Normal', tone: 'good' },
      { to: 24, label: 'Slightly high', tone: 'warn' },
      { to: Infinity, label: 'High', tone: 'bad' },
    ],
    about: 'Breaths per minute, estimated from how your pulse timing, pulse strength, skin tone and head position rise and fall with each breath. 12 to 20 is typical at rest.',
  },
  {
    key: 'hrv', label: 'Heart rate variability', unit: 'ms', group: 'Recovery', digits: 0,
    scale: [0, 100],
    bands: [
      { to: 20, label: 'Low', tone: 'bad' },
      { to: 30, label: 'Fair', tone: 'warn' },
      { to: Infinity, label: 'Good', tone: 'good' },
    ],
    about: 'RMSSD: how much the gap between heartbeats varies. Higher usually means your body is rested and recovering well. It falls with age, poor sleep, illness and stress.',
  },
  {
    key: 'stress', label: 'Stress index', unit: '', group: 'Stress', digits: 1,
    scale: [0, 30],
    bands: [
      { to: 7, label: 'Relaxed', tone: 'good' },
      { to: 12, label: 'Normal', tone: 'good' },
      { to: 20, label: 'Elevated', tone: 'warn' },
      { to: Infinity, label: 'High', tone: 'bad' },
    ],
    about: 'Baevsky stress index (square-root scale, as used by Kubios HRV). It rises when your heartbeat becomes very regular, a sign the "fight or flight" system is in charge. 7 to 12 is typical at rest.',
  },
  {
    key: 'vo2max', label: 'VO₂ max (estimate)', unit: 'ml/kg/min', group: 'Fitness', digits: 1, needsProfile: true,
    scale: (p) => [Math.max(10, vo2Cuts(p)[0] - 14), vo2Cuts(p)[2] + 12],
    bands: (p) => {
      const [low, fair, good] = vo2Cuts(p);
      return [
        { to: low, label: 'Low', tone: 'bad' },
        { to: fair, label: 'Fair', tone: 'warn' },
        { to: good, label: 'Good', tone: 'good' },
        { to: Infinity, label: 'Excellent', tone: 'good' },
      ];
    },
    about: 'Cardio fitness: the most oxygen your body can use during hard exercise. Estimated with the heart-rate ratio method (Uth et al., 2004): 15.3 × your predicted maximum heart rate ÷ your resting heart rate from this scan. Ranges are for your age and sex. Typical error is about ±5; only a treadmill test with breath analysis measures it properly.',
  },
  {
    key: 'bodyFat', label: 'Body fat (estimate)', unit: '%', group: 'Body', digits: 1, needsProfile: true,
    scale: (p) => (p?.sex === 'female' ? [10, 50] : [5, 40]),
    bands: (p) => {
      const [lo, hi, obese] = fatCuts(p);
      return [
        { to: lo, label: 'Low', tone: 'warn' },
        { to: hi, label: 'Healthy', tone: 'good' },
        { to: obese, label: 'Elevated', tone: 'warn' },
        { to: Infinity, label: 'High', tone: 'bad' },
      ];
    },
    about: 'Worked out from your BMI, age and sex with the Deurenberg formula, not read from the camera. Healthy ranges follow Gallagher et al. (2000) for your age and sex. It can be off by several points, especially for very muscular people; a body-composition scale or DEXA scan is more accurate.',
  },
];

// Approximate cardio-fitness norms (Cooper Institute style): [low below, fair below, good below]
function vo2Cuts(p) {
  const age = p?.age || 40;
  const male = [[29, 38, 42, 48], [39, 36, 40, 45], [49, 34, 38, 43], [59, 31, 35, 40], [Infinity, 28, 32, 37]];
  const female = [[29, 32, 36, 41], [39, 30, 34, 39], [49, 28, 32, 37], [59, 25, 29, 34], [Infinity, 22, 26, 31]];
  const row = (p?.sex === 'female' ? female : male).find((r) => age <= r[0]);
  return row.slice(1);
}

// Healthy body-fat ranges by age and sex (Gallagher et al., 2000): [healthy from, overweight from, obese from]
function fatCuts(p) {
  const age = p?.age || 40;
  const f = p?.sex === 'female';
  if (age < 40) return f ? [21, 33, 39] : [8, 20, 25];
  if (age < 60) return f ? [23, 34, 40] : [11, 22, 28];
  return f ? [24, 36, 42] : [13, 25, 30];
}

export function profileComplete(p) {
  return !!p && p.age >= 18 && p.age <= 100 && (p.sex === 'male' || p.sex === 'female')
    && p.heightCm >= 120 && p.heightCm <= 230 && p.weightKg >= 30 && p.weightKg <= 250;
}

/** Profile-based estimates: BMI, body fat (Deurenberg 1991) and VO2 max (heart-rate ratio, Uth 2004). */
export function derivedVitals(res, p) {
  if (!profileComplete(p)) return { bmi: NaN, bodyFat: NaN, vo2max: NaN, hrMax: NaN };
  const bmi = p.weightKg / (p.heightCm / 100) ** 2;
  const bodyFat = 1.2 * bmi + 0.23 * p.age - 10.8 * (p.sex === 'male' ? 1 : 0) - 5.4;
  const hrMax = 208 - 0.7 * p.age; // Tanaka et al., 2001
  const hr = res.heartRate;
  const vo2max = Number.isFinite(hr) && hr >= 40 && hr <= 120 && res.quality !== 'Low' ? 15.3 * (hrMax / hr) : NaN;
  return { bmi, bodyFat: Math.max(3, bodyFat), vo2max, hrMax };
}

export function bmiBand(bmi) {
  if (!Number.isFinite(bmi)) return '';
  return bmi < 18.5 ? 'Underweight' : bmi < 25 ? 'Healthy' : bmi < 30 ? 'Overweight' : 'Obese';
}

export function bandsOf(def, p) { return typeof def.bands === 'function' ? def.bands(p) : def.bands; }
export function scaleOf(def, p) { return typeof def.scale === 'function' ? def.scale(p) : def.scale; }

export function bandFor(def, v, p) {
  if (!Number.isFinite(v)) return { label: def.needsProfile && !profileComplete(p) ? 'Add profile' : 'No reading', tone: 'none' };
  const bands = bandsOf(def, p);
  return bands.find((b) => v < b.to) || bands[bands.length - 1];
}

/** 0-100 wellness score: share of vitals in a healthy band, weighted, with partial credit. */
export function wellnessScore(res) {
  const p = res.profile;
  const weights = { heartRate: 25, respRate: 15, hrv: 20, stress: 20, vo2max: 10, bodyFat: 10 };
  const credit = { good: 1, warn: 0.55, bad: 0.15 };
  let got = 0, max = 0;
  const bands = VITALS.map((d) => bandFor(d, res[d.key], p));
  VITALS.forEach((def, i) => {
    if (bands[i].tone === 'none') return;
    max += weights[def.key];
    got += weights[def.key] * credit[bands[i].tone];
  });
  const score = max ? Math.round((got / max) * 100) : 0;
  const inRange = bands.filter((b) => b.tone === 'good').length;
  const measured = bands.filter((b) => b.tone !== 'none').length;
  const verdict = score >= 85 ? 'You are in great shape today' : score >= 70 ? 'You are doing well' : score >= 50 ? 'A few readings need attention' : 'Your body seems under strain right now';
  return { score, inRange, measured, verdict };
}

export { median };
