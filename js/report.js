// Report and history rendering.
import { VITALS, bandFor, wellnessScore, bandsOf, scaleOf, profileComplete, bmiBand } from './vitals.js';

const TONE_COLOR = { good: '#2e8a57', warn: '#b97a12', bad: '#c83c33', none: '#a5aca8' };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function fmtDate(iso) {
  const d = new Date(iso);
  const day = d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `${day}, ${time}`;
}

export function scoreTone(score) {
  return score >= 70 ? 'good' : score >= 50 ? 'warn' : 'bad';
}

function fmtVal(def, v) {
  return Number.isFinite(v) ? v.toFixed(def.digits) : '--';
}

function scaleBar(def, v, p) {
  const [lo, hi] = scaleOf(def, p).map(Math.round);
  const bands = bandsOf(def, p);
  let prev = lo;
  const segs = bands.map((b) => {
    const to = Math.min(hi, b.to);
    const w = Math.max(0, ((to - prev) / (hi - lo)) * 100);
    prev = to;
    return `<i class="${b.tone}" style="width:${w}%"></i>`;
  }).join('');
  const pos = Number.isFinite(v) ? Math.min(100, Math.max(0, ((v - lo) / (hi - lo)) * 100)) : null;
  const ticks = bands.slice(0, -1).map((b) => b.to).filter((t) => t > lo && t < hi);
  return `
    <div class="scale">${segs}</div>
    ${pos !== null ? `<div class="marker"><b style="left:${pos}%"></b></div>` : ''}
    <div class="scale-labels">${[lo, ...ticks, hi].map((t) => `<span style="left:${((t - lo) / (hi - lo)) * 100}%">${t}</span>`).join('')}</div>`;
}

