import { Scanner, loadModel, openCamera } from './scanner.js';
import { showCameraHelp, inAppBrowser, hideCameraHelp } from './camhelp.js';
import { analyze, liveHeartRate, derivedVitals, profileComplete } from './vitals.js';
import { renderReport, renderHistory, summaryText, drawLine, fmtDate, scoreTone } from './report.js';
import { wellnessScore } from './vitals.js';

const DURATION = 40; // seconds of good signal per scan
const STORE = 'facevitals.history.v1';
const $ = (id) => document.getElementById(id);

// ---------- storage (per device, best effort) ----------
function loadHistory() {
  try { return JSON.parse(localStorage.getItem(STORE) || '[]'); } catch { return []; }
}
const PROFILE = 'facevitals.profile.v1';
function loadProfile() {
  try { return JSON.parse(localStorage.getItem(PROFILE) || 'null'); } catch { return null; }
}
function storeProfile(p) {
  try { p ? localStorage.setItem(PROFILE, JSON.stringify(p)) : localStorage.removeItem(PROFILE); } catch { /* ignore */ }
}
/** Attach the profile and the estimates that depend on it (VO2 max, body fat, BMI). */
function withProfile(res, p) {
  return { ...res, profile: profileComplete(p) ? { ...p } : null, ...derivedVitals(res, p) };
}
function replaceInHistory(res) {
  try {
    const list = loadHistory().map((r) => (r.takenAt === res.takenAt ? res : r));
    localStorage.setItem(STORE, JSON.stringify(list));
  } catch { /* ignore */ }
}
function saveResult(res) {
  try {
    const list = [res, ...loadHistory()].slice(0, 30);
    localStorage.setItem(STORE, JSON.stringify(list));
  } catch { /* storage unavailable: keep the report in memory only */ }
}

// ---------- navigation ----------
let current = 'home';
let currentReport = null;
function show(id, push = true) {
  if (current === 'scan' && id !== 'scan') stopScan();
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
  current = id;
  if (push) history.pushState({ id }, '', id === 'home' ? location.pathname : `#${id}`);
  window.scrollTo(0, 0);
  if (id === 'home') renderHome();
  if (id === 'profile') fillProfileForm();
  if (id === 'history') renderHistory(loadHistory(), $('historyBody'), (i) => { currentReport = loadHistory()[i]; openReport(); });
}
window.addEventListener('popstate', (e) => {
  const id = e.state?.id || 'home';
  show(id === 'report' && !currentReport ? 'home' : id, false);
});
document.addEventListener('click', (e) => {
  const go = e.target.closest('[data-go]');
  if (go) show(go.dataset.go);
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'again') startScan();
  if (act === 'pdf') window.print();
  if (act === 'profile') { profileReturn = current; show('profile'); }
});

let toastTimer;
function toast(msg, ms = 4200) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

// ---------- home ----------
function renderHome() {
  const prof = loadProfile();
  const pc = $('profileCard');
  pc.classList.toggle('set', profileComplete(prof));
  pc.innerHTML = profileComplete(prof)
    ? `<span><b>Your details</b><br/>${prof.age} yrs · ${prof.sex === 'male' ? 'Male' : 'Female'} · ${prof.heightCm} cm · ${prof.weightKg} kg</span><span class="chev">Edit ›</span>`
    : `<span><b>Add your details</b><br/>Unlocks VO₂ max and body fat estimates</span><span class="chev">›</span>`;
  pc.onclick = () => { profileReturn = 'home'; };
  const last = loadHistory()[0];
  const box = $('lastScan');
  if (!last) { box.hidden = true; return; }
  const s = wellnessScore(last);
  const tone = scoreTone(s.score);
  box.hidden = false;
  box.innerHTML = `<span class="h-score tag ${tone}" style="width:54px;height:54px;border-radius:16px;font-size:20px;display:grid;place-items:center">${s.score}</span>
    <div><div class="l-title">Last scan: ${Number.isFinite(last.heartRate) ? Math.round(last.heartRate) + ' bpm' : 'no reading'}</div>
    <div class="l-sub">${fmtDate(last.takenAt)} · ${s.inRange}/${s.measured} in range</div></div><span class="chev">›</span>`;
  box.onclick = () => { currentReport = last; openReport(); };
}

function openReport() {
  renderReport(currentReport, $('reportBody'));
  show('report');
}

$('shareBtn').addEventListener('click', async () => {
  if (!currentReport) return;
  const text = summaryText(currentReport);
  try {
    if (navigator.share) await navigator.share({ title: 'My Face Vitals scan', text });
    else { await navigator.clipboard.writeText(text); toast('Summary copied to clipboard'); }
  } catch (e) { if (e?.name !== 'AbortError') toast('Could not share this report'); }
});

// ---------- scan ----------
let scanner = null;
let wakeLock = null;
let st = null; // scan state

