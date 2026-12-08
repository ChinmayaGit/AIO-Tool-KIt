// Local background removal. Nothing leaves the device: ONNX Runtime Web runs the
// bundled models in WebAssembly.
//   General objects: U²-Net-p (Apache-2.0)          ai/u2netp.onnx
//   Portraits:       MODNet (Apache-2.0, quantized) ai/modnet.onnx
// "Auto" runs both and keeps the cleaner mask. The mask scoring follows
// PrivatePixel (MIT, github.com/tengfone/privatepixel).
(function () {
  const BASE = new URL('ai/', location.href).href;
  let ortPromise = null;
  const sessions = {};

  function loadOrt() {
    if (window.ort) return Promise.resolve(window.ort);
    return (ortPromise ||= new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = BASE + 'ort.wasm.min.js';
      s.onload = () => {
        const ort = window.ort;
        ort.env.wasm.wasmPaths = BASE;
        // No cross-origin isolation in the app view, so one thread.
        ort.env.wasm.numThreads = 1;
        resolve(ort);
      };
      s.onerror = () => reject(new Error('Could not load the background-removal engine'));
      document.head.appendChild(s);
    }));
  }

  async function session(model, onStatus) {
    if (sessions[model]) return sessions[model];
    const ort = await loadOrt();
    onStatus?.(`Loading ${model === 'portrait' ? 'portrait' : 'object'} model…`);
    const file = model === 'portrait' ? 'modnet.onnx' : 'u2netp.onnx';
    const buf = await (await fetch(BASE + file)).arrayBuffer();
    sessions[model] = await ort.InferenceSession.create(buf, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    return sessions[model];
  }

  /** Draws the source into a w×h canvas and returns its pixels. */
  function pixels(src, w, h) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(src, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h).data;
  }

  function toTensor(ort, data, w, h, mean, std) {
    const n = w * h;
    const f = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < 3; c++) f[c * n + i] = (data[i * 4 + c] / 255 - mean[c]) / std[c];
    }
    return new ort.Tensor('float32', f, [1, 3, h, w]);
  }

  /** Runs one model. Returns {data: Uint8ClampedArray alpha, w, h} at the model's resolution. */
  async function runModel(model, src, sw, sh, onStatus) {
    const ort = await loadOrt();
    const s = await session(model, onStatus);
    let w, h, mean, std;
    if (model === 'portrait') {
      // MODNet: shortest side 512, both sides a multiple of 32, normalised to [-1, 1].
      const k = 512 / Math.min(sw, sh);
      w = Math.max(32, Math.round((sw * k) / 32) * 32);
      h = Math.max(32, Math.round((sh * k) / 32) * 32);
      mean = [0.5, 0.5, 0.5]; std = [0.5, 0.5, 0.5];
    } else {
      // U²-Net-p: 320×320 with ImageNet normalisation.
      w = h = 320;
      mean = [0.485, 0.456, 0.406]; std = [0.229, 0.224, 0.225];
    }
    onStatus?.(model === 'portrait' ? 'Finding the person…' : 'Finding the subject…');
    const input = toTensor(ort, pixels(src, w, h), w, h, mean, std);
    const out = await s.run({ [s.inputNames[0]]: input });
    const t = out[s.outputNames[0]];
    const v = t.data;
    const ow = t.dims[t.dims.length - 1], oh = t.dims[t.dims.length - 2];
    // U²-Net output is relative: stretch it to 0..1. Use a sigmoid if raw logits come back.
    let mi = Infinity, ma = -Infinity;
    for (let i = 0; i < ow * oh; i++) { if (v[i] < mi) mi = v[i]; if (v[i] > ma) ma = v[i]; }
    const logits = mi < -0.001 || ma > 1.001;
    const alpha = new Uint8ClampedArray(ow * oh);
    for (let i = 0; i < ow * oh; i++) {
      let a = logits ? 1 / (1 + Math.exp(-v[i])) : v[i];
      if (model !== 'portrait' && ma - mi > 1e-6 && !logits) a = (v[i] - mi) / (ma - mi);
      alpha[i] = Math.round(a * 255);
    }
    return { data: alpha, w: ow, h: oh, model };
  }

  // ---- mask quality (after PrivatePixel) ---------------------------------
  function coverage(m) { let s = 0; for (let i = 0; i < m.data.length; i++) s += m.data[i]; return s / (m.data.length * 255); }
  function pathological(m) { const c = coverage(m); return c < 0.005 || c > 0.995; }
  function score(m) {
    const n = m.data.length;
    let sum = 0, edge = 0, solid = 0;
    for (let i = 0; i < n; i++) { const a = m.data[i]; sum += a; if (a > 8 && a < 247) edge++; else solid++; }
    const c = sum / (n * 255);
    if (c < 0.005 || c > 0.995) return 0;
    return 1 - Math.abs(c - 0.45) + (edge / n) * 0.35 + (solid / n) * 0.08;
  }
  function best(a, b) {
    const pa = pathological(a), pb = pathological(b);
    if (pa && !pb) return b;
    if (!pa && pb) return a;
    return score(b) > score(a) + 0.05 ? b : a;
  }

  /** Scales a mask up to w×h and returns it as a canvas whose alpha is the mask. */
  function maskCanvas(m, w, h) {
    const small = document.createElement('canvas');
    small.width = m.w; small.height = m.h;
    const img = small.getContext('2d').createImageData(m.w, m.h);
    for (let i = 0; i < m.data.length; i++) { img.data[i * 4 + 3] = m.data[i]; }
    small.getContext('2d').putImageData(img, 0, 0);
    const big = document.createElement('canvas');
    big.width = w; big.height = h;
    const ctx = big.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(small, 0, 0, w, h);
    return big;
  }

  /**
   * Removes the background of src (image or canvas, natural size sw×sh).
   * mode: 'auto' | 'portrait' | 'general'. Returns { mask: canvas (alpha = keep), model }.
   */
  async function removeBackground(src, sw, sh, mode = 'auto', onStatus) {
    let m;
    if (mode === 'auto') {
      const a = await runModel('general', src, sw, sh, onStatus);
      const b = await runModel('portrait', src, sw, sh, onStatus);
      m = best(a, b);
    } else {
      m = await runModel(mode === 'portrait' ? 'portrait' : 'general', src, sw, sh, onStatus);
    }
    if (pathological(m)) throw new Error('No clear subject was found in this image.');
    onStatus?.('Smoothing the edges…');
    return { mask: maskCanvas(m, sw, sh), model: m.model };
  }

  /** Source × mask → new canvas with a transparent background. */
  function applyMask(src, mask, w, h) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    ctx.drawImage(src, 0, 0, w, h);
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(mask, 0, 0, w, h);
    ctx.globalCompositeOperation = 'source-over';
    return c;
  }

  window.ICBackground = { removeBackground, applyMask, _score: score, _best: best };
})();