export function renderReport(res, el) {
  const s = wellnessScore(res);
  const tone = scoreTone(s.score);
  const C = 2 * Math.PI * 84;
  const p = res.profile;
  const hasProfile = profileComplete(p);
  const bands = VITALS.map((d) => bandFor(d, res[d.key], p));
  const lowQ = res.quality === 'Low';

  el.innerHTML = `
    <section class="r-hero">
      <div class="score">
        <svg viewBox="0 0 196 196"><circle class="s-track" cx="98" cy="98" r="84"/><circle class="s-fill" cx="98" cy="98" r="84" stroke="${TONE_COLOR[tone]}" stroke-dasharray="0 ${C}"/></svg>
        <div class="s-num"><b>${s.score}</b><span>Wellness score</span></div>
      </div>
      <h1>${esc(s.verdict)}</h1>
      <div class="r-date">${fmtDate(res.takenAt)}</div>
      <span class="quality-pill tag ${res.quality === 'High' ? 'good' : res.quality === 'Medium' ? 'warn' : 'bad'}">Signal quality: ${res.quality}</span>
    </section>

    ${lowQ ? `<section class="card note" style="border-color:#f2bcb4;background:#fff7f5"><div class="card-title">Weak signal, treat these numbers with caution</div>
      <p>The pulse in your skin was hard to separate from noise. Scan again facing a window or lamp, with your phone propped up and your face still.</p></section>` : ''}

    <section class="card">
      <div class="card-head"><div class="card-title">Vitals overview</div><span class="r-date">${Math.round(res.duration)} s scan</span></div>
      <div class="inrange">${s.inRange}<span>/${s.measured} vitals in range</span></div>
      <div class="segs">${[...bands].filter((b) => b.tone !== 'none').sort((a, b) => ['good', 'warn', 'bad', 'none'].indexOf(a.tone) - ['good', 'warn', 'bad', 'none'].indexOf(b.tone)).map((b) => `<i class="${b.tone}"></i>`).join('')}</div>
    </section>

    ${!hasProfile ? `<section class="card note profile-cta">
      <div class="card-title">Add your details to see VO₂ max and body fat</div>
      <p>Age, sex, height and weight turn this scan into a cardio-fitness and body-fat estimate, with ranges for your age. Saved on this device only.</p>
      <button class="primary" data-act="profile" style="margin-top:12px">Add my details</button>
    </section>` : ''}

    <section class="card">
      ${VITALS.map((d, i) => `
        <div class="vital">
          <div class="v-row">
            <div><div class="v-label">${d.label}</div><div class="v-value">${fmtVal(d, res[d.key])}<small>${d.unit}</small></div></div>
            <span class="tag ${bands[i].tone}">${bands[i].label}</span>
          </div>
          ${d.needsProfile && !hasProfile
            ? `<button class="ghost small" data-act="profile" style="margin-top:10px">Add age, height &amp; weight</button>`
            : scaleBar(d, res[d.key], p)}
          <details class="about"><summary>What this means</summary><p>${esc(d.about)}</p></details>
        </div>`).join('')}
    </section>

    <section class="card">
      <div class="card-title">Your pulse wave</div>
      <canvas class="chart" id="pulseChart"></canvas>
      <div class="chart-note">The last 12 seconds of blood-volume changes picked up from your forehead and cheeks. Each peak is one heartbeat.</div>
    </section>

    ${res.ibis.length > 4 ? `<section class="card">
      <div class="card-title">Beat-to-beat timing</div>
      <canvas class="chart tall" id="ibiChart"></canvas>
      <div class="chart-note">Time between heartbeats (ms). A gentle wave that follows your breathing is a healthy sign; a flat line goes with higher stress.</div>
    </section>` : ''}

    <section class="card">
      <div class="card-title">Scan details</div>
      <dl class="kv">
        <dt>Beats analysed</dt><dd>${res.beats}</dd>
        ${hasProfile ? `<dt>BMI</dt><dd>${res.bmi.toFixed(1)} · ${bmiBand(res.bmi)}</dd>
        <dt>Predicted max heart rate</dt><dd>${Math.round(res.hrMax)} bpm</dd>` : ''}
        <dt>SDNN (overall variability)</dt><dd>${Number.isFinite(res.sdnn) ? res.sdnn.toFixed(0) + ' ms' : '--'}</dd>
        <dt>Signal-to-noise</dt><dd>${res.snr.toFixed(1)} dB</dd>
        <dt>Breathing confidence</dt><dd>${Math.round(res.respConfidence * 100)}%</dd>
        <dt>Lighting</dt><dd>${res.lum < 70 ? 'Dim' : res.lum > 210 ? 'Very bright' : 'Good'}</dd>
        <dt>Movement</dt><dd>${res.motion < 0.003 ? 'Very still' : res.motion < 0.006 ? 'Some movement' : 'A lot of movement'}</dd>
        <dt>Pulse method</dt><dd>${res.method === 'POS' ? 'Skin-plane (POS)' : 'Green channel'}</dd>
      </dl>
    </section>

    <section class="card note">
      <div class="card-title">Not measured here</div>
      <p>Blood pressure and blood oxygen (SpO₂) are left out on purpose. Camera-only estimates of those need medical-grade models trained and checked against clinical devices; showing a guessed number would be misleading. Use a cuff monitor or pulse oximeter for those.</p>
      <p>VO₂ max and body fat are formula estimates from your resting heart rate and profile, not camera measurements.</p>
    </section>

    <section class="card disclaimer">
      Face Vitals gives wellness estimates from your camera. It is not a medical device and must not be used for diagnosis or treatment decisions. Readings can be thrown off by lighting, makeup, movement, skin tone and camera quality. If you feel unwell, or a reading worries you, talk to a doctor.
    </section>

    <div class="actions">
      <button class="primary" data-act="again"><span class="pulse-dot"></span>Scan again</button>
      <button class="ghost" data-act="pdf">Save as PDF</button>
      <button class="ghost" data-go="history">History</button>
    </div>`;

  requestAnimationFrame(() => {
    const fill = el.querySelector('.s-fill');
    if (fill) fill.setAttribute('stroke-dasharray', `${(s.score / 100) * C} ${C}`);
    drawLine(el.querySelector('#pulseChart'), res.pulse, { color: '#e2553a', fill: 'rgba(255,122,89,0.10)' });
    const ibiC = el.querySelector('#ibiChart');
    if (ibiC) drawLine(ibiC, res.ibis, { color: '#365e9d', dots: true, axis: 'ms' });
  });
}