function layoutGuide() {
  const w = innerWidth, h = innerHeight;
  // Fit the oval between the status pill and the bottom panel so nothing overlaps.
  const top = 76;
  const bottom = Math.min(h - 40, document.querySelector('.scan-bottom').getBoundingClientRect().top - 18);
  const ry = Math.max(90, Math.min((bottom - top) / 2 - 9, h * 0.32));
  const rx = Math.min(w * 0.36, ry / 1.32);
  const cy = top + 9 + ry + Math.max(0, (bottom - top - 2 * (ry + 9)) / 2);
  const guide = document.querySelector('.guide');
  guide.setAttribute('viewBox', `0 0 ${w} ${h}`);
  for (const r of guide.querySelectorAll('rect')) { r.setAttribute('width', w); r.setAttribute('height', h); }
  const he = $('holeEllipse');
  he.setAttribute('cx', w / 2); he.setAttribute('cy', cy); he.setAttribute('rx', rx); he.setAttribute('ry', ry);
  const ring = $('ring');
  ring.setAttribute('viewBox', `0 0 ${w} ${h}`);
  // ring path starts at the top of the oval and runs clockwise
  const R = rx + 9, RY = ry + 9, cx = w / 2;
  const d = `M ${cx} ${cy - RY} A ${R} ${RY} 0 1 1 ${cx} ${cy + RY} A ${R} ${RY} 0 1 1 ${cx} ${cy - RY}`;
  for (const id of ['ringTrack', 'ringFill']) $(id).setAttribute('d', d);
  // ideal face width as a share of the visible width, and where the oval centre sits
  st && (st.ringTop = { x: w / 2, y: cy - RY });
  const pct = $('pct'); pct.style.left = `${w / 2}px`; pct.style.top = `${cy - RY}px`;
  return { targetSize: (2 * rx * 0.82) / w, targetCy: (cy - h / 2) / h };
}
addEventListener('resize', () => { if (current === 'scan') st && (st.geo = layoutGuide()); });

function setStatus(msg, warn = false) {
  const s = $('status');
  if (s.textContent !== msg) s.textContent = msg;
  s.classList.toggle('warn', warn);
}
function setChk(id, ok) { $(id).classList.toggle('ok', !!ok); }
function setProgress(p) {
  const v = Math.max(0, Math.min(100, p * 100));
  $('ringFill').setAttribute('stroke-dasharray', `${v} 100`);
  $('ringFill').style.opacity = v > 0 ? 1 : 0;
  const pct = $('pct');
  pct.hidden = v <= 0;
  pct.textContent = `${Math.floor(v)}%`;
}

async function startScan() {
  hideCameraHelp();
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    showCameraHelp({ name: 'Unsupported' }, startScan);
    return;
  }
  const btn = $('startBtn');
  const setBtn = (busy, label) => { btn.disabled = busy; $('startLabel').textContent = label; };

  // Ask for the camera straight away, while the tap still counts as a user action.
  setBtn(true, 'Opening camera…');
  let stream;
  try {
    stream = await openCamera();
  } catch (e) {
    console.error(e);
    setBtn(false, 'Start face scan');
    showCameraHelp(e, startScan);
    return;
  }

  setBtn(true, 'Preparing scanner…');
  try {
    await loadModel();
  } catch (e) {
    console.error(e);
    stream.getTracks().forEach((t) => t.stop());
    setBtn(false, 'Start face scan');
    showCameraHelp({ name: 'ModelError', message: String(e?.message || e) }, startScan);
    return;
  }
  setBtn(false, 'Start face scan');

  show('scan');
  st = { phase: 'align', okSince: null, samples: [], start: 0, lostSince: null, lastLive: 0, geo: layoutGuide() };
  setProgress(0);
  $('liveBpm').textContent = '--';
  $('timer').textContent = DURATION;
  setStatus('Starting camera…');
  scanner = new Scanner($('video'), $('overlay'));
  scanner.onFrame = onFrame;
  try {
    await scanner.start(stream);
    setStatus('Place your face in the oval');
    try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
  } catch (e) {
    console.error(e);
    show('home');
    showCameraHelp(e, startScan);
  }
}

function stopScan() {
  scanner?.stop();
  scanner = null;
  wakeLock?.release?.().catch(() => {});
  wakeLock = null;
  st = null;
}
$('cancelBtn').addEventListener('click', () => show('home'));

