// Single-image editor: crop / rotate / flip / straighten, resize (exact, percent,
// presets), background removal with a refine brush, export to JPEG/PNG/WebP/AVIF/SVG
// with quality or target size, before/after compare, metadata inspect + lossless
// clean, colour palette and a favicon pack.
(() => {
  const wd = window.webdeck;
  const $ = (id) => document.getElementById(id);
  const esc = wd.ui.escape;
  const fmt = (n) => wd.ui.formatBytes(n || 0);
  const IC = window.IC; // shared encoders from app.js

  const PRESETS = [
    ['Instagram square', 1080, 1080], ['Instagram portrait', 1080, 1350], ['Instagram landscape', 1080, 566],
    ['Story / Reels / TikTok', 1080, 1920], ['Facebook post', 1200, 630], ['Facebook cover', 1640, 624],
    ['X post', 1600, 900], ['X header', 1500, 500], ['LinkedIn post', 1200, 627], ['LinkedIn banner', 1584, 396],
    ['YouTube thumbnail', 1280, 720], ['YouTube banner', 2560, 1440], ['Pinterest pin', 1000, 1500],
    ['Slack / Discord avatar', 1024, 1024], ['Passport photo (35×45 mm @300dpi)', 413, 531],
    ['HD 720p', 1280, 720], ['Full HD 1080p', 1920, 1080], ['2K 1440p', 2560, 1440], ['4K 2160p', 3840, 2160],
  ];
  const ASPECTS = [['free', 'Free'], ['orig', 'Original'], ['1:1', '1:1'], ['4:5', '4:5'], ['3:4', '3:4'], ['2:3', '2:3'], ['9:16', '9:16'], ['4:3', '4:3'], ['3:2', '3:2'], ['16:9', '16:9'], ['21:9', '21:9']];
  const WORK = 1800; // longest side of the in-memory working copy used for previews

  /** Editor state. Crop is a fraction of the oriented image. */
  const S = {
    file: null, img: null, w: 0, h: 0, bytes: null, meta: null,
    work: null, workK: 1,       // downscaled copy for previews
    mask: null,                 // full-size canvas, alpha = keep (background removal)
    rot: 0, flipH: false, flipV: false, angle: 0,
    crop: { x: 0, y: 0, w: 1, h: 1 }, aspect: 'free',
    resize: { mode: 'none', w: 0, h: 0, lock: true, pct: 100, fit: 'cover', preset: '' },
    fill: { mode: 'transparent', color: '#ffffff', blur: 18 },
    brush: { on: false, erase: true, size: 40 },
    tab: 'crop', compare: 50, est: null, busy: false,
  };
  const out = Object.assign({ mime: 'image/png', quality: 90, qMode: 'quality', target: 200, unit: 1024, jpegBg: '#ffffff' }, load('se-out', {}));
  function load(k, d) { try { return JSON.parse(localStorage.getItem(k) || 'null') || d; } catch (_) { return d; } }
  const keepOut = () => { try { localStorage.setItem('se-out', JSON.stringify(out)); } catch (_) {} };

  // ---------------------------------------------------------------- loading
  async function open(file) {
    // file: {name, size, url, path?, bytes?}
    const img = new Image();
    img.src = file.url;
    try { await img.decode(); } catch (_) { wd.ui.toast(`“${file.name}” could not be opened as an image here.`, 'error'); return; }
    const bytes = file.bytes || new Uint8Array(await (await fetch(file.url)).arrayBuffer());
    Object.assign(S, {
      file, img, w: img.naturalWidth, h: img.naturalHeight, bytes, meta: window.ICMeta.read(bytes), mask: null,
      rot: 0, flipH: false, flipV: false, angle: 0, crop: { x: 0, y: 0, w: 1, h: 1 }, aspect: 'free', est: null,
    });
    S.resize = { ...S.resize, mode: 'none', w: S.w, h: S.h, pct: 100, preset: '' };
    S.workK = Math.min(1, WORK / Math.max(S.w, S.h));
    S.work = canvasOf(img, Math.round(S.w * S.workK), Math.round(S.h * S.workK));
    // Start each image in its own format (JPEG stays JPEG and so on); other formats become PNG.
    const same = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[S.meta.kind];
    out.mime = same && window.IC.supports[same] !== false ? same : 'image/png';
    renderAll();
  }

  async function pick() {
    try {
      const [f] = await wd.files.pick({ type: 'image', multiple: false });
      if (f) await open({ name: f.name, size: f.size, url: f.url, path: f.path });
    } catch (e) { wd.ui.toast(e.message, 'error'); }
  }

  // ---------------------------------------------------------------- canvas helpers
  function canvasOf(src, w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    if (src) ctx.drawImage(src, 0, 0, c.width, c.height);
    return c;
  }

  /** Source at scale k (1 = full size), with the background mask applied when present. */
  function source(k, { cut = true } = {}) {
    const base = k === S.workK ? S.work : canvasOf(S.img, S.w * k, S.h * k);
    if (!cut || !S.mask) return base;
    return window.ICBackground.applyMask(base, S.mask, base.width, base.height);
  }

  /** Rotation (90° steps + straighten), flips. Returns a new canvas. */
  function orient(src) {
    const q = ((S.rot % 360) + 360) % 360;
    const rad = ((q + S.angle) * Math.PI) / 180;
    const cos = Math.abs(Math.cos(rad)), sin = Math.abs(Math.sin(rad));
    const w = src.width, h = src.height;
    const W = Math.round(w * cos + h * sin), H = Math.round(w * sin + h * cos);
    const c = document.createElement('canvas');
    c.width = Math.max(1, W); c.height = Math.max(1, H);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(W / 2, H / 2);
    ctx.rotate(rad);
    ctx.scale(S.flipH ? -1 : 1, S.flipV ? -1 : 1);
    ctx.drawImage(src, -w / 2, -h / 2);
    return c;
  }

  /** Oriented size at full resolution (for crop maths and output size). */
  function orientedSize() {
    const rad = ((((S.rot % 360) + 360) % 360 + S.angle) * Math.PI) / 180;
    const cos = Math.abs(Math.cos(rad)), sin = Math.abs(Math.sin(rad));
    return [Math.round(S.w * cos + S.h * sin), Math.round(S.w * sin + S.h * cos)];
  }

  /** Output size in pixels and how the crop maps into it. */
  function outputSize() {
    const [ow, oh] = orientedSize();
    const cw = Math.max(1, Math.round(S.crop.w * ow)), ch = Math.max(1, Math.round(S.crop.h * oh));
    const r = S.resize;
    if (r.mode === 'percent') return { cw, ch, W: Math.max(1, Math.round(cw * r.pct / 100)), H: Math.max(1, Math.round(ch * r.pct / 100)), fit: 'stretch' };
    if (r.mode === 'exact' || r.mode === 'preset') {
      const W = Math.min(16384, Math.max(1, r.w | 0)), H = Math.min(16384, Math.max(1, r.h | 0));
      return { cw, ch, W, H, fit: r.mode === 'preset' ? 'cover' : r.lock ? 'stretch' : r.fit };
    }
    return { cw, ch, W: cw, H: ch, fit: 'stretch' };
  }

  /** The finished picture at scale k (k = 1 → full output size). */
  function compose(k = 1, { cut = true, fill = true } = {}) {
    // 'work' = quick preview from the working copy; 1 = full resolution.
    const srcScale = k === 'work' ? S.workK : 1;
    const o = orient(source(srcScale, { cut }));
    const sx = S.crop.x * o.width, sy = S.crop.y * o.height, sw = S.crop.w * o.width, sh = S.crop.h * o.height;
    const sz = outputSize();
    const scale = k === 'work' ? Math.min(1, 1400 / Math.max(sz.W, sz.H)) : 1;
    const W = Math.max(1, Math.round(sz.W * scale)), H = Math.max(1, Math.round(sz.H * scale));
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    let dst = [0, 0, W, H];
    if (sz.fit === 'cover' || sz.fit === 'contain') {
      const s = sz.fit === 'cover' ? Math.max(W / sw, H / sh) : Math.min(W / sw, H / sh);
      dst = [(W - sw * s) / 2, (H - sh * s) / 2, sw * s, sh * s];
    }
    if (fill && S.mask && S.fill.mode === 'blur') {
      // Blurred original behind the subject.
      const plain = orient(source(srcScale, { cut: false }));
      ctx.filter = `blur(${Math.max(1, S.fill.blur * (W / 1000))}px)`;
      ctx.drawImage(plain, sx, sy, sw, sh, ...dst);
      ctx.filter = 'none';
    } else if (fill && S.mask && S.fill.mode === 'color') {
      ctx.fillStyle = S.fill.color; ctx.fillRect(0, 0, W, H);
    }
    ctx.drawImage(o, sx, sy, sw, sh, ...dst);
    return c;
  }

  // ---------------------------------------------------------------- encoding
  const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif', 'image/svg+xml': 'svg' };
  const NAME = { 'image/jpeg': 'JPEG', 'image/png': 'PNG', 'image/webp': 'WebP', 'image/avif': 'AVIF', 'image/svg+xml': 'SVG' };
  const lossy = (m) => m === 'image/jpeg' || m === 'image/webp' || m === 'image/avif';

  async function encodeFinal(canvas) {
    const mime = out.mime;
    let c = canvas;
    if (mime === 'image/jpeg') {
      // JPEG has no transparency.
      c = canvasOf(null, canvas.width, canvas.height);
      const ctx = c.getContext('2d');
      ctx.fillStyle = out.jpegBg; ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(canvas, 0, 0);
    }
    if (mime === 'image/svg+xml') {
      const png = await IC.encode(c, 'image/png');
      const b64 = await blobToDataUrl(png);
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${c.width}" height="${c.height}" viewBox="0 0 ${c.width} ${c.height}"><image width="${c.width}" height="${c.height}" href="${b64}" xlink:href="${b64}"/></svg>`;
      return { blob: new Blob([svg], { type: 'image/svg+xml' }), w: c.width, h: c.height };
    }
    if (out.qMode === 'target' && (lossy(mime) || mime === 'image/png')) {
      return IC.encodeToTarget(c, mime, Math.max(1, out.target * out.unit));
    }
    const blob = await IC.encode(c, mime, lossy(mime) ? out.quality / 100 : undefined);
    return { blob, w: c.width, h: c.height, q: lossy(mime) ? out.quality / 100 : undefined };
  }
  const blobToDataUrl = (b) => new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(String(fr.result)); fr.readAsDataURL(b); });
  const stem = () => (S.file?.name || 'image').replace(/\.[^.]+$/, '') || 'image';

  // ---------------------------------------------------------------- stage
  const stage = () => $('seStage');
  let stageView = null; // { kind, canvas, box: {x,y,w,h} css px of the image inside the stage }

  function drawStage() {
    const el = stage();
    if (!S.img) {
      el.innerHTML = `<div class="se-empty" id="seDrop"><div class="drop-icon">🖼️</div><div>Drop an image here</div><button class="wd-btn wd-btn-primary" id="sePick">Choose image</button><div class="wd-small wd-muted">JPG, PNG, WebP, GIF, BMP, AVIF, HEIC*, SVG</div></div>`;
      $('sePick').onclick = pick;
      return;
    }
    const view = S.tab === 'crop' ? 'crop' : S.tab === 'bg' && S.mask && S.brush.on ? 'brush' : 'compare';
    if (view === 'crop') return drawCropView(el);
    if (view === 'brush') return drawBrushView(el);
    drawCompareView(el);
  }

  function fitInto(el, w, h) {
    const bw = el.clientWidth - 24, bh = Math.max(260, Math.min(window.innerHeight * 0.68, 760)) - 24;
    const s = Math.min(bw / w, bh / h, 4);
    return { w: Math.round(w * s), h: Math.round(h * s) };
  }

  function drawCropView(el) {
    const o = orient(source(S.workK));
    const box = fitInto(el, o.width, o.height);
    el.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'se-cropwrap';
    Object.assign(wrap.style, { width: box.w + 'px', height: box.h + 'px' });
    o.className = 'se-canvas checker';
    o.style.width = box.w + 'px'; o.style.height = box.h + 'px';
    wrap.appendChild(o);
    const cb = document.createElement('div');
    cb.className = 'se-crop';
    cb.innerHTML = '<div class="se-grid"></div>' + ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map((d) => `<span class="h h-${d}" data-h="${d}"></span>`).join('') + '<div class="se-cropsize" id="seCropSize"></div>';
    wrap.appendChild(cb);
    el.appendChild(wrap);
    stageView = { kind: 'crop', wrap, cb, box };
    placeCrop();
  }

  function placeCrop() {
    if (!stageView || stageView.kind !== 'crop') return;
    const { cb } = stageView;
    Object.assign(cb.style, { left: S.crop.x * 100 + '%', top: S.crop.y * 100 + '%', width: S.crop.w * 100 + '%', height: S.crop.h * 100 + '%' });
    const sz = outputSize();
    const label = $('seCropSize');
    if (label) label.textContent = `${sz.cw} × ${sz.ch}`;
  }

  function aspectValue() {
    if (S.aspect === 'free') return null;
    if (S.aspect === 'orig') return S.w / S.h;
    const [a, b] = S.aspect.split(':').map(Number);
    return a / b;
  }
  /** Crop aspect in fraction units (fractions of oriented width/height). */
  function fracAspect() {
    const r = aspectValue();
    if (!r) return null;
    const [ow, oh] = orientedSize();
    return r * (oh / ow);
  }

  function setAspect(a) {
    S.aspect = a;
    const fr = fracAspect();
    if (fr) {
      // Largest centred box with this ratio.
      let w = 1, h = w / fr;
      if (h > 1) { h = 1; w = fr; }
      S.crop = { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
    }
    afterEdit();
  }

  // Crop dragging
  document.addEventListener('pointerdown', (e) => {
    if (!stageView || stageView.kind !== 'crop') return;
    const t = e.target;
    if (!stageView.wrap.contains(t)) return;
    e.preventDefault();
    const handle = t.dataset.h || (t.closest('.se-crop') ? 'move' : 'new');
    const r = stageView.wrap.getBoundingClientRect();
    const start = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height, c: { ...S.crop } };
    const fr = fracAspect();
    const MIN = 0.02;
    const move = (ev) => {
      const px = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
      const py = Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height));
      const c = { ...start.c };
      if (handle === 'move') {
        c.x = Math.min(1 - c.w, Math.max(0, c.x + px - start.x));
        c.y = Math.min(1 - c.h, Math.max(0, c.y + py - start.y));
      } else if (handle === 'new') {
        c.x = Math.min(start.x, px); c.y = Math.min(start.y, py);
        c.w = Math.max(MIN, Math.abs(px - start.x)); c.h = Math.max(MIN, Math.abs(py - start.y));
        if (fr) { c.h = c.w / fr; if (c.y + c.h > 1) { c.h = 1 - c.y; c.w = c.h * fr; } }
      } else {
        let x0 = c.x, y0 = c.y, x1 = c.x + c.w, y1 = c.y + c.h;
        if (handle.includes('w')) x0 = Math.min(x1 - MIN, px);
        if (handle.includes('e')) x1 = Math.max(x0 + MIN, px);
        if (handle.includes('n')) y0 = Math.min(y1 - MIN, py);
        if (handle.includes('s')) y1 = Math.max(y0 + MIN, py);
        if (fr) {
          // Keep the ratio: width drives height, except for pure top/bottom handles.
          let w = x1 - x0, h = y1 - y0;
          if (handle === 'n' || handle === 's') w = h * fr; else h = w / fr;
          if (handle.includes('w')) x0 = x1 - w; else x1 = x0 + w;
          if (handle.includes('n')) y0 = y1 - h; else y1 = y0 + h;
          if (x0 < 0 || y0 < 0 || x1 > 1 || y1 > 1) return;
        }
        c.x = Math.max(0, x0); c.y = Math.max(0, y0); c.w = Math.min(1, x1) - c.x; c.h = Math.min(1, y1) - c.y;
      }
      S.crop = c;
      placeCrop();
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); afterEdit({ stage: false }); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });

  function drawBrushView(el) {
    const box = fitInto(el, S.work.width, S.work.height);
    el.innerHTML = '';
    const c = canvasOf(null, S.work.width, S.work.height);
    c.className = 'se-canvas checker se-brushcanvas';
    c.style.width = box.w + 'px'; c.style.height = box.h + 'px';
    el.appendChild(c);
    const ring = document.createElement('div');
    ring.className = 'se-ring';
    el.appendChild(ring);
    stageView = { kind: 'brush', canvas: c, ring, box };
    paintBrushPreview();
  }
  function paintBrushPreview() {
    const c = stageView?.canvas;
    if (!c) return;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);
    // Faint original underneath so erased parts can be found and restored.
    ctx.globalAlpha = 0.25; ctx.drawImage(S.work, 0, 0); ctx.globalAlpha = 1;
    ctx.drawImage(window.ICBackground.applyMask(S.work, S.mask, c.width, c.height), 0, 0);
  }
  document.addEventListener('pointerdown', (e) => {
    if (!stageView || stageView.kind !== 'brush' || e.target !== stageView.canvas) return;
    e.preventDefault();
    const c = stageView.canvas;
    const r = c.getBoundingClientRect();
    const k = S.mask.width / r.width; // css px → mask px
    const mctx = S.mask.getContext('2d');
    mctx.lineCap = 'round'; mctx.lineJoin = 'round';
    mctx.globalCompositeOperation = S.brush.erase ? 'destination-out' : 'source-over';
    mctx.strokeStyle = mctx.fillStyle = '#000';
    mctx.lineWidth = S.brush.size * k;
    let last = [(e.clientX - r.left) * k, (e.clientY - r.top) * k];
    mctx.beginPath(); mctx.arc(last[0], last[1], mctx.lineWidth / 2, 0, Math.PI * 2); mctx.fill();
    paintBrushPreview();
    const move = (ev) => {
      const p = [(ev.clientX - r.left) * k, (ev.clientY - r.top) * k];
      mctx.beginPath(); mctx.moveTo(...last); mctx.lineTo(...p); mctx.stroke();
      last = p;
      paintBrushPreview();
    };
    const up = () => { mctx.globalCompositeOperation = 'source-over'; window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); scheduleEstimate(); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
  document.addEventListener('pointermove', (e) => {
    if (!stageView || stageView.kind !== 'brush') return;
    const r = stageView.canvas.getBoundingClientRect();
    const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    const ring = stageView.ring;
    ring.hidden = !inside;
    if (!inside) return;
    const sr = stage().getBoundingClientRect();
    Object.assign(ring.style, { width: S.brush.size + 'px', height: S.brush.size + 'px', left: e.clientX - sr.left - S.brush.size / 2 + 'px', top: e.clientY - sr.top - S.brush.size / 2 + 'px' });
  });

  function drawCompareView(el) {
    const after = compose('work');
    const before = compose('work', { cut: false, fill: false });
    const box = fitInto(el, after.width, after.height);
    el.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'se-compare';
    Object.assign(wrap.style, { width: box.w + 'px', height: box.h + 'px' });
    before.className = 'se-canvas checker'; after.className = 'se-canvas checker se-after';
    for (const c of [before, after]) { c.style.width = box.w + 'px'; c.style.height = box.h + 'px'; }
    wrap.append(before, after);
    const bar = document.createElement('div');
    bar.className = 'se-bar';
    bar.innerHTML = '<span></span>';
    wrap.appendChild(bar);
    wrap.insertAdjacentHTML('beforeend', '<div class="se-tag l">Before</div><div class="se-tag r">After</div>');
    el.appendChild(wrap);
    stageView = { kind: 'compare', wrap, after, bar, box };
    setCompare(S.compare);
    // Show the encoded result (compression included) once it is ready.
    if (S.est?.url && S.est.key === estKey()) showEncodedAfter();
  }
  function setCompare(p) {
    S.compare = Math.max(0, Math.min(100, p));
    if (stageView?.kind !== 'compare') return;
    stageView.after.style.clipPath = `inset(0 0 0 ${S.compare}%)`;
    stageView.bar.style.left = S.compare + '%';
  }
  function showEncodedAfter() {
    if (stageView?.kind !== 'compare' || !S.est?.url) return;
    const img = new Image();
    img.onload = () => {
      if (stageView?.kind !== 'compare') return;
      const ctx = stageView.after.getContext('2d');
      ctx.clearRect(0, 0, stageView.after.width, stageView.after.height);
      ctx.drawImage(img, 0, 0, stageView.after.width, stageView.after.height);
    };
    img.src = S.est.url;
  }
  document.addEventListener('pointerdown', (e) => {
    if (!stageView || stageView.kind !== 'compare' || !stageView.wrap.contains(e.target)) return;
    e.preventDefault();
    const r = stageView.wrap.getBoundingClientRect();
    const move = (ev) => setCompare(((ev.clientX - r.left) / r.width) * 100);
    move(e);
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });

  // ---------------------------------------------------------------- estimate
  let estTimer = 0, estToken = 0;
  const estKey = () => JSON.stringify([S.rot, S.flipH, S.flipV, S.angle, S.crop, S.resize, S.fill, out, !!S.mask, S.maskVer || 0]);
  function scheduleEstimate() {
    clearTimeout(estTimer);
    const token = ++estToken;
    $('seEst') && ($('seEst').innerHTML = '<span class="wd-muted">measuring…</span>');
    estTimer = setTimeout(async () => {
      if (!S.img) return;
      try {
        const key = estKey();
        const r = await encodeFinal(compose(1));
        if (token !== estToken) return;
        if (S.est?.url) URL.revokeObjectURL(S.est.url);
        S.est = { ...r, url: URL.createObjectURL(r.blob), key };
        renderStatus();
        showEncodedAfter();
      } catch (e) {
        if (token === estToken && $('seEst')) $('seEst').textContent = e.message;
      }
    }, 450);
  }

  // ---------------------------------------------------------------- panels
  const TABS = [['crop', 'Crop'], ['resize', 'Resize'], ['bg', 'Background'], ['export', 'Export'], ['info', 'Info'], ['colors', 'Colours']];

  function renderPanel() {
    $('seTabs').innerHTML = TABS.map(([id, l]) => `<button class="wd-tab" role="tab" data-setab="${id}" aria-selected="${S.tab === id}">${l}</button>`).join('');
    const p = $('sePanel');
    if (!S.img) { p.innerHTML = '<div class="wd-muted wd-small">Open an image to start editing.</div>'; return; }
    p.innerHTML = { crop: cropPanel, resize: resizePanel, bg: bgPanel, export: exportPanel, info: infoPanel, colors: colorsPanel }[S.tab]();
    if (S.tab === 'colors') renderColors();
  }

  const btn = (act, label, cls = '', title = '') => `<button class="wd-btn wd-btn-sm ${cls}" data-se="${act}"${title ? ` title="${esc(title)}"` : ''}>${label}</button>`;

  function cropPanel() {
    return `
      <label class="wd-label">Aspect ratio</label>
      <div class="se-chips">${ASPECTS.map(([v, l]) => `<button class="wd-chip" data-aspect="${v}" aria-pressed="${S.aspect === v}">${l}</button>`).join('')}</div>
      <label class="wd-label" style="margin-top:14px">Rotate & flip</label>
      <div class="wd-row">${btn('rotl', '⟲ 90°', '', 'Rotate left')}${btn('rotr', '⟳ 90°', '', 'Rotate right')}${btn('fliph', '⇋ Flip', S.flipH ? 'on' : '', 'Mirror left-right')}${btn('flipv', '⇵ Flip', S.flipV ? 'on' : '', 'Flip upside down')}</div>
      <label class="wd-label" style="margin-top:14px">Straighten: <span id="seAngleVal">${S.angle}°</span></label>
      <input type="range" min="-45" max="45" step="0.5" value="${S.angle}" data-sein="angle">
      <div class="wd-small wd-muted" style="margin-top:6px">Drag the box or its handles on the image. Drag outside the box to draw a new one.</div>
      <div class="wd-row" style="margin-top:12px">${btn('resetcrop', 'Reset crop')}${btn('resetall', 'Reset everything', 'wd-btn-ghost')}</div>`;
  }

  function resizePanel() {
    const r = S.resize;
    const sz = outputSize();
    return `
      <div class="wd-tabs se-seg">${[['none', 'Original'], ['exact', 'Exact'], ['percent', 'Percent'], ['preset', 'Preset']].map(([v, l]) => `<button class="wd-tab" data-rmode="${v}" aria-selected="${r.mode === v}">${l}</button>`).join('')}</div>
      ${r.mode === 'none' ? `<div class="wd-small wd-muted" style="margin-top:10px">Output is the cropped size: <b>${sz.cw} × ${sz.ch}</b>.</div>` : ''}
      ${r.mode === 'exact' ? `
        <div class="wd-row" style="margin-top:12px">
          <div class="wd-grow"><label class="wd-label">Width</label><input class="wd-input" type="number" min="1" max="16384" value="${r.w}" data-sein="rw"></div>
          <div class="wd-grow"><label class="wd-label">Height</label><input class="wd-input" type="number" min="1" max="16384" value="${r.h}" data-sein="rh"></div>
        </div>
        <label class="wd-row wd-small" style="margin-top:8px"><input type="checkbox" data-sein="lock" ${r.lock ? 'checked' : ''}> Keep proportions</label>
        ${r.lock ? '' : `<label class="wd-label" style="margin-top:10px">If the shape differs</label>
          <select class="wd-select" data-sein="fit">
            <option value="cover" ${r.fit === 'cover' ? 'selected' : ''}>Crop to fill</option>
            <option value="contain" ${r.fit === 'contain' ? 'selected' : ''}>Fit inside (transparent / background borders)</option>
            <option value="stretch" ${r.fit === 'stretch' ? 'selected' : ''}>Stretch</option>
          </select>`}` : ''}
      ${r.mode === 'percent' ? `
        <label class="wd-label" style="margin-top:12px">Scale: <span id="sePctVal">${r.pct}</span>% → ${sz.W} × ${sz.H}</label>
        <input type="range" min="1" max="400" value="${r.pct}" data-sein="pct">
        <div class="se-chips" style="margin-top:8px">${[25, 50, 75, 100, 150, 200].map((v) => `<button class="wd-chip" data-pct="${v}" aria-pressed="${r.pct === v}">${v}%</button>`).join('')}</div>` : ''}
      ${r.mode === 'preset' ? `
        <select class="wd-select" style="margin-top:12px" data-sein="preset"><option value="">Choose a size…</option>${PRESETS.map(([n, w, h], i) => `<option value="${i}" ${String(i) === r.preset ? 'selected' : ''}>${esc(n)} · ${w}×${h}</option>`).join('')}</select>
        <div class="wd-small wd-muted" style="margin-top:6px">Presets fill the exact size and trim the edges. Tip: set the matching aspect ratio in Crop to choose what's kept.</div>` : ''}`;
  }

  function bgPanel() {
    const m = S.bgMode || 'auto';
    return `
      <div class="wd-small wd-muted">Runs on this device; nothing is uploaded. The first run takes a few seconds.</div>
      <label class="wd-label" style="margin-top:12px">Subject</label>
      <select class="wd-select" data-sein="bgMode">
        <option value="auto" ${m === 'auto' ? 'selected' : ''}>Auto (tries both, keeps the cleaner cut)</option>
        <option value="general" ${m === 'general' ? 'selected' : ''}>Object, product, animal, logo</option>
        <option value="portrait" ${m === 'portrait' ? 'selected' : ''}>Person / portrait</option>
      </select>
      <div class="wd-row" style="margin-top:12px">${btn('removebg', S.mask ? 'Run again' : 'Remove background', 'wd-btn-primary')}${S.mask ? btn('undobg', 'Restore background', 'wd-btn-ghost') : ''}</div>
      <div class="wd-small" id="seBgStatus" style="margin-top:8px"></div>
      ${S.mask ? `
        <label class="wd-label" style="margin-top:14px">New background</label>
        <div class="se-chips">${[['transparent', 'Transparent'], ['color', 'Colour'], ['blur', 'Blurred original']].map(([v, l]) => `<button class="wd-chip" data-fill="${v}" aria-pressed="${S.fill.mode === v}">${l}</button>`).join('')}</div>
        ${S.fill.mode === 'color' ? `<input type="color" class="se-color" value="${S.fill.color}" data-sein="fillColor">` : ''}
        ${S.fill.mode === 'blur' ? `<label class="wd-label" style="margin-top:8px">Blur: ${S.fill.blur}</label><input type="range" min="2" max="60" value="${S.fill.blur}" data-sein="blur">` : ''}
        <label class="wd-label" style="margin-top:14px">Touch up</label>
        <label class="wd-row wd-small"><input type="checkbox" data-sein="brushOn" ${S.brush.on ? 'checked' : ''}> Paint on the image to fix the edges</label>
        ${S.brush.on ? `<div class="se-chips" style="margin-top:8px"><button class="wd-chip" data-brush="erase" aria-pressed="${S.brush.erase}">Erase</button><button class="wd-chip" data-brush="restore" aria-pressed="${!S.brush.erase}">Restore</button></div>
          <label class="wd-label" style="margin-top:8px">Brush size: ${S.brush.size}px</label><input type="range" min="4" max="160" value="${S.brush.size}" data-sein="brushSize">` : ''}
        ${out.mime === 'image/jpeg' && S.fill.mode === 'transparent' ? '<div class="wd-notice" style="margin-top:10px">JPEG can’t be transparent. Choose PNG, WebP or AVIF in Export to keep the cut-out.</div>' : ''}` : ''}`;
  }

  function exportPanel() {
    const sup = IC.supports;
    const opt = (m, label) => `<option value="${m}" ${out.mime === m ? 'selected' : ''} ${sup[m] === false ? 'disabled' : ''}>${label}${sup[m] === false ? ' (not supported here)' : ''}</option>`;
    const isLossy = lossy(out.mime);
    return `
      <label class="wd-label">Format</label>
      <select class="wd-select" data-sein="mime">
        ${opt('image/jpeg', 'JPEG (.jpg): photos, smallest')}${opt('image/png', 'PNG (.png): lossless, transparency')}${opt('image/webp', 'WebP (.webp): small, transparency')}${opt('image/avif', 'AVIF (.avif): smallest, newer')}${opt('image/svg+xml', 'SVG (.svg): picture inside an SVG file')}
      </select>
      ${out.mime === 'image/svg+xml' ? '<div class="wd-small wd-muted" style="margin-top:6px">The picture is stored as PNG inside the SVG; it isn’t turned into vector shapes.</div>' : ''}
      ${out.mime !== 'image/svg+xml' ? `
        <label class="wd-label" style="margin-top:14px">Size</label>
        <div class="wd-tabs se-seg">${[['quality', isLossy ? 'Quality' : 'Best'], ['target', 'Target size']].map(([v, l]) => `<button class="wd-tab" data-qmode="${v}" aria-selected="${out.qMode === v}">${l}</button>`).join('')}</div>
        ${out.qMode === 'quality' && isLossy ? `<label class="wd-label" style="margin-top:10px">Quality: <span id="seQVal">${out.quality}</span>%</label><input type="range" min="5" max="100" value="${out.quality}" data-sein="quality">` : ''}
        ${out.qMode === 'quality' && !isLossy ? '<div class="wd-small wd-muted" style="margin-top:8px">PNG is lossless: the file is as small as it can be without changing pixels.</div>' : ''}
        ${out.qMode === 'target' ? `<div class="wd-row" style="margin-top:10px"><input class="wd-input wd-grow" type="number" min="1" step="any" value="${out.target}" data-sein="target"><select class="wd-select" style="width:80px" data-sein="unit"><option value="1024" ${out.unit === 1024 ? 'selected' : ''}>KB</option><option value="1048576" ${out.unit === 1048576 ? 'selected' : ''}>MB</option></select></div>
          <div class="wd-small wd-muted" style="margin-top:6px">${isLossy ? 'Best quality that fits; if needed the picture is made smaller.' : 'PNG reaches a size only by making the picture smaller.'}</div>` : ''}` : ''}
      ${out.mime === 'image/jpeg' ? `<label class="wd-label" style="margin-top:14px">Background for transparent areas</label><input type="color" class="se-color" value="${out.jpegBg}" data-sein="jpegBg">` : ''}
      <div class="wd-small wd-muted" style="margin-top:14px">🔒 Saved images never carry EXIF, GPS or other hidden metadata.</div>
      <label class="wd-label" style="margin-top:14px">More</label>
      <div class="wd-row">${btn('copy', 'Copy image')}${btn('favicon', 'Favicon pack (.zip)', '', 'favicon.ico, PNG icons and a web manifest')}</div>`;
  }

  function infoPanel() {
    const m = S.meta;
    const [ow, oh] = [S.w, S.h];
    const g = (a, b) => (b ? g(b, a % b) : a);
    const d = g(ow, oh);
    const rows = [
      ['File', esc(S.file.name)], ['Type', m.kind.toUpperCase()], ['File size', fmt(S.bytes.length)],
      ['Dimensions', `${ow} × ${oh}`], ['Megapixels', (ow * oh / 1e6).toFixed(2) + ' MP'],
      ['Aspect ratio', d > 1 && ow / d <= 64 ? `${ow / d}:${oh / d}` : (ow / oh).toFixed(3) + ':1'],
      ['Transparency', hasAlpha() ? 'Yes' : 'No'],
    ];
    const groups = m.groups.map((gr) => `<div class="se-meta"><div class="wd-row"><b class="wd-grow">${esc(gr.name)}</b>${gr.removable ? '<span class="wd-badge wd-badge-amber">removable</span>' : ''}<span class="wd-small wd-muted">${fmt(gr.bytes)}</span></div>
      ${gr.fields.map(([k, v]) => `<div class="se-kv"><span>${esc(k)}</span><span>${esc(v)}</span></div>`).join('')}</div>`).join('');
    return `
      ${rows.map(([k, v]) => `<div class="se-kv"><span>${k}</span><span>${v}</span></div>`).join('')}
      <label class="wd-label" style="margin-top:14px">Metadata</label>
      ${m.gps ? '<div class="wd-notice" style="margin-bottom:8px">📍 This photo contains a GPS location.</div>' : ''}
      ${groups || '<div class="wd-small wd-muted">No metadata found.</div>'}
      ${m.canClean ? `
        <label class="wd-row wd-small" style="margin-top:12px"><input type="checkbox" id="seKeepIcc" checked> Keep the colour profile</label>
        <div class="wd-row" style="margin-top:8px">${btn('clean', 'Save a clean copy', 'wd-btn-primary', 'Removes EXIF, GPS, XMP, IPTC and comments without re-encoding')}</div>
        <div class="wd-small wd-muted" style="margin-top:6px">Same pixels, same quality: only the hidden data is removed.${m.orientation > 1 ? ' This photo is stored rotated; the clean copy may show sideways in some apps. Export it instead to keep it upright.' : ''}</div>` : `<div class="wd-small wd-muted" style="margin-top:8px">${m.kind.toUpperCase()} files can’t be cleaned in place. Export the image instead: exports never keep metadata.</div>`}`;
  }

  function hasAlpha() {
    if (S._alpha !== undefined && S._alphaFor === S.img) return S._alpha;
    const c = canvasOf(S.img, Math.min(200, S.w), Math.min(200, S.h));
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let a = false;
    for (let i = 3; i < d.length; i += 4) if (d[i] < 250) { a = true; break; }
    S._alphaFor = S.img;
    return (S._alpha = a);
  }

  // Colours: k-means over a sample of the (edited) image.
  function colorsPanel() {
    return `<div class="wd-row"><label class="wd-label wd-grow" style="margin:0">Main colours</label>
      <select class="wd-select" style="width:auto" data-sein="nColors">${[5, 8, 12].map((n) => `<option ${S.nColors === n ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
      <div id="seSwatches" class="se-swatches"><div class="wd-small wd-muted">Working…</div></div>
      <div class="wd-row" style="margin-top:10px">${btn('copycss', 'Copy as CSS')}</div>
      <div class="wd-small wd-muted" style="margin-top:6px">Click a colour to copy its HEX value.</div>`;
  }
  function palette(n) {
    const c = compose('work', { fill: false });
    const k = Math.min(1, 160 / Math.max(c.width, c.height));
    const s = canvasOf(c, c.width * k, c.height * k);
    const d = s.getContext('2d').getImageData(0, 0, s.width, s.height).data;
    const px = [];
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200) px.push([d[i], d[i + 1], d[i + 2]]);
    if (!px.length) return [];
    // k-means++ seeding with a fixed step so results are stable.
    const dist = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
    const cent = [px[Math.floor(px.length / 2)].slice()];
    while (cent.length < n) {
      let far = null, fd = -1;
      for (let i = 0; i < px.length; i += 7) { const m = Math.min(...cent.map((c2) => dist(px[i], c2))); if (m > fd) { fd = m; far = px[i]; } }
      if (!far || fd === 0) break;
      cent.push(far.slice());
    }
    const lab = new Uint16Array(px.length);
    for (let it = 0; it < 12; it++) {
      const sum = cent.map(() => [0, 0, 0, 0]);
      for (let i = 0; i < px.length; i++) {
        let b = 0, bd = Infinity;
        for (let j = 0; j < cent.length; j++) { const dd = dist(px[i], cent[j]); if (dd < bd) { bd = dd; b = j; } }
        lab[i] = b; const s2 = sum[b]; s2[0] += px[i][0]; s2[1] += px[i][1]; s2[2] += px[i][2]; s2[3]++;
      }
      sum.forEach((s2, j) => { if (s2[3]) cent[j] = [s2[0] / s2[3], s2[1] / s2[3], s2[2] / s2[3]]; });
    }
    const counts = cent.map(() => 0);
    for (let i = 0; i < px.length; i++) counts[lab[i]]++;
    return cent.map((c2, j) => ({ rgb: c2.map(Math.round), share: counts[j] / px.length })).filter((x) => x.share > 0).sort((a, b) => b.share - a.share);
  }
  const hex = (rgb) => '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();
  function renderColors() {
    setTimeout(() => {
      const list = palette(S.nColors || 8);
      S.palette = list;
      const el = $('seSwatches');
      if (!el) return;
      el.innerHTML = list.map((c) => `<button class="se-swatch" data-copy="${hex(c.rgb)}" title="Copy ${hex(c.rgb)}"><span style="background:${hex(c.rgb)}"></span><b>${hex(c.rgb)}</b><small>rgb(${c.rgb.join(', ')}) · ${Math.round(c.share * 100)}%</small></button>`).join('') || '<div class="wd-small wd-muted">No solid colours found.</div>';
    }, 0);
  }

  // ---------------------------------------------------------------- status & render
  function renderStatus() {
    const el = $('seStatus');
    if (!S.img) { el.innerHTML = ''; return; }
    const sz = outputSize();
    const e = S.est && S.est.key === estKey() ? S.est : null;
    const change = e ? Math.round((e.blob.size / S.bytes.length - 1) * 100) : null;
    el.innerHTML = `<span class="wd-ellipsis wd-grow"><b>${esc(S.file.name)}</b> · ${S.w}×${S.h} · ${fmt(S.bytes.length)}</span>
      <span>→ <b>${e ? `${e.w}×${e.h}` : `${sz.W}×${sz.H}`}</b> · ${NAME[out.mime]} · <span id="seEst">${e ? `<b>${fmt(e.blob.size)}</b> <span class="${change <= 0 ? 'se-good' : 'se-bad'}">${change > 0 ? '+' : ''}${change}%</span>${e.q && out.qMode === 'target' ? ` · ${Math.round(e.q * 100)}% quality` : ''}${e.w !== sz.W ? ' · made smaller to fit' : ''}` : '<span class="wd-muted">measuring…</span>'}</span></span>`;
    $('seSave').disabled = !e && !S.img;
  }

  function renderAll() {
    const has = !!S.img;
    $('seSave').hidden = !has; $('seClose').hidden = !has; $('seOpen').hidden = !has;
    renderPanel();
    drawStage();
    renderStatus();
    if (has) scheduleEstimate();
  }

  function afterEdit({ stage: redraw = true, panel = false } = {}) {
    if (panel) renderPanel();
    if (redraw) drawStage(); else placeCrop();
    renderStatus();
    scheduleEstimate();
  }

  // ---------------------------------------------------------------- events
  $('seTabs').addEventListener('click', (e) => {
    const t = e.target.closest('[data-setab]');
    if (!t) return;
    S.tab = t.dataset.setab;
    renderPanel(); drawStage();
  });

  $('sePanel').addEventListener('input', (e) => {
    const k = e.target.dataset.sein;
    if (!k) return;
    const v = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    const r = S.resize;
    switch (k) {
      case 'angle': S.angle = Number(v); $('seAngleVal').textContent = S.angle + '°'; S.crop = clampCrop(S.crop); return afterEdit();
      case 'rw': r.w = Math.max(1, Number(v) | 0); if (r.lock) { const s = outputSize(); r.h = Math.max(1, Math.round(r.w * s.ch / s.cw)); syncInput('rh', r.h); } return afterEdit({ stage: true });
      case 'rh': r.h = Math.max(1, Number(v) | 0); if (r.lock) { const s = outputSize(); r.w = Math.max(1, Math.round(r.h * s.cw / s.ch)); syncInput('rw', r.w); } return afterEdit({ stage: true });
      case 'lock': r.lock = v; if (v) { const s = outputSize(); r.h = Math.max(1, Math.round(r.w * s.ch / s.cw)); } return afterEdit({ panel: true });
      case 'fit': r.fit = v; return afterEdit();
      case 'pct': r.pct = Number(v); $('sePctVal').textContent = v; return afterEdit({ panel: e.type === 'change' });
      case 'preset': { r.preset = v; const p = PRESETS[+v]; if (p) { r.w = p[1]; r.h = p[2]; } return afterEdit(); }
      case 'bgMode': S.bgMode = v; return;
      case 'fillColor': S.fill.color = v; return afterEdit();
      case 'blur': S.fill.blur = Number(v); e.target.previousElementSibling.textContent = `Blur: ${v}`; return afterEdit();
      case 'brushOn': S.brush.on = v; renderPanel(); drawStage(); return;
      case 'brushSize': S.brush.size = Number(v); e.target.previousElementSibling.textContent = `Brush size: ${v}px`; return;
      case 'mime': out.mime = v; if (out.qMode === 'target' && v === 'image/svg+xml') out.qMode = 'quality'; keepOut(); return afterEdit({ panel: true, stage: false });
      case 'quality': out.quality = Number(v); $('seQVal').textContent = v; keepOut(); return afterEdit({ stage: false });
      case 'target': out.target = Number(v) || 0; keepOut(); return afterEdit({ stage: false });
      case 'unit': out.unit = Number(v); keepOut(); return afterEdit({ stage: false });
      case 'jpegBg': out.jpegBg = v; keepOut(); return afterEdit({ stage: false });
      case 'nColors': S.nColors = Number(v); return renderColors();
    }
  });
  const syncInput = (k, v) => { const el = document.querySelector(`[data-sein="${k}"]`); if (el) el.value = v; };
  function clampCrop(c) {
    const w = Math.min(1, c.w), h = Math.min(1, c.h);
    return { x: Math.min(1 - w, Math.max(0, c.x)), y: Math.min(1 - h, Math.max(0, c.y)), w, h };
  }

  $('sePanel').addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    const d = t.dataset;
    if (d.aspect) return setAspect(d.aspect), renderPanel();
    if (d.rmode) {
      S.resize.mode = d.rmode;
      if (d.rmode === 'exact' && (!S.resize.w || S.resize.mode)) { const s = outputSize(); if (S.resize.lock || !S.resize.w) { S.resize.w = s.cw; S.resize.h = s.ch; } }
      return afterEdit({ panel: true });
    }
    if (d.pct) { S.resize.pct = Number(d.pct); return afterEdit({ panel: true }); }
    if (d.fill) { S.fill.mode = d.fill; return afterEdit({ panel: true }); }
    if (d.brush) { S.brush.erase = d.brush === 'erase'; return renderPanel(); }
    if (d.qmode) { out.qMode = d.qmode; keepOut(); return afterEdit({ panel: true, stage: false }); }
    if (d.copy) { try { await navigator.clipboard.writeText(d.copy); wd.ui.toast(`Copied ${d.copy}`, 'ok'); } catch (_) { wd.ui.toast(d.copy); } return; }
    switch (d.se) {
      case 'rotl': S.rot -= 90; S.crop = { x: 0, y: 0, w: 1, h: 1 }; if (S.aspect !== 'free') setAspect(S.aspect); return afterEdit({ panel: true });
      case 'rotr': S.rot += 90; S.crop = { x: 0, y: 0, w: 1, h: 1 }; if (S.aspect !== 'free') setAspect(S.aspect); return afterEdit({ panel: true });
      case 'fliph': S.flipH = !S.flipH; return afterEdit({ panel: true });
      case 'flipv': S.flipV = !S.flipV; return afterEdit({ panel: true });
      case 'resetcrop': S.crop = { x: 0, y: 0, w: 1, h: 1 }; S.aspect = 'free'; return afterEdit({ panel: true });
      case 'resetall':
        Object.assign(S, { rot: 0, flipH: false, flipV: false, angle: 0, crop: { x: 0, y: 0, w: 1, h: 1 }, aspect: 'free', mask: null });
        S.resize = { ...S.resize, mode: 'none', preset: '' };
        return afterEdit({ panel: true });
      case 'removebg': return removeBg();
      case 'undobg': S.mask = null; S.brush.on = false; return afterEdit({ panel: true });
      case 'copy': return copyImage();
      case 'favicon': return faviconPack();
      case 'clean': return saveClean();
      case 'copycss': {
        const css = `:root {\n${(S.palette || []).map((c, i) => `  --color-${i + 1}: ${hex(c.rgb)};`).join('\n')}\n}`;
        try { await navigator.clipboard.writeText(css); wd.ui.toast('CSS copied', 'ok'); } catch (_) { wd.ui.toast('Copying isn’t available here', 'error'); }
        return;
      }
    }
  });

  async function removeBg() {
    const st = (s) => { const el = $('seBgStatus'); if (el) el.innerHTML = `<span class="wd-muted">${esc(s)}</span>`; };
    const b = document.querySelector('[data-se="removebg"]');
    if (b) b.disabled = true;
    try {
      // Model input is small, so the working copy is plenty; the mask is scaled to full size.
      const r = await window.ICBackground.removeBackground(S.work, S.work.width, S.work.height, S.bgMode || 'auto', st);
      const full = canvasOf(r.mask, S.w, S.h);
      S.mask = full;
      S.maskVer = (S.maskVer || 0) + 1;
      if (out.mime === 'image/jpeg') { out.mime = 'image/png'; keepOut(); }
      afterEdit({ panel: true });
      st(`Done · ${r.model === 'portrait' ? 'portrait' : 'object'} model`);
    } catch (e) {
      st('');
      wd.ui.toast(e.message, 'error');
      if (b) b.disabled = false;
    }
  }

  async function copyImage() {
    try {
      const blob = await IC.encode(compose(1), 'image/png');
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      wd.ui.toast('Image copied', 'ok');
    } catch (_) { wd.ui.toast('Copying images isn’t available here. Use Save instead.', 'error'); }
  }

  async function saveBlob(name, blob) {
    const saved = await wd.files.save({ name, blob, subdir: 'Edited' });
    $('seResult').innerHTML = `<div class="wd-item"><div class="wd-grow"><div class="wd-ellipsis">✅ ${esc(saved.name)}</div><div class="wd-small wd-muted">${fmt(saved.size)}</div></div>
      <button class="wd-btn wd-btn-sm" data-open="${esc(saved.path)}">Open</button><button class="wd-btn wd-btn-sm" data-reveal="${esc(saved.path)}">View in folder</button></div>`;
    return saved;
  }

  async function saveClean() {
    try {
      const clean = window.ICMeta.clean(S.bytes, { keepIcc: $('seKeepIcc')?.checked !== false });
      const ext = (S.file.name.match(/\.[^.]+$/) || ['.' + S.meta.kind])[0];
      const saved = await saveBlob(`${stem()}-clean${ext}`, new Blob([clean]));
      wd.ui.toast(`Removed ${fmt(S.bytes.length - clean.length)} of metadata`, 'ok');
      return saved;
    } catch (e) { wd.ui.toast(e.message, 'error'); }
  }

  // Favicon pack: ICO (16/32/48) + PNG icons + web manifest, zipped.
  async function faviconPack() {
    try {
      if (!window.JSZip) throw new Error('ZIP support is not available');
      const src = compose(1);
      const square = (size) => {
        const c = canvasOf(null, size, size);
        const s = Math.max(size / src.width, size / src.height);
        c.getContext('2d').drawImage(src, (size - src.width * s) / 2, (size - src.height * s) / 2, src.width * s, src.height * s);
        return c;
      };
      const png = async (size) => new Uint8Array(await (await IC.encode(square(size), 'image/png')).arrayBuffer());
      const ico = [16, 32, 48];
      const icoPngs = await Promise.all(ico.map(png));
      const head = 6 + 16 * ico.length;
      const total = head + icoPngs.reduce((s, p) => s + p.length, 0);
      const buf = new Uint8Array(total);
      const dv = new DataView(buf.buffer);
      dv.setUint16(2, 1, true); dv.setUint16(4, ico.length, true);
      let off = head;
      ico.forEach((size, i) => {
        const e = 6 + i * 16;
        buf[e] = size; buf[e + 1] = size; dv.setUint16(e + 4, 1, true); dv.setUint16(e + 6, 32, true);
        dv.setUint32(e + 8, icoPngs[i].length, true); dv.setUint32(e + 12, off, true);
        buf.set(icoPngs[i], off); off += icoPngs[i].length;
      });
      const zip = new window.JSZip();
      zip.file('favicon.ico', buf);
      zip.file('favicon-16x16.png', await png(16));
      zip.file('favicon-32x32.png', await png(32));
      zip.file('apple-touch-icon.png', await png(180));
      zip.file('android-chrome-192x192.png', await png(192));
      zip.file('android-chrome-512x512.png', await png(512));
      zip.file('site.webmanifest', JSON.stringify({ name: stem(), short_name: stem(), icons: [{ src: '/android-chrome-192x192.png', sizes: '192x192', type: 'image/png' }, { src: '/android-chrome-512x512.png', sizes: '512x512', type: 'image/png' }], theme_color: '#ffffff', background_color: '#ffffff', display: 'standalone' }, null, 2));
      zip.file('README.txt', 'Put these files in your site root and add to <head>:\n\n<link rel="icon" href="/favicon.ico" sizes="any">\n<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png">\n<link rel="icon" type="image/png" sizes="16x16" href="/favicon-16x16.png">\n<link rel="apple-touch-icon" href="/apple-touch-icon.png">\n<link rel="manifest" href="/site.webmanifest">\n');
      const blob = await zip.generateAsync({ type: 'blob' });
      await saveBlob(`${stem()}-favicons.zip`, blob);
    } catch (e) { wd.ui.toast(e.message, 'error'); }
  }

  $('seSave').onclick = async () => {
    $('seSave').disabled = true;
    try {
      clearTimeout(estTimer);
      const r = S.est && S.est.key === estKey() ? S.est : await encodeFinal(compose(1));
      const name = `${stem()}-edited.${EXT[out.mime]}`;
      await saveBlob(name, r.blob);
    } catch (e) { wd.ui.toast(e.message, 'error'); }
    $('seSave').disabled = false;
  };
  $('seOpen').onclick = pick;
  $('seClose').onclick = () => { Object.assign(S, { file: null, img: null, mask: null, est: null }); $('seResult').innerHTML = ''; renderAll(); };
  $('seResult').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b?.dataset.open) wd.files.open(b.dataset.open).catch((err) => wd.ui.toast(err.message, 'error'));
    if (b?.dataset.reveal) wd.files.reveal(b.dataset.reveal).catch((err) => wd.ui.toast(err.message, 'error'));
  });

  // Drop an image anywhere on the single view.
  const view = $('singleView');
  view.addEventListener('dragover', (e) => { e.preventDefault(); stage().classList.add('wd-over'); });
  view.addEventListener('dragleave', (e) => { if (!view.contains(e.relatedTarget)) stage().classList.remove('wd-over'); });
  view.addEventListener('drop', async (e) => {
    e.preventDefault(); e.stopPropagation();
    stage().classList.remove('wd-over');
    const f = [...(e.dataTransfer?.files || [])].find((x) => x.type.startsWith('image/') || /\.(heic|heif|avif|bmp|gif|svg)$/i.test(x.name));
    if (!f) return;
    await open({ name: f.name, size: f.size, url: URL.createObjectURL(f), bytes: new Uint8Array(await f.arrayBuffer()) });
  });
  window.addEventListener('resize', () => { if (S.img && !$('singleView').hidden) drawStage(); });

  window.ICSingle = { open, redraw: () => { if (S.img) drawStage(); }, state: S, out, render: renderAll };
  renderAll();
})();
