// Camera + face tracking + per-frame skin colour sampling.
import { FaceLandmarker, FilesetResolver } from '../vendor/mediapipe/vision_bundle.mjs';

// MediaPipe face-mesh landmark indices for the three skin regions we sample.
const ROIS = {
  forehead: [67, 109, 10, 338, 297, 299, 337, 151, 108, 69],
  leftCheek: [117, 118, 119, 100, 36, 205, 187, 147, 123, 116],
  rightCheek: [346, 347, 348, 329, 266, 425, 411, 376, 352, 345],
};

const TESSELATION = FaceLandmarker.FACE_LANDMARKS_TESSELATION || [];

let landmarkerPromise = null;

/** Open the front camera, falling back to looser settings when a device rejects the preferred ones. */
export async function openCamera() {
  const attempts = [
    { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } },
    { facingMode: 'user' },
    true,
  ];
  let last;
  for (const video of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: false, video });
    } catch (e) {
      last = e;
      // permission and security refusals won't change with other settings
      if (e?.name === 'NotAllowedError' || e?.name === 'SecurityError') break;
    }
  }
  throw last;
}

export function loadModel() {
  if (!landmarkerPromise) {
    landmarkerPromise = (async () => {
      const files = await FilesetResolver.forVisionTasks(new URL('../vendor/mediapipe/wasm', import.meta.url).href);
      const opts = (delegate) => ({
        baseOptions: { modelAssetPath: new URL('../vendor/mediapipe/face_landmarker.task', import.meta.url).href, delegate },
        runningMode: 'VIDEO',
        numFaces: 1,
        minFaceDetectionConfidence: 0.6,
        minTrackingConfidence: 0.6,
      });
      try {
        return await FaceLandmarker.createFromOptions(files, opts('GPU'));
      } catch {
        return await FaceLandmarker.createFromOptions(files, opts('CPU'));
      }
    })();
    landmarkerPromise.catch(() => { landmarkerPromise = null; });
  }
  return landmarkerPromise;
}