function onFrame(info) {
  if (!st) return;
  const { targetSize, targetCy } = st.geo;
  const faceOk = info.face && info.r !== undefined;
  const sizeOk = faceOk && info.size > targetSize * 0.7 && info.size < targetSize * 1.45;
  const centred = faceOk && Math.abs(info.cx) < 0.16 && Math.abs(info.cy - targetCy) < 0.18;
  const lightOk = faceOk && info.lum > 55 && info.lum < 235;
  const still = faceOk && info.motion < 0.008;
  setChk('chkFace', sizeOk && centred);
  setChk('chkLight', lightOk);
  setChk('chkStill', still);
  $('ring').classList.toggle('ok', sizeOk && centred);

  let msg = null;
  if (!faceOk) msg = 'Place your face in the oval';
  else if (info.size < targetSize * 0.7) msg = 'Move a little closer';
  else if (info.size > targetSize * 1.45) msg = 'Move back a little';
  else if (!centred) msg = 'Centre your face in the oval';
  else if (info.lum <= 55) msg = 'Too dark: face a window or lamp';
  else if (info.lum >= 235) msg = 'Too bright: move out of direct light';
  else if (!still) msg = 'Hold still';

  if (st.phase === 'align') {
    const allOk = sizeOk && centred && lightOk && still;
    if (allOk) {
      st.okSince ??= info.t;
      setStatus('Hold still, starting…');
      if (info.t - st.okSince > 1.0) {
        st.phase = 'scan'; st.start = info.t; st.samples = []; scanner && (scanner.scanning = true);
      }
    } else {
      st.okSince = null;
      setStatus(msg || 'Place your face in the oval', !!msg && faceOk);
    }
    return;
  }

  if (st.phase !== 'scan') return;
  // During the scan: tolerate brief dropouts, restart on longer ones.
  if (!faceOk) {
    st.lostSince ??= info.t;
    if (info.t - st.lostSince > 1.2) {
      st.phase = 'align'; st.okSince = null; st.lostSince = null; scanner && (scanner.scanning = false);
      setProgress(0); $('liveBpm').textContent = '--'; $('timer').textContent = DURATION;
      toast('Lost your face for a moment, so the scan restarted.');
    }
    return;
  }
  st.lostSince = null;
  st.samples.push({ t: info.t, r: info.r, g: info.g, b: info.b, y: info.y, motion: info.motion, lum: info.lum });

  const elapsed = info.t - st.start;
  setProgress(elapsed / DURATION);
  $('timer').textContent = Math.max(0, Math.ceil(DURATION - elapsed));
  setStatus(msg || (elapsed < 8 ? 'Reading your pulse… breathe normally' : 'Looking good, stay relaxed'), !!msg);

  if (info.t - st.lastLive > 0.5) {
    st.lastLive = info.t;
    const live = liveHeartRate(st.samples);
    if (live && elapsed > 7) {
      if (live.snr > -2) $('liveBpm').textContent = Math.round(live.bpm);
      drawLine($('liveWave'), live.wave, { color: '#ff9b80' });
    }
  }

  if (elapsed >= DURATION) finishScan();
}

function finishScan() {
  const samples = st.samples;
  st.phase = 'done';
  setStatus('Analysing…');
  setTimeout(() => {
    try {
      const res = withProfile(analyze(samples), loadProfile());
      saveResult(res);
      currentReport = res;
      stopScan();
      openReport();
    } catch (e) {
      console.error(e);
      show('home');
      toast(e.message || 'Something went wrong while analysing the scan.');
    }
  }, 50);
}

// ---------- profile ----------
let profileReturn = 'home';
function fillProfileForm() {
  const f = $('profileForm');
  const p = loadProfile() || {};
  f.age.value = p.age ?? ''; f.heightCm.value = p.heightCm ?? ''; f.weightKg.value = p.weightKg ?? '';
  for (const r of f.sex) r.checked = r.value === p.sex;
  $('profileErr').hidden = true;
}
$('profileForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target;
  const p = { sex: f.sex.value, age: Math.round(+f.age.value), heightCm: +f.heightCm.value, weightKg: +f.weightKg.value };
  if (!profileComplete(p)) {
    const err = $('profileErr');
    err.textContent = !p.sex ? 'Please choose your sex.' : 'Please check the numbers: age 18 to 100, height 120 to 230 cm, weight 30 to 250 kg.';
    err.hidden = false;
    return;
  }
  storeProfile(p);
  // Bring the open report up to date with the new details.
  if (currentReport && (profileReturn === 'report' || !currentReport.profile)) {
    currentReport = withProfile(currentReport, p);
    replaceInHistory(currentReport);
  }
  toast('Details saved');
  if (profileReturn === 'report' && currentReport) openReport(); else show('home');
});
$('profileBack').addEventListener('click', () => (profileReturn === 'report' && currentReport ? openReport() : show('home')));
$('profileClear').addEventListener('click', () => { storeProfile(null); fillProfileForm(); toast('Details cleared'); });

// ---------- boot ----------
$('startBtn').addEventListener('click', startScan);
history.replaceState({ id: 'home' }, '', location.pathname);
renderHome();
if (inAppBrowser()) $('inAppNote').hidden = false;
// Warm up the face tracker in the background so the scan starts quickly.
(window.requestIdleCallback || ((f) => setTimeout(f, 1500)))(() => loadModel().catch(() => {}));
