# Face Vitals

A 40-second face scan that estimates **heart rate, breathing rate, heart rate variability (HRV) and a stress index** from your phone or laptop camera. Everything runs in the browser: video never leaves the device.

**Live app:** https://deepusnath.github.io/face-vitals/

> Wellness estimates only. This is not a medical device and must not be used for diagnosis or treatment.

## How it works

1. **Face tracking.** MediaPipe Face Landmarker (478 points, on-device WebAssembly) finds the face every frame.
2. **Skin sampling.** The mean red, green and blue of three skin regions (forehead and both cheeks) are averaged per frame, after dropping hair, shadow and glare pixels.
3. **Pulse extraction (remote photoplethysmography).** Each heartbeat pushes blood into the skin and changes its colour very slightly. Two extractors run and the cleaner one wins:
   - **POS** (Plane-Orthogonal-to-Skin, Wang et al. 2017), which cancels most lighting changes;
   - the plain **green channel**, which carries the strongest pulse.
   The signal is resampled to 30 Hz and band-passed to 0.7 to 3.5 Hz (42 to 210 bpm).
4. **Heart rate** comes from the strongest spectral peak; its signal-to-noise ratio sets the reported signal quality.
5. **HRV and stress.** Individual beats are detected, outliers removed, and the beat-to-beat intervals give **RMSSD** (HRV) and the **Baevsky stress index** (reported as its square root, as Kubios HRV does; about 7 to 12 is typical at rest).
6. **Breathing rate** fuses four signals that rise and fall with each breath: beat timing (respiratory sinus arrhythmia), pulse strength, skin-tone baseline and tiny head movements.
7. **Wellness score** (0 to 100) weights how many vitals sit in their healthy range.

### Deliberately not included
Blood pressure, SpO₂, body fat and VO₂ max. Camera-only estimates of these need machine-learning models trained and validated against clinical devices. Showing guessed numbers would be misleading.

## Accuracy tips
Face a window or lamp, prop the phone up, stay still and don't talk. Low light, backlighting, movement, heavy makeup and auto-exposure changes all add noise. The report flags low-quality scans.

## Project layout
```
index.html          single-page app (home, scan, report, history)
css/styles.css
js/app.js           screens, scan flow, local history
js/scanner.js       camera, face landmarks, skin-colour sampling
js/vitals.js        analysis pipeline, reference ranges, score
js/dsp.js           filters, FFT, POS, peak detection, HRV maths (pure, testable)
js/report.js        report, charts, history views
vendor/mediapipe/   MediaPipe Tasks Vision runtime + face model (Apache-2.0)
tests/dsp.test.mjs  synthetic-signal tests
```

## Run locally
Any static server works (camera access needs `localhost` or https):
```
python3 -m http.server 8000
# open http://localhost:8000
```
Tests: `node tests/dsp.test.mjs`

## Deploy
Served by GitHub Pages from the `main` branch root. There is no build step.

## Licence
MIT for this project. MediaPipe is Apache-2.0 (see `vendor/mediapipe/LICENSE`).