function convexHull(pts) {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (const q of p.reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

function inPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export class Scanner {
  constructor(video, overlay) {
    this.video = video;
    this.overlay = overlay;
    this.work = document.createElement('canvas');
    this.ctx = this.work.getContext('2d', { willReadFrequently: true });
    this.prev = null;
    this.motionAvg = 0;
    this.running = false;
    this.onFrame = null; // (frameInfo) => void
  }

  /** Attach an already-open camera stream (or open one) and start tracking. */
  async start(stream) {
    this.landmarker = await loadModel();
    this.stream = stream || await openCamera();
    const v = this.video;
    v.muted = true;
    v.setAttribute('playsinline', '');
    v.setAttribute('muted', '');
    v.srcObject = this.stream;
    if (v.readyState < 1) await new Promise((res) => { v.onloadedmetadata = res; setTimeout(res, 3000); });
    try {
      await v.play();
    } catch (e) {
      const err = new Error('The browser would not start the video preview.');
      err.name = 'PlayError';
      err.cause = e;
      throw err;
    }
    this.running = true;
    this.lastTs = -1;
    this.tick();
  }

  stop() {
    this.running = false;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }

  tick = () => {
    if (!this.running) return;
    const v = this.video;
    const schedule = () => (v.requestVideoFrameCallback ? v.requestVideoFrameCallback(this.tick) : requestAnimationFrame(this.tick));
    if (v.readyState >= 2) {
      const ts = performance.now();
      if (ts > this.lastTs) {
        this.lastTs = ts;
        try { this.process(ts); } catch (e) { console.warn(e); }
      }
    }
    schedule();
  };

  process(ts) {
    const v = this.video;
    const vw = v.videoWidth, vh = v.videoHeight;
    const res = this.landmarker.detectForVideo(v, ts);
    const lm = res.faceLandmarks?.[0];
    const info = { t: ts / 1000, face: !!lm, vw, vh };
    if (!lm) {
      this.prev = null;
      this.drawOverlay(null, vw, vh);
      this.onFrame?.(info);
      return;
    }

    // Geometry checks against what is actually visible on screen (video is object-fit: cover).
    const o = this.overlay;
    const scale = Math.max(o.clientWidth / vw, o.clientHeight / vh);
    const visW = o.clientWidth / scale, visH = o.clientHeight / scale;
    let minX = 1, maxX = 0, minY = 1, maxY = 0, sy = 0;
    for (const p of lm) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); sy += p.y; }
    const faceW = (maxX - minX) * vw;
    info.size = faceW / visW;
    info.cx = (((minX + maxX) / 2) * vw - vw / 2) / visW;
    info.cy = (((minY + maxY) / 2) * vh - vh / 2) / visH;

    // Motion: mean landmark displacement relative to face width.
    if (this.prev) {
      let d = 0;
      for (let i = 0; i < lm.length; i += 4) d += Math.hypot(lm[i].x - this.prev[i].x, lm[i].y - this.prev[i].y);
      d /= lm.length / 4;
      this.motionAvg = 0.85 * this.motionAvg + 0.15 * (d / (maxX - minX));
    }
    this.prev = lm.map((p) => ({ x: p.x, y: p.y }));
    info.motion = this.motionAvg;

    // Skin colour sampling on a downscaled copy of the frame.
    const k = Math.min(1, 320 / vw);
    const W = Math.round(vw * k), H = Math.round(vh * k);
    if (this.work.width !== W) { this.work.width = W; this.work.height = H; }
    this.ctx.drawImage(v, 0, 0, W, H);
    const img = this.ctx.getImageData(0, 0, W, H).data;
    let R = 0, G = 0, B = 0, n = 0;
    const hulls = [];
    for (const ids of Object.values(ROIS)) {
      const hull = convexHull(ids.map((i) => [lm[i].x * W, lm[i].y * H]));
      hulls.push(hull);
      let x0 = W, x1 = 0, y0 = H, y1 = 0;
      for (const [x, y] of hull) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(H - 1, Math.ceil(y1)); y++) {
        for (let x = Math.max(0, Math.floor(x0)); x <= Math.min(W - 1, Math.ceil(x1)); x++) {
          if (!inPoly(x + 0.5, y + 0.5, hull)) continue;
          const j = (y * W + x) * 4;
          const r = img[j], g = img[j + 1], b = img[j + 2];
          // loose skin filter: drop hair, shadows and specular highlights
          if (r < 40 || r > 250 || g > 250 || r < g || r < b || r - Math.min(g, b) < 10) continue;
          R += r; G += g; B += b; n++;
        }
      }
    }
    if (n > 40) {
      info.r = R / n; info.g = G / n; info.b = B / n;
      info.lum = 0.299 * info.r + 0.587 * info.g + 0.114 * info.b;
      info.y = sy / lm.length;
      info.pixels = n;
    }
    this.drawOverlay(hulls.map((h) => h.map(([x, y]) => [x / W, y / H])), vw, vh, lm);
    this.onFrame?.(info);
  }

  drawOverlay(hulls, vw, vh, lm) {
    const c = this.overlay;
    const dpr = window.devicePixelRatio || 1;
    const cw = c.clientWidth, ch = c.clientHeight;
    if (c.width !== Math.round(cw * dpr)) { c.width = Math.round(cw * dpr); c.height = Math.round(ch * dpr); }
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cw, ch);
    if (!hulls) { this.meshAlpha = 0; return; }
    const scale = Math.max(cw / vw, ch / vh);
    const ox = (cw - vw * scale) / 2, oy = (ch - vh * scale) / 2;
    const X = (x) => cw - (ox + x * vw * scale); // mirrored to match the selfie view
    const Y = (y) => oy + y * vh * scale;
    // fade the mesh in when a face is found
    this.meshAlpha = Math.min(1, (this.meshAlpha || 0) + 0.08);
    const a = this.meshAlpha;
    const scanning = this.scanning;

    // faint tint on the skin regions being sampled
    g.fillStyle = `rgba(255, 122, 89, ${0.12 * a})`;
    for (const h of hulls) {
      g.beginPath();
      h.forEach(([x, y], i) => (i ? g.lineTo(X(x), Y(y)) : g.moveTo(X(x), Y(y))));
      g.closePath();
      g.fill();
    }
    if (!lm) return;

    // connected-dot face mesh
    const px = new Float32Array(lm.length), py = new Float32Array(lm.length);
    for (let i = 0; i < lm.length; i++) { px[i] = X(lm[i].x); py[i] = Y(lm[i].y); }
    g.beginPath();
    for (const { start, end } of TESSELATION) {
      if (start >= lm.length || end >= lm.length) continue;
      g.moveTo(px[start], py[start]);
      g.lineTo(px[end], py[end]);
    }
    g.lineWidth = 0.7;
    g.strokeStyle = `rgba(255, 255, 255, ${(scanning ? 0.42 : 0.3) * a})`;
    g.stroke();
    g.beginPath();
    const r = Math.max(1, Math.min(1.8, (cw / 390) * 1.2));
    for (let i = 0; i < Math.min(lm.length, 468); i++) {
      g.moveTo(px[i] + r, py[i]);
      g.arc(px[i], py[i], r, 0, Math.PI * 2);
    }
    g.fillStyle = `rgba(255, 255, 255, ${(scanning ? 0.85 : 0.65) * a})`;
    g.fill();
  }
}
