(() => {
  const wd = window.webdeck;
  const $ = (id) => document.getElementById(id);
  const esc = wd.ui.escape;

  /**
   * state: ready | working | done | error. outs: converted files kept in memory
   * until downloaded ({blob,url,w,h,size,name,mime,px,path?}). used: options
   * the image was converted with, restored by Re-edit.
   * @type {{id:string,name:string,src:string,size:number,w?:number,h?:number,img?:HTMLImageElement,state:string,outs:any[],error?:string,sel:boolean,used?:any}[]}
   */
  let items = [];
  let busy = false;
  let activeId = null;  // image shown in the preview
  let activeOut = 0;    // which output size the preview shows
  let sessionFolder = null;

  const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif', 'image/svg+xml': 'svg' };

  // Which formats this WebView can write (decided once).
  const canEncode = (mime) => {
    const c = document.createElement('canvas');
    c.width = c.height = 2;
    return String(c.toDataURL(mime) || '').startsWith('data:' + mime);
  };
  const supports = { 'image/jpeg': true, 'image/png': true, 'image/webp': canEncode('image/webp'), 'image/avif': canEncode('image/avif'), 'image/svg+xml': true };

  const PRESETS = [
    ['Instagram square', 1080, 1080], ['Instagram portrait', 1080, 1350], ['Instagram landscape', 1080, 566],
    ['Story / Reels / TikTok', 1080, 1920], ['Facebook post', 1200, 630], ['Facebook cover', 1640, 624],
    ['X post', 1600, 900], ['X header', 1500, 500], ['LinkedIn post', 1200, 627], ['LinkedIn banner', 1584, 396],
    ['YouTube thumbnail', 1280, 720], ['YouTube banner', 2560, 1440], ['Pinterest pin', 1000, 1500],
    ['Slack / Discord avatar', 1024, 1024], ['Passport photo (35×45 mm @300dpi)', 413, 531],
  ];

  // --- options -------------------------------------------------------------
  const TOGGLES = { useFormat: 'formatBody', useQuality: 'qualityBody', useResize: 'resizeBody', usePixel: 'pixelBody', useAspect: 'aspectBody', useRotate: 'rotateBody', useCutout: 'cutoutBody' };
  const FIELDS = ['angle', 'cutFill', 'cutColor', 'format', 'quality', 'qMode', 'targetSize', 'targetUnit', 'resize', 'exactW', 'exactH', 'pct', 'pixel', 'aspect', 'fitResize', 'fitFrame', 'fitAspect', 'bg', 'subfolder', 'autoSave', 'rotate', 'flipH', 'flipV', 'cutoutMode', ...Object.keys(TOGGLES)];

  const FITS = ['fitResize', 'fitFrame', 'fitAspect'];
  // Keep the crop/fit dropdowns in step: changing one changes them all.
  FITS.forEach((id) => $(id).addEventListener('change', () => FITS.forEach((other) => { $(other).value = $(id).value; })));

  function opts() {
    const [rw, rh] = $('aspect').value.split(':').map(Number);
    return {
      useFormat: $('useFormat').checked,
      useQuality: $('useQuality').checked,
      useResize: $('useResize').checked,
      usePixel: $('usePixel').checked,
      useAspect: $('useAspect').checked,
      useRotate: $('useRotate').checked,
      rotate: Number($('rotate').value) || 0,
      flipH: $('flipH').checked,
      flipV: $('flipV').checked,
      useCutout: $('useCutout').checked,
      cutoutMode: $('cutoutMode').value,
      angle: Number($('angle').value) || 0,
      cutFill: $('cutFill').value,
      cutColor: $('cutColor').value,
      mime: $('format').value,
      quality: Number($('quality').value) / 100,
      qMode: $('qMode').value,
      targetSize: Number($('targetSize').value) || 0,
      targetUnit: Number($('targetUnit').value) || 1024,
      targetBytes: Math.round((Number($('targetSize').value) || 0) * (Number($('targetUnit').value) || 1024)),
      resize: $('resize').value,
      exactW: Math.min(16384, Math.max(1, Math.round(Number($('exactW').value)) || 1)),
      exactH: Math.min(16384, Math.max(1, Math.round(Number($('exactH').value)) || 1)),
      pct: Number($('pct').value) / 100,
      pixel: $('pixel').value,
      aspect: $('aspect').value,
      ratio: rw / rh,
      fit: $('fitFrame').value,
      bg: $('bg').value,
      subfolder: $('subfolder').checked,
      autoSave: $('autoSave').checked,
    };
  }

  function syncOptions() {
    const o = opts();
    for (const [id, body] of Object.entries(TOGGLES)) $(body).closest('.opt').classList.toggle('off', !$(id).checked);
    $('pngNote').hidden = !(o.useFormat && o.mime === 'image/png');
    $('svgNote').hidden = !(o.useFormat && o.mime === 'image/svg+xml');
    $('angleVal').textContent = o.angle;
    $('cutColor').hidden = o.cutFill !== 'color';
    const reshapes = o.useAspect || o.usePixel || (o.useResize && o.resize === 'exact');
    // One crop/fit setting, shown in Resize (exact) and Frame size. Aspect ratio
    // shows it only when neither of those does.
    $('fitAspectWrap').hidden = o.usePixel || (o.useResize && o.resize === 'exact');
    // Background is used for JPEG output (no transparency) and for "Fit" borders.
    $('bgRow').hidden = !((!o.useFormat || o.mime === 'image/jpeg') || (reshapes && mayPad(o.fit)) || (o.useCutout && o.useFormat && o.mime === 'image/jpeg'));
    document.querySelectorAll('.fit-hint').forEach((el) => { el.textContent = mayPad(o.fit) ? 'Empty areas are filled with the background colour below.' : ''; });
    $('exactRow').hidden = o.resize !== 'exact';
    $('pctRow').hidden = o.resize !== 'percent';
    $('qualityVal').textContent = $('quality').value;
    $('qPctRow').hidden = o.qMode === 'target';
    $('qTargetRow').hidden = o.qMode !== 'target';
    $('pctVal').textContent = $('pct').value;
    const note = $('webpNote');
    note.hidden = !(o.useFormat && supports[o.mime] === false);
    note.textContent = `This system can’t write ${MIME_NAME[o.mime]} files. Pick JPEG, PNG${supports['image/webp'] ? ' or WebP' : ''} instead.`;
    try { localStorage.setItem('ic-opts', JSON.stringify(o)); } catch (_) {}
    schedulePreview();
  }

  function restoreOptions() {
    try { applyOptions(JSON.parse(localStorage.getItem('ic-opts') || 'null')); } catch (_) {}
  }

  function applyOptions(saved) {
    if (!saved) return;
    const o = { ...saved };
    const set = (id, v) => { if (v !== undefined && v !== null) $(id).value = v; };
    const check = (id, v) => { if (typeof v === 'boolean') $(id).checked = v; };
    set('format', o.mime); if (o.quality) set('quality', Math.round(o.quality * 100));
    set('qMode', o.qMode); set('targetSize', o.targetSize); if (o.targetUnit) set('targetUnit', String(o.targetUnit));
    // Older versions stored resize: 'none'/'max' and aspectMode.
    if (o.resize === 'none') { o.useResize = false; o.resize = 'exact'; }
    if (o.useResize === undefined && o.resize) o.useResize = true;
    if (o.resize === 'max') o.resize = 'exact';
    set('resize', o.resize); set('exactW', o.exactW); set('exactH', o.exactH);
    FITS.forEach((id) => set(id, o.fit || o.aspectMode));
    if (o.pct) set('pct', Math.round(o.pct * 100));
    if ($('pixel').querySelector(`option[value="${o.pixel}"]`)) set('pixel', o.pixel);
    set('aspect', o.aspect);
    set('bg', o.bg); check('subfolder', o.subfolder); check('autoSave', o.autoSave);
    if (o.rotate !== undefined) set('rotate', String(o.rotate));
    check('flipH', o.flipH); check('flipV', o.flipV); set('cutoutMode', o.cutoutMode);
    set('angle', o.angle); set('cutFill', o.cutFill); set('cutColor', o.cutColor);
    Object.keys(TOGGLES).forEach((id) => check(id, o[id]));
  }

  const webpSupported = supports['image/webp'];

  // --- adding & removing images ------------------------------------------------
  const byId = (id) => items.find((i) => i.id === id);
  const active = () => byId(activeId) || null;
  const selected = () => items.filter((i) => i.sel);
  const fmt = (n) => wd.ui.formatBytes(n || 0);

  function add(list) {
    const added = list.map((f) => ({ id: Math.random().toString(36).slice(2), name: f.name, src: f.src, path: f.path, size: f.size || 0, state: 'ready', outs: [], sel: false }));
    if (!added.length) return;
    items.push(...added);
    render();
    added.forEach(probe);
  }

  function probe(item) {
    fetch(item.src).then((r) => r.arrayBuffer()).then((b) => {
      item.bytes = new Uint8Array(b);
      item.meta = window.ICMeta.read(item.bytes);
      render();
    }).catch(() => {});
    loadImage(item.src).then(
      (img) => { item.img = img; item.w = img.naturalWidth; item.h = img.naturalHeight; render(); },
      (e) => { item.state = 'error'; item.error = e.message; render(); },
    );
  }

  function freeOutputs(item) {
    item.outs.forEach((x) => URL.revokeObjectURL(x.url));
    item.outs = [];
  }

  function removeItems(list) {
    const ids = new Set(list.map((i) => i.id));
    list.forEach(freeOutputs);
    items = items.filter((i) => !ids.has(i.id));
    if (!byId(activeId)) { activeId = null; activeOut = 0; }
    render();
  }

  // Puts converted images back to "ready" so they can be converted again.
  // For a single image the settings it was made with come back too.
  function reEdit(list, restoreSettings) {
    for (const i of list) {
      if (i.state === 'working' || !i.img) continue;
      freeOutputs(i); i.state = 'ready'; i.error = undefined;
    }
    if (restoreSettings && list[0]?.used) {
      const { subfolder, autoSave, ...settings } = list[0].used; // leave the save options alone
      applyOptions(settings); syncOptions();
    }
    activeOut = 0;
    render();
  }

  $('pick').onclick = async () => {
    try {
      const files = await wd.files.pick({ type: 'image', multiple: true });
      add(files.map((f) => ({ name: f.name, src: f.url, path: f.path, size: f.size })));
    } catch (e) {
      wd.ui.toast(e.message, 'error');
    }
  };

  const drop = $('drop');
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('wd-over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('wd-over')));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/') || /\.(heic|heif|tiff?|bmp|gif|avif)$/i.test(f.name));
    add(files.map((f) => ({ name: f.name, src: URL.createObjectURL(f), size: f.size })));
  });
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => e.preventDefault());

  // --- conversion -----------------------------------------------------------
  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Cannot read this image format'));
      img.src = src;
    });
  }

  // Original format, used when "Convert to" is off. Formats the canvas cannot
  // write (HEIC, GIF, BMP, TIFF…) fall back to PNG.
  function sourceMime(name) {
    const ext = (name.match(/\.([^.]+)$/) || [])[1]?.toLowerCase();
    if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
    if (ext === 'webp' && webpSupported) return 'image/webp';
    return 'image/png';
  }

  // Standard 16:9 frame for each pixel size (landscape).
  const PIXEL_SIZES = { 144: [256, 144], 240: [426, 240], 360: [640, 360], 480: [854, 480], 720: [1280, 720],
    1080: [1920, 1080], 1440: [2560, 1440], 2160: [3840, 2160], 4320: [7680, 4320] };

  // Final output size. Order: aspect ratio → pixel size → resize.
  // Exact width × height overrides the others; percent scales the result.
  function outputSize(iw, ih, o, pixel) {
    let W = iw, H = ih;
    if (pixel) {
      if (o.useAspect) {
        const r = o.ratio; // pixel size = the shorter side
        if (r >= 1) { H = pixel; W = Math.round(pixel * r); } else { W = pixel; H = Math.round(pixel / r); }
      } else {
        const [lw, lh] = PIXEL_SIZES[pixel];
        if (ih > iw) { W = lh; H = lw; } else { W = lw; H = lh; }
      }
    } else if (o.useAspect) {
      // Keep as much resolution as possible: crop shrinks one side, borders grow one side.
      // Keep the side the fit mode protects; crop shrinks the other side, borders grow it.
      const r = o.ratio, wide = iw / ih > r;
      const keepHeight = o.fit === 'fitHeight' || (o.fit === 'fitWidth' ? false : (o.fit === 'pad' ? !wide : wide));
      if (keepHeight) { H = ih; W = Math.round(ih * r); } else { W = iw; H = Math.round(iw / r); }
    }
    if (o.useResize && o.resize === 'exact') { W = o.exactW; H = o.exactH; }
    if (o.useResize && o.resize === 'percent') { W = Math.round(W * o.pct); H = Math.round(H * o.pct); }
    const MAX = 16384;
    const k = Math.min(1, MAX / W, MAX / H);
    return [Math.max(1, Math.round(W * k)), Math.max(1, Math.round(H * k))];
  }

  const mayPad = (fit) => fit === 'pad' || fit === 'fitHeight' || fit === 'fitWidth';

  // Where the whole image is drawn on the W × H canvas. Anything outside the
  // canvas is trimmed, anything left uncovered shows the background.
  function plan(iw, ih, o, pixel) {
    const [w, h] = outputSize(iw, ih, o, pixel);
    if (o.fit === 'stretch') return { w, h, src: [0, 0, iw, ih], dst: [0, 0, w, h] };
    const s = { crop: Math.max(w / iw, h / ih), pad: Math.min(w / iw, h / ih), fitHeight: h / ih, fitWidth: w / iw }[o.fit] ?? Math.max(w / iw, h / ih);
    const dw = iw * s, dh = ih * s;
    return { w, h, src: [0, 0, iw, ih], dst: [(w - dw) / 2, (h - dh) / 2, dw, dh] };
  }

  function pixelSizes(o) {
    if (!o.usePixel) return [null];
    return o.pixel === 'all' ? Object.keys(PIXEL_SIZES).map(Number) : [Number(o.pixel)];
  }

  const dims = (src) => [src.naturalWidth || src.width, src.naturalHeight || src.height];

  /** Largest upright rectangle inside a w×h rectangle turned by `rad`. */
  function innerRect(w, h, rad) {
    const sin = Math.abs(Math.sin(rad)), cos = Math.abs(Math.cos(rad));
    const long = Math.max(w, h), short = Math.min(w, h);
    if (short <= 2 * sin * cos * long || Math.abs(sin - cos) < 1e-10) {
      const x = 0.5 * short;
      return w >= h ? [x / sin, x / cos] : [x / cos, x / sin];
    }
    const c2 = cos * cos - sin * sin;
    return [(w * cos - h * sin) / c2, (h * cos - w * sin) / c2];
  }

  /** Rotate (90° steps), straighten (trimmed so no empty corners show) and flip. */
  function transform(src, o) {
    const angle = o.useRotate ? o.angle || 0 : 0;
    if (!o.useRotate || (!o.rotate && !o.flipH && !o.flipV && !angle)) return src;
    const [w, h] = dims(src);
    const turn = o.rotate % 180 !== 0;
    const bw = turn ? h : w, bh = turn ? w : h;
    const rad = (angle * Math.PI) / 180;
    const [iw, ih] = angle ? innerRect(bw, bh, rad) : [bw, bh];
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.floor(iw)); c.height = Math.max(1, Math.floor(ih));
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(c.width / 2, c.height / 2);
    ctx.rotate(((o.rotate * Math.PI) / 180) + rad);
    ctx.scale(o.flipH ? -1 : 1, o.flipV ? -1 : 1);
    ctx.drawImage(src, -w / 2, -h / 2);
    return c;
  }

  /** Puts a colour or a blurred copy of the original behind a cut-out. */
  function fillBehind(cut, orig, o) {
    if (o.cutFill !== 'color' && o.cutFill !== 'blur') return cut;
    const [w, h] = dims(cut);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    if (o.cutFill === 'color') { ctx.fillStyle = o.cutColor; ctx.fillRect(0, 0, w, h); }
    else {
      const r = Math.max(2, Math.round(Math.max(w, h) / 60));
      ctx.filter = `blur(${r}px)`;
      ctx.drawImage(orig, -r * 2, -r * 2, w + r * 4, h + r * 4);
      ctx.filter = 'none';
    }
    ctx.drawImage(cut, 0, 0);
    return c;
  }

  /** Background mask for an image, made once per model and kept with the image. */
  async function maskFor(item, mode) {
    item.masks ||= {};
    if (item.masks[mode]) return item.masks[mode];
    const [w, h] = dims(item.img);
    const k = Math.min(1, 1800 / Math.max(w, h));
    const small = document.createElement('canvas');
    small.width = Math.round(w * k); small.height = Math.round(h * k);
    small.getContext('2d').drawImage(item.img, 0, 0, small.width, small.height);
    const r = await window.ICBackground.removeBackground(small, small.width, small.height, mode);
    const full = document.createElement('canvas');
    full.width = w; full.height = h;
    const ctx = full.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(r.mask, 0, 0, w, h);
    return (item.masks[mode] = full);
  }

  /** The image after background removal and rotation, ready for resizing. */
  async function prepare(item, o) {
    let src = item.img;
    if (o.useCutout) {
      const [w, h] = dims(src);
      src = fillBehind(window.ICBackground.applyMask(src, await maskFor(item, o.cutoutMode), w, h), item.img, o);
    }
    return transform(src, o);
  }
  /** Same, without waiting: uses a background mask only if one is ready. */
  function prepareNow(item, o) {
    let src = item.img;
    const mask = o.useCutout && item.masks?.[o.cutoutMode];
    if (mask) { const [w, h] = dims(src); src = fillBehind(window.ICBackground.applyMask(src, mask, w, h), item.img, o); }
    return transform(src, o);
  }

  async function renderOne(img, o, mime, pixel) {
    const p = plan(...dims(img), o, pixel);
    const canvas = document.createElement('canvas');
    canvas.width = p.w; canvas.height = p.h;
    const ctx = canvas.getContext('2d');
    if (mime === 'image/jpeg' || mayPad(o.fit)) { ctx.fillStyle = o.bg; ctx.fillRect(0, 0, p.w, p.h); }
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, ...p.src, ...p.dst);
    if (o.useQuality && o.qMode === 'target' && o.targetBytes > 0) return encodeToTarget(canvas, mime, o.targetBytes);
    const quality = mime === 'image/png' || mime === 'image/svg+xml' || !o.useQuality ? undefined : o.quality;
    const blob = await encode(canvas, mime, quality);
    return { blob, w: p.w, h: p.h, q: quality };
  }

  async function encode(canvas, mime, quality) {
    if (mime === 'image/svg+xml') {
      // A PNG of the picture wrapped in an SVG file (not traced into vector shapes).
      const png = await encode(canvas, 'image/png');
      const b64 = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(png); });
      const { width: W, height: H } = canvas;
      return new Blob([`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><image width="${W}" height="${H}" href="${b64}" xlink:href="${b64}"/></svg>`], { type: mime });
    }
    const blob = await new Promise((r) => canvas.toBlob(r, mime, quality));
    if (!blob || blob.type !== mime) throw new Error('This system cannot encode ' + (EXT[mime] || mime).toUpperCase());
    return blob;
  }

  function shrink(src, factor) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(src.width * factor));
    c.height = Math.max(1, Math.round(src.height * factor));
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, c.width, c.height);
    return c;
  }

  // Best quality that fits the target; if the lowest quality is still too big,
  // the image is scaled down step by step. PNG can only shrink.
  async function encodeToTarget(canvas, mime, target) {
    let c = canvas;
    for (let step = 0; step < 14; step++) {
      if (mime === 'image/png' || mime === 'image/svg+xml') {
        const b = await encode(c, mime);
        if (b.size <= target) return { blob: b, w: c.width, h: c.height };
      } else {
        const top = await encode(c, mime, 0.95);
        if (top.size <= target) return { blob: top, w: c.width, h: c.height, q: 0.95 };
        let lo = 0.05, hi = 0.95, best = null, bestQ = 0;
        for (let i = 0; i < 7; i++) {
          const q = (lo + hi) / 2;
          const b = await encode(c, mime, q);
          if (b.size <= target) { best = b; bestQ = q; lo = q; } else hi = q;
        }
        if (!best) { const b = await encode(c, mime, 0.05); if (b.size <= target) { best = b; bestQ = 0.05; } }
        if (best) return { blob: best, w: c.width, h: c.height, q: bestQ };
      }
      if (c.width <= 16 || c.height <= 16) break;
      c = shrink(c, 0.85);
    }
    throw new Error(`Can't get this image under ${fmt(target)}`);
  }

  async function convertOne(item, o) {
    if (!item.img) item.img = await loadImage(item.src);
    const img = await prepare(item, o);
    const mime = o.useFormat ? o.mime : sourceMime(item.name);
    const stem = item.name.replace(/\.[^.]+$/, '') || 'image';
    const sizes = pixelSizes(o);
    const outs = [];
    try {
      for (const px of sizes) {
        const r = await renderOne(img, o, mime, px);
        const suffix = sizes.length > 1 ? '_' + px + 'p' : '';
        outs.push({ blob: r.blob, url: URL.createObjectURL(r.blob), w: r.w, h: r.h, size: r.blob.size, mime, px, name: stem + suffix + '.' + EXT[mime] });
      }
    } catch (e) {
      outs.forEach((x) => URL.revokeObjectURL(x.url));
      throw e;
    }
    return outs;
  }

  // What Convert works on: the ticked images, or else every image not yet converted.
  function convertTargets() {
    const sel = selected().filter((i) => i.img);
    return sel.length ? sel : items.filter((i) => i.state === 'ready' && i.img);
  }

  async function convert(targets) {
    const o = opts();
    if (o.useFormat && supports[o.mime] === false) { wd.ui.toast(`${MIME_NAME[o.mime]} can’t be written on this system`, 'error'); return; }
    targets = targets.filter((i) => i.img && i.state !== 'working');
    if (!targets.length || busy) return;
    busy = true; render();
    let ok = 0, saveError = null;
    for (const item of targets) {
      freeOutputs(item);
      item.state = 'working'; item.error = undefined; render();
      try {
        item.outs = await convertOne(item, o);
        item.used = o; item.state = 'done'; ok++;
      } catch (e) {
        item.state = 'error'; item.error = e.message;
      }
      if (item.id === activeId && item.state === 'done') activeId = null; // clear the preview
      if (item.state === 'done' && o.autoSave) {
        try { await save(item); } catch (e) { saveError = e; }
      }
      render();
    }
    busy = false; render();
    if (saveError) wd.ui.toast(saveError.message, 'error');
    else if (ok) wd.ui.toast(`Converted ${ok} image${ok === 1 ? '' : 's'}${o.autoSave ? ' and saved' : ' · press Download to save'}`, 'ok');
  }

  // --- saving -----------------------------------------------------------------
  function folder() {
    if (!$('subfolder').checked) return undefined;
    return (sessionFolder ||= 'Converted ' + new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '-'));
  }

  async function save(item) {
    for (const out of item.outs) {
      if (out.path) continue;
      const res = await wd.files.save({ name: out.name, blob: out.blob, subdir: folder() });
      out.path = res.path;
    }
  }

  const unsaved = (i) => i.state === 'done' && i.outs.some((x) => !x.path);

  async function download(list) {
    list = list.filter(unsaved);
    if (!list.length) { wd.ui.toast('Everything here is already saved'); return; }
    busy = true; render();
    let files = 0;
    try {
      for (const item of list) {
        files += item.outs.filter((x) => !x.path).length;
        await save(item);
        render();
      }
      wd.ui.toast(`Saved ${files} file${files === 1 ? '' : 's'} to Downloads`, 'ok');
    } catch (e) {
      wd.ui.toast(e.message, 'error');
    }
    busy = false; render();
  }

  const run = (p) => p.catch((e) => wd.ui.toast(e.message, 'error'));

  // Opens the system viewer (reveal = false) or shows the file in its folder
  // (reveal = true): the converted file, saved first if needed, or the
  // original if the image isn't converted yet.
  async function openFile(item, outIndex = 0, reveal = false) {
    try {
      let path = item.path;
      if (item.state === 'done') {
        const out = item.outs[outIndex] || item.outs[0];
        if (!out.path) { await save(item); render(); }
        path = out.path;
      }
      if (path) await (reveal ? wd.files.reveal(path) : wd.files.open(path));
    } catch (e) {
      wd.ui.toast(e.message, 'error');
    }
  }

  function preview(item) {
    activeId = item.id; activeOut = 0;
    render();
    renderPreview();
    $('previewCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // --- preview ------------------------------------------------------------------
  let pvTimer = null;
  function schedulePreview() { clearTimeout(pvTimer); pvTimer = setTimeout(renderPreview, 100); }

  const MIME_NAME = { 'image/jpeg': 'JPEG', 'image/png': 'PNG', 'image/webp': 'WebP', 'image/avif': 'AVIF', 'image/svg+xml': 'SVG' };
  const sizeLabel = (px, w, h) => (px ? px + 'p' : `${w}×${h}`);

  function renderPreview() {
    // Shown only for an image the user opened; closed when it converts.
    const item = active();
    $('previewCard').hidden = !item;
    if (!item) return;
    const img = $('pvImg'), canvas = $('pvCanvas');
    const show = (el) => { img.hidden = el !== img; canvas.hidden = el !== canvas; };
    const orig = item.w ? `${item.w}×${item.h} · ${fmt(item.size)}` : fmt(item.size);
    let badge = '', info = '', chips = [], actions = [];

    if (item.state === 'done') {
      activeOut = Math.min(activeOut, item.outs.length - 1);
      const out = item.outs[activeOut];
      if (img.getAttribute('src') !== out.url) img.src = out.url;
      show(img);
      const allSaved = item.outs.every((x) => x.path);
      badge = allSaved ? '<span class="wd-badge wd-badge-green">Saved</span>' : '<span class="wd-badge wd-badge-blue">Converted</span>';
      info = `${orig} → <b>${out.w}×${out.h}</b> · ${fmt(out.size)} · ${MIME_NAME[out.mime]}`;
      if (item.outs.length > 1) chips = item.outs.map((x, i) => [i, sizeLabel(x.px, x.w, x.h)]);
      if (!allSaved) actions.push(['download', item.outs.length > 1 ? `Download all ${item.outs.length}` : 'Download', 'wd-btn-primary']);
      actions.push(['folder', 'View in folder'], ['app', 'Open with app'], ['reedit', 'Re-edit']);
    } else if (!item.img) {
      if (img.getAttribute('src') !== item.src) img.src = item.src;
      show(img);
      badge = item.state === 'error' ? '<span class="wd-badge wd-badge-red">Can’t open</span>' : '';
      info = item.state === 'error' ? esc(item.error) : 'Loading…';
    } else if (item.state === 'working') {
      badge = '<span class="wd-badge wd-badge-blue">Converting…</span>';
      info = orig;
    } else {
      // Live preview of the current settings, drawn small for speed.
      const o = opts();
      const sizes = pixelSizes(o);
      activeOut = Math.min(activeOut, sizes.length - 1);
      const px = sizes[activeOut];
      const src = prepareNow(item, o);
      const p = plan(...dims(src), o, px);
      const mime = o.useFormat ? o.mime : sourceMime(item.name);
      const k = Math.min(1, 1400 / Math.max(p.w, p.h));
      canvas.width = Math.max(1, Math.round(p.w * k)); canvas.height = Math.max(1, Math.round(p.h * k));
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (mime === 'image/jpeg' || mayPad(o.fit)) { ctx.fillStyle = o.bg; ctx.fillRect(0, 0, canvas.width, canvas.height); }
      ctx.imageSmoothingQuality = 'high';
      if (mime !== 'image/jpeg' && !mayPad(o.fit)) canvas.classList.add('checker'); else canvas.classList.remove('checker');
      ctx.drawImage(src, ...p.src, ...p.dst.map((v) => v * k));
      show(canvas);
      badge = item.state === 'error'
        ? `<span class="wd-badge wd-badge-red" title="${esc(item.error)}">Failed</span>`
        : '<span class="wd-badge">Preview</span>';
      const cutPending = o.useCutout && !item.masks?.[o.cutoutMode];
      info = `${orig} → <b>${p.w}×${p.h}</b> · ${MIME_NAME[mime]}${item.state === 'error' ? ' · ' + esc(item.error) : ' · not converted yet'}${cutPending ? ' · background is removed when you convert' : ''} <span id="pvEst"></span>`;
      scheduleEstimate(item, o, mime, px);
      if (cutPending) actions.push(['cutout', 'Preview background removal']);
      actions.push(['editor', 'Edit in Single image']);
      if (sizes.length > 1) chips = sizes.map((s, i) => [i, sizeLabel(s)]);
      actions.push(['convert', 'Convert this image', 'wd-btn-primary']);
      if (item.path) actions.push(['folder', 'View original in folder']);
    }

    if (item.meta && (item.meta.gps || item.meta.removableBytes > 0)) {
      const m = item.meta;
      info += `<div style="margin-top:4px">${m.gps ? '📍 Has a GPS location · ' : ''}Hidden data: ${m.groups.filter((g) => g.removable).map((g) => esc(g.name)).join(', ') || 'none removable'}${m.removableBytes ? ` (${fmt(m.removableBytes)})` : ''}</div>`;
    }
    $('pvName').textContent = item.name;
    $('pvBadge').innerHTML = badge;
    $('pvInfo').innerHTML = info;
    $('pvChips').innerHTML = chips.map(([i, label]) => `<button class="chip${i === activeOut ? ' on' : ''}" data-out="${i}">${label}</button>`).join('');
    $('pvChips').hidden = !chips.length;
    $('pvActions').innerHTML = actions.map(([act, label, cls]) => `<button class="wd-btn wd-btn-sm ${cls || ''}" data-act="${act}"${busy ? ' disabled' : ''}>${label}</button>`).join('');
  }

  // Expected file size for the previewed image: a real full-size encode, debounced.
  let estTimer = null, estToken = 0;
  function scheduleEstimate(item, o, mime, px) {
    clearTimeout(estTimer);
    const token = ++estToken;
    estTimer = setTimeout(async () => {
      try {
        const src = prepareNow(item, o);
        const r = await renderOne(src, o, mime, px);
        if (token !== estToken || !$('pvEst')) return;
        const smaller = r.w !== plan(...dims(src), o, px).w ? ` · made smaller to ${r.w}×${r.h} to fit` : '';
        const q = o.useQuality && o.qMode === 'target' && r.q ? ` at ${Math.round(r.q * 100)}% quality` : '';
        $('pvEst').innerHTML = `· about <b>${fmt(r.blob.size)}</b>${q}${smaller}`;
      } catch (e) {
        if (token === estToken && $('pvEst')) $('pvEst').textContent = `· ${e.message}`;
      }
    }, 450);
  }

  $('previewCard').addEventListener('click', (e) => {
    const t = e.target.closest('button');
    const item = active();
    if (!t || !item) return;
    if (t.dataset.out) { activeOut = Number(t.dataset.out); renderPreview(); return; }
    switch (t.dataset.act) {
      case 'close': activeId = null; render(); break;
      case 'convert': convert([item]); break;
      case 'download': download([item]); break;
      case 'folder': openFile(item, activeOut, true); break;
      case 'app': openFile(item, activeOut, false); break;
      case 'reedit': reEdit([item], true); break;
      case 'editor':
        setMode('single');
        window.ICSingle.open({ name: item.name, size: item.size, url: item.src, path: item.path });
        break;
      case 'cutout': {
        t.disabled = true; t.textContent = 'Removing background…';
        maskFor(item, opts().cutoutMode).then(() => renderPreview(), (err) => { wd.ui.toast(err.message, 'error'); renderPreview(); });
        break;
      }
    }
  });

  // --- list & selection ---------------------------------------------------------
  $('convert').onclick = () => convert(convertTargets());
  $('openFolder').onclick = () => run(wd.files.openFolder());
  $('clear').onclick = () => removeItems([...items]);
  $('selectAll').onclick = () => {
    const all = items.length && items.every((i) => i.sel);
    items.forEach((i) => { i.sel = !all; });
    render();
  };
  $('downloadAll').onclick = () => download(items);
  // Lossless: same file and pixels, minus EXIF/GPS/comments (JPEG, PNG, WebP).
  $('cleanAll').onclick = async () => {
    const sel = selected();
    const list = (sel.length ? sel : items).filter((i) => i.meta?.canClean && i.meta.removableBytes > 0 && i.bytes);
    if (!list.length) return;
    busy = true; render();
    let n = 0, removed = 0;
    try {
      for (const i of list) {
        const clean = window.ICMeta.clean(i.bytes, { keepIcc: true });
        removed += i.bytes.length - clean.length;
        const stem = i.name.replace(/\.[^.]+$/, '') || 'image';
        const ext = (i.name.match(/\.[^.]+$/) || ['.' + i.meta.kind])[0];
        await wd.files.save({ name: `${stem}-clean${ext}`, blob: new Blob([clean]), subdir: folder() });
        n++;
      }
      wd.ui.toast(`Saved ${n} clean cop${n === 1 ? 'y' : 'ies'} · removed ${fmt(removed)} of hidden data`, 'ok');
    } catch (e) { wd.ui.toast(e.message, 'error'); }
    busy = false; render();
  };
  $('zipAll').onclick = async () => {
    const done = items.filter((i) => i.state === 'done');
    if (!done.length || !window.JSZip) return;
    busy = true; render();
    try {
      const zip = new window.JSZip();
      const used = new Set();
      for (const i of done) for (const x of i.outs) {
        let name = x.name, n = 1;
        while (used.has(name)) name = x.name.replace(/(\.[^.]+)$/, ` (${++n})$1`);
        used.add(name);
        zip.file(name, x.blob);
      }
      const blob = await zip.generateAsync({ type: 'blob' });
      const res = await wd.files.save({ name: `Images ${new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '-')}.zip`, blob });
      wd.ui.toast(`Saved ${used.size} images in ${res.name}`, 'ok');
    } catch (e) { wd.ui.toast(e.message, 'error'); }
    busy = false; render();
  };
  $('selbar').addEventListener('click', (e) => {
    const act = e.target.closest('button')?.dataset.bulk;
    const sel = selected();
    if (act === 'reedit') reEdit(sel, false);
    if (act === 'download') download(sel);
    if (act === 'remove') removeItems(sel);
    if (act === 'none') { items.forEach((i) => { i.sel = false; }); render(); }
  });

  // --- rendering --------------------------------------------------------------
  function render() {
    const sel = selected();
    const targets = convertTargets();
    $('convert').disabled = busy || targets.length === 0;
    $('convert').textContent = busy ? 'Working…'
      : sel.length ? `Convert ${targets.length} selected`
      : targets.length ? `Convert ${targets.length} image${targets.length === 1 ? '' : 's'}` : 'Convert';
    $('clear').hidden = items.length === 0 || busy;
    $('selectAll').hidden = items.length < 2 || busy;
    $('selectAll').textContent = items.length && items.every((i) => i.sel) ? 'Select none' : 'Select all';
    const pendingFiles = items.filter(unsaved).reduce((n, i) => n + i.outs.filter((x) => !x.path).length, 0);
    $('downloadAll').hidden = pendingFiles === 0 || busy;
    $('downloadAll').textContent = `Download all (${pendingFiles})`;
    const doneCount = items.filter((i) => i.state === 'done').length;
    $('zipAll').hidden = doneCount < 2 || busy || !window.JSZip;
    const cleanable = (sel.length ? sel : items).filter((i) => i.meta?.canClean && i.meta.removableBytes > 0);
    $('cleanAll').disabled = busy || !cleanable.length;
    $('cleanAll').textContent = cleanable.length ? `Remove hidden data only (${cleanable.length} image${cleanable.length === 1 ? '' : 's'})` : 'Remove hidden data only';
    $('selbar').hidden = sel.length === 0;
    $('selHint').hidden = items.length < 2 || sel.length > 0;
    $('selCount').textContent = `${sel.length} selected`;
    $('selbar').querySelectorAll('button').forEach((b) => { b.disabled = busy && b.dataset.bulk !== 'none'; });
    const total = items.reduce((s, i) => s + (i.size || 0), 0);
    $('summary').textContent = items.length ? `${items.length} image${items.length === 1 ? '' : 's'} · ${fmt(total)}` : '';
    $('drop').classList.toggle('compact', items.length > 0);

    const cur = active();
    $('thumbs').innerHTML = items.map((i) => {
      let state = '';
      if (i.state === 'working') state = '<span class="wd-badge wd-badge-blue">Converting…</span>';
      if (i.state === 'done') {
        const saved = i.outs.every((x) => x.path);
        const sizes = i.outs.map((x) => `<div class="out">→ <b>${x.w}×${x.h}</b> · ${fmt(x.size)}${x.path ? ' ✓' : ''}</div>`).join('');
        state = `<span class="wd-badge ${saved ? 'wd-badge-green">Saved' : 'wd-badge-blue">Converted'}${i.outs.length > 1 ? ' ' + i.outs.length : ''}</span>${sizes}`;
      }
      if (i.state === 'error') state = `<span class="wd-badge wd-badge-red" title="${esc(i.error)}">Failed</span>`;
      const id = esc(i.id);
      const links = busy || i.state === 'working' ? [] : [
        i.img && `<a href="#" data-open="${id}" title="Show in the preview">Open</a>`,
        (i.state === 'done' || i.path) && `<a href="#" data-view="${id}" title="Show the file in its folder">View</a>`,
        i.state === 'done' && `<a href="#" data-reedit="${id}">Re-edit</a>`,
        unsaved(i) && `<a href="#" data-download="${id}">Download</a>`,
      ].filter(Boolean);
      if (links.length) state += `<div class="links">${links.join('')}</div>`;
      return `<div class="thumb${cur && cur.id === i.id ? ' active' : ''}${i.sel ? ' sel' : ''}">
        <div class="pic" data-pick="${esc(i.id)}"><img src="${esc(i.src)}" alt="" loading="lazy">
          <label class="chk" title="Select"><input type="checkbox" data-sel="${esc(i.id)}"${i.sel ? ' checked' : ''}></label>
          ${busy ? '' : `<button class="x" data-remove="${esc(i.id)}" title="Remove">×</button>`}</div>
        <div class="meta"><div class="wd-ellipsis" title="${esc(i.name)}">${esc(i.name)}</div>
        <div class="wd-muted">${i.w ? `${i.w}×${i.h}` : '…'}${i.size ? ' · ' + fmt(i.size) : ''}${i.meta?.gps ? ' · <span title="Contains a GPS location">📍</span>' : ''}</div>
        <div class="state">${state}</div></div></div>`;
    }).join('');
    schedulePreview();
  }

  $('thumbs').addEventListener('change', (e) => {
    const id = e.target.dataset.sel;
    if (id) { const i = byId(id); if (i) i.sel = e.target.checked; render(); }
  });

  $('thumbs').addEventListener('click', (e) => {
    const t = e.target;
    if (t.closest('.chk')) return;
    const d = t.dataset;
    if (d.remove) { const i = byId(d.remove); if (i) removeItems([i]); return; }
    const id = d.download || d.open || d.reedit || d.view;
    if (id) {
      e.preventDefault();
      const i = byId(id);
      if (!i) return;
      if (d.download) download([i]);
      if (d.open) preview(i);
      if (d.view) openFile(i, 0, true);
      if (d.reedit) { reEdit([i], true); preview(i); }
      return;
    }
    // Tapping the picture is the same as Open.
    const pick = t.closest('[data-pick]');
    const i = pick && byId(pick.dataset.pick);
    if (i?.img) preview(i);
  });

  // Size presets fill width × height and switch to "crop to fill".
  $('preset').innerHTML += PRESETS.map(([n, w, h], i) => `<option value="${i}">${esc(n)} · ${w}×${h}</option>`).join('');
  $('preset').onchange = () => {
    const p = PRESETS[+$('preset').value];
    $('preset').value = '';
    if (!p) return;
    $('exactW').value = p[1]; $('exactH').value = p[2];
    FITS.forEach((id) => { $(id).value = 'crop'; });
    syncOptions();
  };
  for (const opt of $('format').options) if (supports[opt.value] === false) opt.textContent += ' (not supported here)';

  // Single image / Multiple images
  function setMode(mode) {
    document.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === mode)));
    $('singleView').hidden = mode !== 'single';
    $('batchView').hidden = mode !== 'batch';
    try { localStorage.setItem('ic-mode', mode); } catch (_) {}
    if (mode === 'single') window.ICSingle?.redraw();
  }
  document.querySelectorAll('[data-mode]').forEach((b) => { b.onclick = () => setMode(b.dataset.mode); });
  window.IC = { encode, encodeToTarget, supports, EXT };
  setTimeout(() => setMode(localStorage.getItem('ic-mode') === 'batch' ? 'batch' : 'single'));

  FIELDS.forEach((id) => { $(id).addEventListener('input', syncOptions); $(id).addEventListener('change', syncOptions); });
  restoreOptions();
  syncOptions();
  render();
})();
