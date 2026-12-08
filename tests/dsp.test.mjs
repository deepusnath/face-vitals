// Synthetic-signal tests: run with `node tests/dsp.test.mjs`
import { analyze } from '../js/vitals.js';

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}
function gauss(rand) {
  return Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
}

/** Fake a 40 s face recording with a known pulse and breathing pattern. */
function synth({ hr, br, rsa = 4, noise = 0.0008, seconds = 40, seed = 1, drift = 0.02 }) {
  const rand = rng(seed);
  const samples = [];
  let t = 0, phase = 0;
  while (t < seconds) {
    t += 1 / 30 + (rand() - 0.5) * 0.008; // frame jitter
    const breath = Math.sin(2 * Math.PI * (br / 60) * t);
    const inst = hr / 60 + (rsa / 60) * breath; // respiratory sinus arrhythmia
    phase += 2 * Math.PI * inst * (1 / 30);
    const p = Math.sin(phase) + 0.35 * Math.sin(2 * phase - 0.6) + 0.05 * gauss(rand);
    const pulseAmp = 1 + 0.15 * breath;
    const light = 1 + drift * Math.sin(2 * Math.PI * 0.05 * t) + 0.004 * breath; // illumination drift
    const pr = p * pulseAmp;
    samples.push({
      t,
      r: 180 * light * (1 + 0.0012 * pr + noise * gauss(rand)),
      g: 120 * light * (1 + 0.0030 * pr + noise * gauss(rand)),
      b: 100 * light * (1 + 0.0008 * pr + noise * gauss(rand)),
      y: 0.5 + 0.002 * breath + 0.0005 * gauss(rand),
      motion: 0.001,
      lum: 140,
    });
  }
  return samples;
}

const cases = [
  { hr: 72, br: 15 },
  { hr: 58, br: 12 },
  { hr: 95, br: 18 },
  { hr: 110, br: 22, noise: 0.0012 },
  { hr: 66, br: 9, rsa: 6 },
];

let fail = 0;
for (const [i, c] of cases.entries()) {
  const res = analyze(synth({ ...c, seed: i + 7 }));
  const hrErr = Math.abs(res.heartRate - c.hr);
  const brErr = Math.abs(res.respRate - c.br);
  const ok = hrErr <= 2 && brErr <= 2 && Number.isFinite(res.hrv) && Number.isFinite(res.stress);
  if (!ok) fail++;
  console.log(
    `${ok ? 'PASS' : 'FAIL'}  HR ${c.hr} -> ${res.heartRate.toFixed(1)}  BR ${c.br} -> ${res.respRate.toFixed(1)}  ` +
    `HRV ${res.hrv.toFixed(1)} ms  SI ${res.stress.toFixed(1)}  SNR ${res.snr.toFixed(1)} dB (${res.method}, ${res.quality})  beats ${res.beats}`,
  );
}

// A flat, noise-only recording should come back with low quality, not a confident number.
const flat = synth({ hr: 72, br: 15, seed: 99 }).map((s) => ({ ...s, r: 180 + Math.random(), g: 120 + Math.random(), b: 100 + Math.random() }));
const fr = analyze(flat);
const flatOk = fr.quality === 'Low';
if (!flatOk) fail++;
console.log(`${flatOk ? 'PASS' : 'FAIL'}  noise-only recording flagged as ${fr.quality} quality (SNR ${fr.snr.toFixed(1)} dB)`);

process.exit(fail ? 1 : 0);
