// Synthetic-signal tests: run with `node tests/dsp.test.mjs`
import { analyze, derivedVitals, bandFor, VITALS, wellnessScore } from '../js/vitals.js';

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

// Profile-based estimates against hand-worked values.
const prof = { sex: 'male', age: 44, heightCm: 172, weightKg: 74 };
const d = derivedVitals({ heartRate: 72, quality: 'High' }, prof);
const expVo2 = 15.3 * (208 - 0.7 * 44) / 72;              // 37.66
const expFat = 1.2 * (74 / 1.72 ** 2) + 0.23 * 44 - 10.8 - 5.4; // 23.9
const dOk = Math.abs(d.vo2max - expVo2) < 1e-9 && Math.abs(d.bodyFat - expFat) < 1e-9 && Math.abs(d.bmi - 25.01) < 0.01;
if (!dOk) fail++;
console.log(`${dOk ? 'PASS' : 'FAIL'}  VO2max ${d.vo2max.toFixed(1)}, body fat ${d.bodyFat.toFixed(1)}%, BMI ${d.bmi.toFixed(1)} for 44 y male, 172 cm, 74 kg, HR 72`);
const vDef = VITALS.find((v) => v.key === 'vo2max'), fDef = VITALS.find((v) => v.key === 'bodyFat');
const bandsOk = bandFor(vDef, d.vo2max, prof).label === 'Fair' && bandFor(fDef, d.bodyFat, prof).label === 'Elevated'
  && bandFor(fDef, 30, { ...prof, sex: 'female' }).label === 'Healthy' && bandFor(vDef, NaN, null).label === 'Add profile';
if (!bandsOk) fail++;
console.log(`${bandsOk ? 'PASS' : 'FAIL'}  age/sex ranges: VO2 ${bandFor(vDef, d.vo2max, prof).label}, fat ${bandFor(fDef, d.bodyFat, prof).label}, female 30% ${bandFor(fDef, 30, { ...prof, sex: 'female' }).label}`);
const noP = derivedVitals({ heartRate: 72, quality: 'Low' }, prof);
const lowOk = Number.isNaN(noP.vo2max) && Number.isFinite(noP.bodyFat);
if (!lowOk) fail++;
console.log(`${lowOk ? 'PASS' : 'FAIL'}  VO2 max withheld when the pulse signal is low quality`);

process.exit(fail ? 1 : 0);