export function summaryText(res) {
  const s = wellnessScore(res);
  const lines = VITALS.filter((d) => Number.isFinite(res[d.key])).map((d) => `${d.label}: ${fmtVal(d, res[d.key])} ${d.unit} (${bandFor(d, res[d.key], res.profile).label})`.replace(' ()', ''));
  return `Face Vitals scan, ${fmtDate(res.takenAt)}\nWellness score ${s.score}/100, ${s.inRange}/${s.measured} vitals in range\n${lines.join('\n')}\nSignal quality: ${res.quality}\n(Wellness estimate, not a medical reading)`;
}

export function drawLine(canvas, data, { color, fill, dots, axis } = {}) {
  if (!canvas || !data?.length) return;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const left = axis ? 38 : 2, pad = 8;
  let lo = Math.min(...data), hi = Math.max(...data);
  if (hi - lo < 1e-6) { hi += 1; lo -= 1; }
  const span = hi - lo;
  lo -= span * 0.1; hi += span * 0.1;
  const X = (i) => left + (i / Math.max(1, data.length - 1)) * (w - left - 4);
  const Y = (v) => pad + (1 - (v - lo) / (hi - lo)) * (h - 2 * pad);
  if (axis) {
    g.fillStyle = '#8a938e'; g.font = '11px Instrument Sans, system-ui, sans-serif'; g.strokeStyle = '#ece7de'; g.lineWidth = 1;
    for (const v of [lo + (hi - lo) * 0.15, (lo + hi) / 2, lo + (hi - lo) * 0.85]) {
      g.beginPath(); g.moveTo(left, Y(v)); g.lineTo(w, Y(v)); g.stroke();
      g.fillText(Math.round(v), 0, Y(v) + 4);
    }
  }
  g.beginPath();
  data.forEach((v, i) => (i ? g.lineTo(X(i), Y(v)) : g.moveTo(X(i), Y(v))));
  if (fill) {
    g.save(); g.lineTo(X(data.length - 1), h); g.lineTo(X(0), h); g.closePath(); g.fillStyle = fill; g.fill(); g.restore();
    g.beginPath(); data.forEach((v, i) => (i ? g.lineTo(X(i), Y(v)) : g.moveTo(X(i), Y(v))));
  }
  g.strokeStyle = color; g.lineWidth = 2; g.lineJoin = 'round'; g.stroke();
  if (dots) {
    g.fillStyle = color;
    data.forEach((v, i) => { g.beginPath(); g.arc(X(i), Y(v), 2.5, 0, Math.PI * 2); g.fill(); });
  }
}

export function renderHistory(list, el, onOpen) {
  if (!list.length) {
    el.innerHTML = '<div class="empty">No scans yet.<br/>Your results are kept on this device only.</div>';
    return;
  }
  const hr = list.slice().reverse().map((r) => r.heartRate).filter(Number.isFinite);
  el.innerHTML = `
    ${hr.length > 1 ? `<section class="card"><div class="card-title">Heart rate trend</div><canvas class="trend" id="trend"></canvas></section>` : ''}
    ${list.map((r, i) => {
      const s = wellnessScore(r);
      const t = scoreTone(s.score);
      return `<button class="h-item" data-i="${i}">
        <span class="h-score tag ${t}">${s.score}</span>
        <span class="h-main"><div class="h-date">${fmtDate(r.takenAt)}</div>
        <div class="h-sub">${Number.isFinite(r.heartRate) ? Math.round(r.heartRate) + ' bpm' : '--'} · ${s.inRange}/${s.measured} in range · ${r.quality} signal</div></span>
        <span class="chev">›</span></button>`;
    }).join('')}`;
  el.querySelectorAll('.h-item').forEach((b) => b.addEventListener('click', () => onOpen(+b.dataset.i)));
  requestAnimationFrame(() => drawLine(el.querySelector('#trend'), hr, { color: '#e2553a', dots: true, axis: 'bpm' }));
}
