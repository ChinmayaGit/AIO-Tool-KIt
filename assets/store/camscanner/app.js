// Document Scanner. The flow follows LibreScan (MIT, github.com/shubhambansal500/librescan):
// capture → adjust corners → flatten → filter → multi-page document → OCR → PDF / text,
// with a local library of saved scans. Pages and text never leave the device.
(() => {
  'use strict';
  const wd = window.webdeck;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
  const SRC_MAX = 2600; // longest side kept for each original photo
  const PAGE_BREAK = '\n\n\f\n\n'; // LibreScan's separator between pages' text

  const db = {
    docs: wd.db.collection('docs'),
    pages: (docId) => wd.db.collection('p-' + docId),
  };

  const S = {
    docs: [], doc: null, pages: [], cur: -1, query: '',
    defaultFilter: 'original',
    imgs: new Map(), // page id → decoded HTMLImageElement of the original
    out: new Map(), // page id → {key, canvas}
    crop: null, cam: null, busy: false,
  };

  // ------------------------------------------------------------------ helpers
  const fmtDate = (t) => new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const safeName = (s) => (String(s || 'Scan').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').trim() || 'Scan').slice(0, 80);
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  function show(view) {
    for (const v of ['vLibrary', 'vDoc', 'vCamera', 'vCrop', 'vPage']) $(v).hidden = v !== view;
    window.scrollTo(0, 0);
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('This image could not be opened.'));
      img.src = src;
    });
  }

  const toJpeg = (c, q = 0.9) => c.toDataURL('image/jpeg', q);
  const toBlob = (c, q) => new Promise((r) => c.toBlob(r, 'image/jpeg', q));
  async function jpegBytes(c, q) { return new Uint8Array(await (await toBlob(c, q)).arrayBuffer()); }

  function thumbOf(c) {
    const k = Math.min(1, 320 / Math.max(c.width, c.height));
    const t = document.createElement('canvas');
    t.width = Math.round(c.width * k); t.height = Math.round(c.height * k);
    t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
    return toJpeg(t, 0.72);
  }

  /** Small modal. Resolves true for the primary button. */
  function ask(title, body, ok = 'OK', danger = false) {
    return new Promise((resolve) => {
      const d = document.createElement('div');
      d.className = 'dlg';
      d.innerHTML = `<div class="wd-card" role="dialog" aria-modal="true"><h3 style="margin:0 0 8px">${esc(title)}</h3><div class="wd-small wd-muted">${esc(body)}</div>
        <div class="row-end"><button class="wd-btn wd-btn-ghost" data-r="0">Cancel</button><button class="wd-btn ${danger ? 'wd-btn-danger' : 'wd-btn-primary'}" data-r="1">${esc(ok)}</button></div></div>`;
      d.onclick = (e) => {
        const r = e.target.closest('[data-r]')?.dataset.r ?? (e.target === d ? '0' : null);
        if (r == null) return;
        d.remove(); resolve(r === '1');
      };
      document.body.appendChild(d);
      d.querySelector('[data-r="1"]').focus();
    });
  }

  function busy(stageId, label, progress) {
    const st = $(stageId);
    let b = st.querySelector('.busy');
    if (label == null) { b?.remove(); return; }
    if (!b) { b = document.createElement('div'); b.className = 'busy'; b.innerHTML = '<div class="lbl-b"></div><div class="wd-progress"><div></div></div>'; st.appendChild(b); }
    b.querySelector('.lbl-b').textContent = label;
    const bar = b.querySelector('.wd-progress');
    bar.classList.toggle('wd-indeterminate', progress == null);
    bar.firstChild.style.width = progress == null ? '' : Math.round(progress * 100) + '%';
  }

  async function saveFile(name, blob) {
    const r = await wd.files.save({ name, blob, subdir: 'Scans' });
    wd.ui.toast(`Saved ${r?.name || name}`, 'ok');
    return r;
  }

  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); }
    catch (_) {
      const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select();
      document.execCommand('copy'); ta.remove();
    }
    wd.ui.toast('Copied', 'ok');
  }

  // ------------------------------------------------------------- page render
  const pageKey = (p) => `${p.src.length}|${JSON.stringify(p.corners)}|${p.rot}|${p.filter}`;

  async function original(p) {
    if (!S.imgs.has(p._id)) S.imgs.set(p._id, await loadImage(p.src));
    return S.imgs.get(p._id);
  }

  /** Original → flatten (corners) → rotate → filter. Cached per page. */
  async function render(p) {
    const key = pageKey(p);
    const hit = S.out.get(p._id);
    if (hit && hit.key === key) return hit.canvas;
    const src = window.Scan.toCanvas(await original(p));
    let c = window.Scan.isFullFrame(p.corners, src.width, src.height) ? src : window.Scan.warp(src, p.corners);
    c = window.Scan.rotate(c, p.rot || 0);
    c = window.Scan.filter(c, p.filter);
    S.out.set(p._id, { key, canvas: c });
    return c;
  }

  // ----------------------------------------------------------------- storage
  async function loadDocs() {
    S.docs = await db.docs.find(null, { sort: '-updated' });
  }

  async function createDoc() {
    const now = Date.now();
    const d = await db.docs.insert({ _id: newId(), title: 'Scan ' + fmtDate(now), order: [], count: 0, thumb: '', text: '', created: now, updated: now });
    S.doc = d; S.pages = []; S.out.clear(); S.imgs.clear();
    return d;
  }

  async function openDoc(id) {
    const d = await db.docs.get(id);
    if (!d) { wd.ui.toast('This scan no longer exists.', 'error'); return renderLibrary(); }
    const pages = await db.pages(id).find();
    const pos = new Map(d.order.map((pid, i) => [pid, i]));
    pages.sort((a, b) => (pos.get(a._id) ?? 1e9) - (pos.get(b._id) ?? 1e9));
    S.doc = d; S.pages = pages; S.out.clear(); S.imgs.clear();
    renderDoc();
  }

  /** Writes the document's summary (order, cover, searchable text). */
  async function saveDoc() {
    const d = S.doc;
    const first = S.pages[0];
    const patch = {
      title: d.title,
      order: S.pages.map((p) => p._id),
      count: S.pages.length,
      thumb: first?.thumb || '',
      text: S.pages.map((p) => p.text || '').join('\n').slice(0, 20000),
      updated: Date.now(),
    };
    Object.assign(d, patch);
    await db.docs.update(d._id, patch);
  }

  async function savePage(p, isNew) {
    const c = await render(p);
    p.thumb = thumbOf(c);
    const { _id, _createdAt, _updatedAt, ...rest } = p;
    if (isNew) await db.pages(S.doc._id).insert({ _id, ...rest });
    else await db.pages(S.doc._id).update(_id, rest);
  }

  // ----------------------------------------------------------------- library
  function renderLibrary() {
    show('vLibrary');
    const q = S.query.trim().toLowerCase();
    const list = S.docs.filter((d) => !q || d.title.toLowerCase().includes(q) || (d.text || '').toLowerCase().includes(q));
    if (!S.docs.length) {
      $('docs').innerHTML = `<div class="wd-empty"><div class="wd-empty-icon">📄</div>No scans yet. Tap <b>New scan</b> to photograph a page, or <b>Import images</b> to use photos you already have.<br><span class="wd-small">Scans are kept only on this device.</span></div>`;
      return;
    }
    if (!list.length) { $('docs').innerHTML = `<div class="wd-empty">Nothing matches “${esc(S.query)}”.</div>`; return; }
    const snippet = (d) => {
      if (!q) return '';
      const t = d.text || '', i = t.toLowerCase().indexOf(q);
      if (i < 0) return '';
      const a = Math.max(0, i - 30);
      return `<small>${a ? '…' : ''}${esc(t.slice(a, i))}<mark>${esc(t.slice(i, i + q.length))}</mark>${esc(t.slice(i + q.length, i + q.length + 40))}…</small>`;
    };
    $('docs').innerHTML = `<div class="docs">${list.map((d) => `
      <button class="doc" data-doc="${esc(d._id)}">
        <div class="thumb" style="${d.thumb ? `background-image:url('${d.thumb}')` : ''}"></div>
        <b title="${esc(d.title)}">${esc(d.title)}</b>
        <small>${d.count} page${d.count === 1 ? '' : 's'} · ${esc(fmtDate(d.updated))}</small>
        ${snippet(d)}
      </button>`).join('')}</div>`;
  }

  // ---------------------------------------------------------------- document
  function filterChips(active, attr) {
    return window.Scan.FILTERS.map((f) => `<button class="wd-chip${f.id === active ? ' active' : ''}" ${attr}="${f.id}" aria-pressed="${f.id === active}">${esc(f.label)}</button>`).join('');
  }

  async function renderDoc() {
    show('vDoc');
    $('docTitle').value = S.doc.title;
    const same = S.pages.length && S.pages.every((p) => p.filter === S.pages[0].filter) ? S.pages[0].filter : '';
    $('allFilters').innerHTML = filterChips(same, 'data-allf');
    const done = S.pages.filter((p) => p.ocr).length;
    $('ocrSummary').textContent = S.pages.length ? `${done} of ${S.pages.length} page${S.pages.length === 1 ? '' : 's'} read` : '';
    $('pages').innerHTML = S.pages.map((p, i) => `
      <div class="page" draggable="true" data-pid="${esc(p._id)}">
        <button class="pthumb" data-open="${i}" aria-label="Open page ${i + 1}"><img src="${p.thumb}" alt=""></button>
        <span class="num">${i + 1}</span>${p.ocr ? '<span class="ocrdot" title="Text read">Aa</span>' : ''}
        <span class="flabel">${esc(window.Scan.FILTERS.find((f) => f.id === p.filter)?.label || '')}</span>
        <div class="pfoot">
          <button class="wd-btn wd-btn-ghost" data-move="${i}:-1" title="Move earlier" ${i ? '' : 'disabled'}>◀</button>
          <button class="wd-btn wd-btn-ghost" data-move="${i}:1" title="Move later" ${i < S.pages.length - 1 ? '' : 'disabled'}>▶</button>
          <button class="wd-btn wd-btn-ghost" data-rot="${i}" title="Rotate">⟳</button>
          <button class="wd-btn wd-btn-ghost" data-del="${i}" title="Delete" style="color:#f87171">🗑</button>
        </div>
      </div>`).join('') + `
      <div class="addpage"><div style="font-size:28px">＋</div>
        <button class="wd-btn wd-btn-primary wd-btn-sm" data-act="camera">📷 Scan</button>
        <button class="wd-btn wd-btn-sm" data-act="import">🖼 Import</button></div>`;
    for (const b of document.querySelectorAll('[data-act="pdf"],[data-act="txt"],[data-act="zip"],[data-act="copytext"],[data-act="ocrall"]')) b.disabled = !S.pages.length;
  }

  async function movePage(from, to) {
    if (to < 0 || to >= S.pages.length || from === to) return;
    const [p] = S.pages.splice(from, 1);
    S.pages.splice(to, 0, p);
    await saveDoc();
    renderDoc();
  }

  async function deletePage(i) {
    if (!(await ask('Delete this page?', `Page ${i + 1} is removed from this scan.`, 'Delete', true))) return false;
    const [p] = S.pages.splice(i, 1);
    await db.pages(S.doc._id).remove(p._id);
    S.out.delete(p._id); S.imgs.delete(p._id);
    await saveDoc();
    return true;
  }

  // ------------------------------------------------------------ adding pages
  /** Turns a picked/dropped/captured image into a stored-size JPEG data URL. */
  async function prepareSource(img) {
    const c = window.Scan.toCanvas(img, SRC_MAX);
    return { src: toJpeg(c, 0.9), w: c.width, h: c.height, canvas: c };
  }

  async function addPage(src, corners) {
    const p = { _id: newId(), src: src.src, sw: src.w, sh: src.h, corners, rot: 0, filter: S.defaultFilter, ocr: null, text: '' };
    S.pages.push(p);
    await savePage(p, true);
    await saveDoc();
    return p;
  }

  async function importImages(fromLibrary) {
    let files;
    try { files = await wd.files.pick({ type: 'image', multiple: true }); } catch (e) { return wd.ui.toast(e.message, 'error'); }
    if (!files?.length) return;
    await addImages(files.map((f) => f.url), fromLibrary);
  }

  /** One image goes to the corner screen; several are flattened automatically. */
  async function addImages(urls, fromLibrary) {
    if (fromLibrary || !S.doc) await createDoc();
    if (urls.length === 1) {
      try { return startCrop(await prepareSource(await loadImage(urls[0])), null, 'doc'); }
      catch (e) { return wd.ui.toast(e.message, 'error'); }
    }
    renderDoc();
    let n = 0;
    for (const u of urls) {
      busy('pages', null);
      wd.ui.toast(`Adding page ${++n} of ${urls.length}…`);
      try {
        const s = await prepareSource(await loadImage(u));
        await addPage(s, window.Scan.suggestCorners(s.canvas));
      } catch (e) { wd.ui.toast(e.message, 'error'); }
      renderDoc();
    }
    wd.ui.toast(`Added ${n} page${n === 1 ? '' : 's'}. Tap one to fine-tune its corners.`, 'ok');
  }

  // ------------------------------------------------------------------ camera
  async function startCamera(fromLibrary) {
    if (fromLibrary || !S.doc) await createDoc();
    show('vCamera');
    S.cam = S.cam || { facing: 'environment', torch: false };
    $('camCount').textContent = `${S.pages.length} page${S.pages.length === 1 ? '' : 's'} in this scan`;
    await openStream();
  }

  async function openStream() {
    stopStream(true);
    const stage = $('camStage');
    stage.querySelector('.wd-empty')?.remove();
    $('video').hidden = false;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('This device does not give apps access to a camera.');
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: S.cam.facing }, width: { ideal: 3840 }, height: { ideal: 2160 } },
      });
      S.cam.stream = stream;
      $('video').srcObject = stream;
      await $('video').play().catch(() => {});
      const track = stream.getVideoTracks()[0];
      const caps = track.getCapabilities?.() || {};
      $('torchBtn').hidden = !caps.torch;
      $('torchBtn').textContent = S.cam.torch ? '🔦 Flash on' : '🔦 Flash off';
      const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
      $('flipBtn').hidden = cams.length < 2;
    } catch (e) {
      $('video').hidden = true;
      const msg = e.name === 'NotAllowedError' ? 'Camera access was blocked. Allow it in the system settings, or import photos instead.' : e.message || 'The camera could not be started.';
      stage.insertAdjacentHTML('beforeend', `<div class="wd-empty"><div class="wd-empty-icon">📷</div>${esc(msg)}<br><br><button class="wd-btn wd-btn-primary" data-act="import">Import photos instead</button></div>`);
    }
  }

  function stopStream(keepState) {
    S.cam?.stream?.getTracks().forEach((t) => t.stop());
    if (S.cam) S.cam.stream = null;
    if (!keepState) S.cam = null;
  }

  async function shoot() {
    const v = $('video');
    if (!S.cam?.stream || !v.videoWidth) return;
    const c = document.createElement('canvas');
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0);
    const s = await prepareSource(c);
    startCrop(s, null, 'camera');
  }

  // -------------------------------------------------------------------- crop
  /** src: {src, w, h, canvas?}; page: existing page for "Redo crop"; back: where to return. */
  async function startCrop(src, page, back) {
    if (back === 'camera') $('video').pause();
    const img = await loadImage(src.src);
    const corners = page?.corners?.map((c) => ({ ...c })) || window.Scan.suggestCorners(src.canvas || window.Scan.toCanvas(img));
    S.crop = { src, page, back, img, corners, w: img.naturalWidth, h: img.naturalHeight };
    show('vCrop');
    const stage = $('cropStage');
    stage.innerHTML = `<div class="cropwrap"><img alt="Photo"><svg><path class="shade" fill="rgba(0,0,0,.5)" fill-rule="evenodd"/><polygon fill="rgba(255,107,44,.12)" stroke="var(--wd-accent)" stroke-width="2"/></svg>
      ${[0, 1, 2, 3].map((i) => `<div class="corner" data-corner="${i}" role="slider" aria-label="Corner ${i + 1}" tabindex="0"></div>`).join('')}</div>
      <canvas class="loupe" width="120" height="120" hidden></canvas>`;
    const el = stage.querySelector('img');
    el.src = src.src;
    // Fit the photo into the stage while keeping its aspect ratio.
    const fit = () => {
      const r = stage.getBoundingClientRect();
      const k = Math.min((r.width - 24) / S.crop.w, (r.height - 24) / S.crop.h);
      el.style.width = Math.max(50, S.crop.w * k) + 'px';
      drawQuad();
    };
    S.crop.fit = fit;
    requestAnimationFrame(fit);
  }

  function drawQuad() {
    const C = S.crop; if (!C) return;
    const wrap = $('cropStage').querySelector('.cropwrap');
    const img = wrap.querySelector('img');
    const W = img.clientWidth, H = img.clientHeight;
    const k = W / C.w;
    const pts = C.corners.map((p) => [p.x * k, p.y * k]);
    wrap.querySelector('polygon').setAttribute('points', pts.map((p) => p.join(',')).join(' '));
    wrap.querySelector('.shade').setAttribute('d', `M0 0H${W}V${H}H0Z M${pts.map((p) => p.join(' ')).join(' L')}Z`);
    wrap.querySelectorAll('.corner').forEach((h, i) => { h.style.left = pts[i][0] + 'px'; h.style.top = pts[i][1] + 'px'; });
  }

  function drawLoupe(i) {
    const C = S.crop;
    const lp = $('cropStage').querySelector('.loupe');
    if (i == null) { lp.hidden = true; return; }
    lp.hidden = false;
    const img = $('cropStage').querySelector('.cropwrap img');
    const p = C.corners[i];
    // Loupe sits on the side away from the finger.
    lp.classList.toggle('right', p.x < C.w / 2);
    const span = (120 / (img.clientWidth / C.w)) / 3; // 3× the on-screen size
    const x = lp.getContext('2d');
    x.fillStyle = '#000'; x.fillRect(0, 0, 120, 120);
    x.drawImage(C.img, p.x - span / 2, p.y - span / 2, span, span, 0, 0, 120, 120);
    x.strokeStyle = '#ff6b2c'; x.lineWidth = 1.5;
    x.beginPath(); x.moveTo(60, 40); x.lineTo(60, 80); x.moveTo(40, 60); x.lineTo(80, 60); x.stroke();
  }

  function bindCropDrag() {
    const stage = $('cropStage');
    let drag = null;
    stage.addEventListener('pointerdown', (e) => {
      const h = e.target.closest('.corner');
      if (!h || !S.crop) return;
      e.preventDefault();
      h.setPointerCapture(e.pointerId);
      drag = { i: +h.dataset.corner, h };
      drawLoupe(drag.i);
    });
    stage.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const C = S.crop;
      const r = stage.querySelector('.cropwrap img').getBoundingClientRect();
      const x = ((e.clientX - r.left) / r.width) * C.w;
      const y = ((e.clientY - r.top) / r.height) * C.h;
      C.corners[drag.i] = { x: Math.max(0, Math.min(C.w, x)), y: Math.max(0, Math.min(C.h, y)) };
      drawQuad(); drawLoupe(drag.i);
    });
    const end = () => { if (drag) { drag = null; drawLoupe(null); } };
    stage.addEventListener('pointerup', end);
    stage.addEventListener('pointercancel', end);
    // Arrow keys nudge a focused corner.
    stage.addEventListener('keydown', (e) => {
      const h = e.target.closest('.corner');
      const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!h || !d || !S.crop) return;
      e.preventDefault();
      const C = S.crop, i = +h.dataset.corner, step = (e.shiftKey ? 20 : 4) * (C.w / stage.querySelector('.cropwrap img').clientWidth);
      C.corners[i] = { x: Math.max(0, Math.min(C.w, C.corners[i].x + d[0] * step)), y: Math.max(0, Math.min(C.h, C.corners[i].y + d[1] * step)) };
      drawQuad();
    });
  }

  /** Corners must form a convex quad in TL, TR, BR, BL order. */
  function validQuad(q) {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
      const z = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      if (Math.abs(z) < 1e-6) return false;
      if (sign && Math.sign(z) !== sign) return false;
      sign = Math.sign(z);
    }
    return sign > 0;
  }

  async function finishCrop() {
    const C = S.crop;
    if (!validQuad(C.corners)) return wd.ui.toast('The corners cross over. Put them on the page’s four corners, top-left first.', 'error');
    busy('cropStage', 'Straightening the page…');
    await new Promise((r) => setTimeout(r, 30));
    try {
      if (C.page) {
        C.page.corners = C.corners;
        C.page.ocr = null; // word positions no longer match
        await savePage(C.page);
        await saveDoc();
        S.crop = null;
        openPage(S.pages.indexOf(C.page));
      } else {
        await addPage(C.src, C.corners);
        S.crop = null;
        if (C.back === 'camera') { show('vCamera'); $('camCount').textContent = `${S.pages.length} page${S.pages.length === 1 ? '' : 's'} in this scan · take the next one or tap Done`; $('video').play().catch(() => {}); }
        else renderDoc();
      }
    } catch (e) {
      wd.ui.toast(e.message, 'error');
    } finally {
      busy('cropStage', null);
    }
  }

  function cancelCrop() {
    const C = S.crop; S.crop = null;
    if (C?.page) return openPage(S.pages.indexOf(C.page));
    if (C?.back === 'camera') { show('vCamera'); $('video').play().catch(() => {}); return; }
    if (S.doc && !S.pages.length) return discardEmptyDoc();
    renderDoc();
  }

  async function discardEmptyDoc() {
    if (S.doc && !S.pages.length) { await db.docs.remove(S.doc._id); S.doc = null; }
    await loadDocs();
    renderLibrary();
  }

  // -------------------------------------------------------------------- page
  async function openPage(i) {
    if (i < 0 || i >= S.pages.length) return;
    S.cur = i;
    const p = S.pages[i];
    show('vPage');
    $('pageTitle').textContent = `Page ${i + 1} of ${S.pages.length}`;
    $('pageFilters').innerHTML = filterChips(p.filter, 'data-pf');
    document.querySelector('[data-act="prev"]').disabled = i === 0;
    document.querySelector('[data-act="next"]').disabled = i === S.pages.length - 1;
    renderOcrBox(p);
    await drawPage();
  }

  async function drawPage() {
    const p = S.pages[S.cur];
    const stage = $('pageStage');
    busy('pageStage', 'Preparing…');
    const c = await render(p);
    stage.querySelectorAll('canvas:not(.loupe)').forEach((x) => x.remove());
    const view = document.createElement('canvas');
    view.width = c.width; view.height = c.height;
    view.getContext('2d').drawImage(c, 0, 0);
    view.style.background = '#fff';
    stage.prepend(view);
    busy('pageStage', null);
  }

  function renderOcrBox(p) {
    const has = !!p.ocr || !!p.text;
    $('ocrBtn').textContent = p.ocr ? '🔎 Read text again' : '🔎 Read text';
    $('ocrText').hidden = !has;
    $('ocrTools').hidden = !has;
    $('ocrText').value = p.text || '';
    $('ocrConf').textContent = p.ocr ? `${p.ocr.words.length} words · ${p.ocr.conf}% confidence` : '';
  }

  async function updatePage(p, patch) {
    Object.assign(p, patch);
    await savePage(p);
    await saveDoc();
  }

  /** Reads the text of one page; returns false if it failed. */
  async function ocrPage(p, onProgress) {
    const c = await render(p);
    const r = await window.ScanOCR.recognize(c, onProgress);
    p.ocr = r; p.text = r.text;
    await savePage(p);
    return r;
  }

  async function ocrAll(only) {
    const todo = S.pages.filter((p) => !only || !p.ocr);
    if (!todo.length) return true;
    S.busy = true;
    const sum = $('ocrSummary');
    try {
      for (let i = 0; i < todo.length; i++) {
        await ocrPage(todo[i], (label, prog) => { sum.textContent = `${label} · page ${S.pages.indexOf(todo[i]) + 1} (${i + 1} of ${todo.length}) · ${Math.round(prog * 100)}%`; });
      }
      await saveDoc();
      return true;
    } catch (e) {
      wd.ui.toast('Text recognition failed: ' + e.message, 'error');
      return false;
    } finally {
      S.busy = false;
    }
  }

  // ------------------------------------------------------------------ export
  async function exportPdf() {
    if (S.busy) return;
    const searchable = $('pdfText').checked;
    const btn = document.querySelector('[data-act="pdf"]');
    btn.disabled = true;
    try {
      if (searchable && S.pages.some((p) => !p.ocr)) {
        wd.ui.toast('Reading the text first so the PDF can be searched…');
        if (!(await ocrAll(true))) return;
        renderDoc();
      }
      S.busy = true;
      $('ocrSummary').textContent = 'Building the PDF…';
      const q = +$('pdfQuality').value;
      const pages = [];
      for (const p of S.pages) {
        const c = await render(p);
        pages.push({ jpeg: await jpegBytes(c, q), w: c.width, h: c.height, ocr: p.ocr });
      }
      const bytes = await window.ScanOCR.buildPdf(pages, {
        size: $('pdfSize').value, margin: $('pdfMargin').checked ? 28 : 0, textLayer: searchable, title: S.doc.title,
      });
      await saveFile(safeName(S.doc.title) + '.pdf', new Blob([bytes], { type: 'application/pdf' }));
    } catch (e) {
      wd.ui.toast('Could not make the PDF: ' + e.message, 'error');
    } finally {
      S.busy = false;
      btn.disabled = false;
      renderDoc();
    }
  }

  function allText() {
    return S.pages.map((p) => p.text || '').filter((t) => t.trim()).join(PAGE_BREAK);
  }

  async function needText() {
    if (S.pages.some((p) => p.text?.trim())) return true;
    if (!(await ask('Read the text first?', 'No page has been read yet. Read the text on every page now?', 'Read text'))) return false;
    const ok = await ocrAll(true);
    renderDoc();
    return ok && S.pages.some((p) => p.text?.trim());
  }

  async function exportZip() {
    const zip = new window.JSZip();
    const name = safeName(S.doc.title);
    for (let i = 0; i < S.pages.length; i++) {
      const c = await render(S.pages[i]);
      zip.file(`${name}-${String(i + 1).padStart(2, '0')}.jpg`, await toBlob(c, 0.92));
    }
    await saveFile(name + '.zip', await zip.generateAsync({ type: 'blob' }));
  }

  // ------------------------------------------------------------------ events
  const actions = {
    newscan: () => startCamera(true),
    newimport: () => importImages(true),
    camera: () => startCamera(false),
    import: () => { if ($('vCamera').hidden === false) stopStream(); return importImages(false); },
    library: async () => { await loadDocs(); renderLibrary(); },
    camdone: () => { stopStream(); if (!S.pages.length) return discardEmptyDoc(); renderDoc(); },
    shoot,
    torch: async () => {
      const track = S.cam?.stream?.getVideoTracks()[0];
      if (!track) return;
      S.cam.torch = !S.cam.torch;
      try { await track.applyConstraints({ advanced: [{ torch: S.cam.torch }] }); } catch (_) { S.cam.torch = false; }
      $('torchBtn').textContent = S.cam.torch ? '🔦 Flash on' : '🔦 Flash off';
    },
    flip: () => { S.cam.facing = S.cam.facing === 'environment' ? 'user' : 'environment'; return openStream(); },
    detect: () => { const C = S.crop; C.corners = window.Scan.suggestCorners(window.Scan.toCanvas(C.img)); drawQuad(); },
    fullimg: () => { const C = S.crop; C.corners = [{ x: 0, y: 0 }, { x: C.w, y: 0 }, { x: C.w, y: C.h }, { x: 0, y: C.h }]; drawQuad(); },
    cropok: finishCrop,
    cropcancel: cancelCrop,
    backdoc: renderDoc,
    prev: () => openPage(S.cur - 1),
    next: () => openPage(S.cur + 1),
    rotl: async () => { const p = S.pages[S.cur]; await updatePage(p, { rot: ((p.rot || 0) + 270) % 360, ocr: null }); renderOcrBox(p); drawPage(); },
    rotr: async () => { const p = S.pages[S.cur]; await updatePage(p, { rot: ((p.rot || 0) + 90) % 360, ocr: null }); renderOcrBox(p); drawPage(); },
    recrop: async () => { const p = S.pages[S.cur]; startCrop({ src: p.src, w: p.sw, h: p.sh }, p, 'page'); },
    savepage: async () => { const c = await render(S.pages[S.cur]); await saveFile(`${safeName(S.doc.title)}-${S.cur + 1}.jpg`, await toBlob(c, 0.92)); },
    delpage: async () => { if (await deletePage(S.cur)) { if (S.pages.length) openPage(Math.min(S.cur, S.pages.length - 1)); else renderDoc(); } },
    ocrpage: async () => {
      if (S.busy) return;
      S.busy = true;
      const p = S.pages[S.cur];
      try {
        const r = await ocrPage(p, (label, prog) => busy('pageStage', label + '…', prog));
        await saveDoc();
        renderOcrBox(p);
        if (!r.text) wd.ui.toast('No text was found on this page.', 'error');
      } catch (e) { wd.ui.toast('Text recognition failed: ' + e.message, 'error'); }
      finally { S.busy = false; busy('pageStage', null); }
    },
    copypage: () => copyText($('ocrText').value),
    ocrall: async () => { if (S.busy) return; const again = S.pages.every((p) => p.ocr); await ocrAll(!again); renderDoc(); },
    pdf: exportPdf,
    txt: async () => { if (await needText()) await saveFile(safeName(S.doc.title) + '.txt', new Blob([allText()], { type: 'text/plain' })); },
    copytext: async () => { if (await needText()) await copyText(allText()); },
    zip: () => exportZip().catch((e) => wd.ui.toast(e.message, 'error')),
    openfolder: () => wd.files.openFolder().catch((e) => wd.ui.toast(e.message, 'error')),
    deldoc: async () => {
      if (!(await ask(`Delete “${S.doc.title}”?`, 'This removes the scan and its pages from this device. This cannot be undone.', 'Delete', true))) return;
      await db.pages(S.doc._id).clear();
      await db.docs.remove(S.doc._id);
      S.doc = null; S.pages = [];
      await loadDocs(); renderLibrary();
    },
  };

  function bind() {
    document.addEventListener('click', async (e) => {
      const t = e.target.closest('button, [data-doc]');
      if (!t || t.disabled) return;
      try {
        if (t.dataset.act) return await actions[t.dataset.act]?.();
        if (t.dataset.doc) return await openDoc(t.dataset.doc);
        if (t.dataset.open) return await openPage(+t.dataset.open);
        if (t.dataset.move) { const [i, d] = t.dataset.move.split(':').map(Number); return await movePage(i, i + d); }
        if (t.dataset.rot) { const p = S.pages[+t.dataset.rot]; await updatePage(p, { rot: ((p.rot || 0) + 90) % 360, ocr: null }); return renderDoc(); }
        if (t.dataset.del) { if (await deletePage(+t.dataset.del)) renderDoc(); return; }
        if (t.dataset.allf) {
          S.defaultFilter = t.dataset.allf;
          wd.kv.set('defaultFilter', S.defaultFilter).catch(() => {});
          for (const p of S.pages) { p.filter = t.dataset.allf; await savePage(p); }
          await saveDoc();
          return renderDoc();
        }
        if (t.dataset.pf) {
          const p = S.pages[S.cur];
          await updatePage(p, { filter: t.dataset.pf });
          $('pageFilters').innerHTML = filterChips(p.filter, 'data-pf');
          return drawPage();
        }
      } catch (err) {
        wd.ui.toast(err.message || String(err), 'error');
      }
    });

    $('search').addEventListener('input', (e) => { S.query = e.target.value; renderLibrary(); });
    $('docTitle').addEventListener('change', async (e) => {
      S.doc.title = e.target.value.trim() || S.doc.title;
      e.target.value = S.doc.title;
      await saveDoc();
    });
    let textTimer;
    $('ocrText').addEventListener('input', (e) => {
      const p = S.pages[S.cur];
      p.text = e.target.value;
      clearTimeout(textTimer);
      textTimer = setTimeout(async () => { await db.pages(S.doc._id).update(p._id, { text: p.text }); await saveDoc(); }, 600);
    });

    // Drag pages to reorder.
    let dragFrom = -1;
    $('pages').addEventListener('dragstart', (e) => {
      const el = e.target.closest('.page'); if (!el) return;
      dragFrom = S.pages.findIndex((p) => p._id === el.dataset.pid);
      el.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', el.dataset.pid);
    });
    $('pages').addEventListener('dragover', (e) => {
      if (dragFrom < 0) return;
      e.preventDefault();
      document.querySelectorAll('.drop-before').forEach((x) => x.classList.remove('drop-before'));
      e.target.closest('.page')?.classList.add('drop-before');
    });
    $('pages').addEventListener('drop', async (e) => {
      if (dragFrom < 0) return;
      e.preventDefault(); e.stopPropagation();
      const el = e.target.closest('.page');
      let to = el ? S.pages.findIndex((p) => p._id === el.dataset.pid) : S.pages.length - 1;
      if (to > dragFrom) to -= 1;
      const from = dragFrom; dragFrom = -1;
      await movePage(from, Math.max(0, to));
    });
    $('pages').addEventListener('dragend', () => { dragFrom = -1; document.querySelectorAll('.dragging,.drop-before').forEach((x) => x.classList.remove('dragging', 'drop-before')); });

    // Drop photos from the computer.
    window.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
    window.addEventListener('drop', async (e) => {
      const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
      if (!files.length) return;
      e.preventDefault();
      const inDoc = !$('vDoc').hidden || !$('vPage').hidden;
      await addImages(files.map((f) => URL.createObjectURL(f)), !inDoc);
    });

    bindCropDrag();
    window.addEventListener('resize', () => { if (S.crop && !$('vCrop').hidden) S.crop.fit(); });
  }

  async function init() {
    bind();
    S.defaultFilter = await wd.kv.get('defaultFilter', 'original').catch(() => 'original');
    try { await loadDocs(); } catch (e) { wd.ui.toast('Could not load your scans: ' + e.message, 'error'); }
    renderLibrary();
    window.__scanner = { S, actions, openDoc, addImages, finishCrop, render };
  }

  init();
})();
