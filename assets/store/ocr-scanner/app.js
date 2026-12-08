// Text Scanner — photos, scans and PDFs to editable text, offline.
// Feature set modelled on Text Fairy (Apache-2.0): crop and straighten, pick the page's
// languages and layout, cleaned-up picture for recognition, editable text per page,
// documents with a page list, merge, PDF-to-text, searchable or text-only PDF, read aloud.
(() => {
  const wd = window.webdeck;
  const esc = wd.ui.escape;
  const $ = (id) => document.getElementById(id);
  const toast = (m, k) => wd.ui.toast(m, k);
  const fail = (e) => toast(e.message || String(e), 'error');
  const O = window.TextOCR;
  const docsDb = wd.db.collection('docs');
  const pagesDb = (id) => wd.db.collection('p-' + id);
  if (window.pdfjsLib) pdfjsLib.GlobalWorkerOptions.workerSrc = '/__webdeck/vendor/pdf.worker.min.js';
  const IMG_MAX = 2400;
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  const fmtDate = (d) => new Date(d).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const BCP = { eng: 'en', deu: 'de', fra: 'fr', spa: 'es', ita: 'it', por: 'pt', nld: 'nl', swe: 'sv', dan: 'da', nor: 'nb', fin: 'fi', pol: 'pl', ces: 'cs', slk: 'sk', hun: 'hu', ron: 'ro', tur: 'tr', ell: 'el', rus: 'ru', ukr: 'uk', ara: 'ar', heb: 'he', fas: 'fa', hin: 'hi', ben: 'bn', tam: 'ta', tel: 'te', tha: 'th', vie: 'vi', ind: 'id', chi_sim: 'zh-CN', chi_tra: 'zh-TW', jpn: 'ja', kor: 'ko' };
  let prefs = { langs: ['eng'], layout: 'single', filter: 'clean' };

  // ======================================================================= documents list
  let docs = [], selecting = false, selected = new Set();
  let renderSeq = 0;
  async function renderDocs() {
    const seq = ++renderSeq;
    const found = await docsDb.find();
    if (seq !== renderSeq) return; // a newer redraw is on its way
    docs = found.sort((a, b) => (b.updated || '').localeCompare(a.updated || ''));
    const q = $('q').value.trim().toLowerCase();
    const list = docs.filter((d) => !q || `${d.title} ${d.text || ''}`.toLowerCase().includes(q));
    $('sub').textContent = docs.length ? `${docs.length} document${docs.length === 1 ? '' : 's'} · ${docs.reduce((s, d) => s + (d.order || []).length, 0)} pages` : 'Turn photos, scans and PDFs into text you can edit — offline';
    $('docs').classList.toggle('selecting', selecting);
    $('docs').innerHTML = list.map((d) => {
      const i = q && d.text ? d.text.toLowerCase().indexOf(q) : -1;
      const snip = i >= 0 ? `…${esc(d.text.slice(Math.max(0, i - 40), i))}<mark>${esc(d.text.slice(i, i + q.length))}</mark>${esc(d.text.slice(i + q.length, i + q.length + 60))}…` : esc((d.text || '').slice(0, 140));
      return `<div class="doc ${selected.has(d._id) ? 'sel' : ''}" data-d="${d._id}"><span class="ck"></span>${d.thumb ? `<div class="th" style="background-image:url('${d.thumb}')"></div>` : `<div class="th txt">${esc((d.text || '').slice(0, 400))}</div>`}
        <div class="m"><b>${esc(d.title)}</b><div class="wd-small wd-muted">${fmtDate(d.updated)} · ${(d.order || []).length} page${(d.order || []).length === 1 ? '' : 's'}${d.langs && d.langs.length ? ' · ' + esc(d.langs.map((l) => O.LANGS[l] || l).join(', ')) : ''}</div><div class="snip">${snip}</div></div></div>`;
    }).join('') || `<div class="wd-empty" style="grid-column:1/-1"><div class="wd-empty-icon">🔤</div>${docs.length ? 'No document contains that text.' : 'Take a photo of a page, pick images or a PDF. The text is recognised on this device and stays here.'}</div>`;
    $('selbar').hidden = !selecting;
    $('selN').textContent = `${selected.size} selected`;
  }
  $('q').oninput = debounce(renderDocs, 200);
  $('btnSelect').onclick = () => { selecting = !selecting; selected.clear(); renderDocs(); };
  $('docs').onclick = (e) => {
    const c = e.target.closest('[data-d]');
    if (!c) return;
    if (selecting) { selected.has(c.dataset.d) ? selected.delete(c.dataset.d) : selected.add(c.dataset.d); return renderDocs(); }
    openDoc(c.dataset.d);
  };
  $('selbar').onclick = async (e) => {
    const b = e.target.closest('[data-s]');
    if (!b) return;
    const ids = docs.filter((d) => selected.has(d._id)).map((d) => d._id);
    if (b.dataset.s === 'done') { selecting = false; selected.clear(); return renderDocs(); }
    if (!ids.length) return toast('Select documents first');
    if (b.dataset.s === 'delete') { if (!confirm(`Delete ${ids.length} document${ids.length === 1 ? '' : 's'}?`)) return; for (const id of ids) await deleteDoc(id); }
    if (b.dataset.s === 'merge') { if (ids.length < 2) return toast('Pick two or more documents to merge'); await merge(ids); }
    if (b.dataset.s === 'txt') { for (const id of ids) await exportDoc(id, 'txt'); }
    selecting = false; selected.clear();
    renderDocs();
  };
  async function deleteDoc(id) {
    await pagesDb(id).clear().catch(() => {});
    await docsDb.remove(id);
  }
  async function merge(ids) {
    // Oldest first, like reading order; everything lands in the first document.
    const list = ids.map((id) => docs.find((d) => d._id === id)).sort((a, b) => (a.created || '').localeCompare(b.created || ''));
    const target = list[0];
    const order = [...(target.order || [])];
    for (const d of list.slice(1)) {
      const pages = await pagesDb(d._id).find();
      for (const pid of d.order || []) {
        const p = pages.find((x) => x._id === pid);
        if (!p) continue;
        const { _id, _createdAt, _updatedAt, ...rest } = p;
        const n = await pagesDb(target._id).insert(rest);
        order.push(n._id);
      }
      await deleteDoc(d._id);
    }
    await docsDb.update(target._id, { order, langs: [...new Set(list.flatMap((d) => d.langs || []))] });
    await refreshDocText(target._id);
    toast(`Merged into “${target.title}”`, 'ok');
  }
  async function refreshDocText(id) {
    const d = await docsDb.get(id);
    const pages = await pagesDb(id).find();
    const ordered = (d.order || []).map((pid) => pages.find((p) => p._id === pid)).filter(Boolean);
    const first = ordered.find((p) => p.image);
    await docsDb.update(id, { text: ordered.map((p) => p.text || '').join('\n\n').slice(0, 30000), thumb: first ? await thumbOf(first.image) : '', updated: new Date().toISOString() });
  }
  const thumbOf = (src) => new Promise((res) => {
    const im = new Image();
    im.onload = () => { const c = document.createElement('canvas'); c.width = 240; c.height = Math.round((240 * im.height) / im.width); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); res(c.toDataURL('image/jpeg', 0.7)); };
    im.onerror = () => res('');
    im.src = src;
  });

  // ======================================================================= input: camera, images, PDF
  let pending = []; // canvases waiting to be cropped
  let target = null; // doc id to add pages to (null = new document)
  $('newImg').onclick = () => pickImages(null);
  $('newPdf').onclick = () => pickPdf(null);
  $('newCam').onclick = () => openCamera(null);
  async function pickImages(docId) {
    try {
      const files = await wd.files.pick({ type: 'image', multiple: true });
      if (!files || !files.length) return;
      const canvases = [];
      for (const f of files) canvases.push(await loadCanvas((await wd.files.url(f.path)).url));
      startCrop(canvases, docId);
    } catch (e) { fail(e); }
  }
  const loadCanvas = (url) => new Promise((res, rej) => { const im = new Image(); im.onload = () => res(window.Scan.toCanvas(im, IMG_MAX)); im.onerror = () => rej(new Error('Could not open that picture.')); im.src = url; });
  // camera
  let stream = null, shots = [];
  async function openCamera(docId) {
    target = docId;
    shots = [];
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('This device does not give apps access to a camera. Use Images instead.');
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } }, audio: false });
      $('camV').srcObject = stream;
      await $('camV').play();
      $('cam').hidden = false;
      $('camN').textContent = '';
      $('camDone').hidden = true;
    } catch (e) { fail(e.name === 'NotAllowedError' ? new Error('Camera access was refused.') : e); }
  }
  function closeCamera() { if (stream) stream.getTracks().forEach((t) => t.stop()); stream = null; $('cam').hidden = true; }
  $('camShot').onclick = () => {
    const v = $('camV');
    shots.push(window.Scan.toCanvas(v, IMG_MAX));
    $('camN').textContent = `${shots.length} page${shots.length === 1 ? '' : 's'}`;
    $('camDone').hidden = false;
  };
  $('camDone').onclick = () => { const s = shots; closeCamera(); startCrop(s, target); };
  $('camClose').onclick = () => { const s = shots; closeCamera(); if (s.length && confirm(`Use the ${s.length} photo${s.length === 1 ? '' : 's'} you took?`)) startCrop(s, target); };

  // ======================================================================= crop / straighten
  let cropSrc = null, corners = null, rot = 0, cropped = [], skipRest = false;
  function startCrop(canvases, docId) {
    if (!canvases.length) return;
    target = docId;
    pending = canvases.slice();
    cropped = [];
    skipRest = false;
    $('cropSkip').checked = false;
    $('cropSkip').parentElement.hidden = pending.length < 2;
    nextCrop();
  }
  function nextCrop() {
    if (!pending.length) { $('crop').hidden = true; return askOptions(); }
    cropSrc = pending.shift();
    rot = 0;
    if (skipRest) { cropped.push(cropSrc); return nextCrop(); }
    $('crop').hidden = false;
    $('cropTitle').textContent = `Adjust the page${cropped.length + pending.length ? ` (${cropped.length + 1} of ${cropped.length + pending.length + 1})` : ''}`;
    corners = window.Scan.suggestCorners(cropSrc);
    requestAnimationFrame(drawCrop);
  }
  function drawCrop() {
    const c = $('cropCanvas');
    c.width = cropSrc.width; c.height = cropSrc.height;
    c.getContext('2d').drawImage(cropSrc, 0, 0);
    const wrap = $('cropWrap');
    const fit = Math.min((wrap.clientWidth - 32) / cropSrc.width, (wrap.clientHeight - 32) / cropSrc.height, 1);
    c.style.width = `${Math.round(cropSrc.width * fit)}px`; c.style.height = `${Math.round(cropSrc.height * fit)}px`;
    wrap.querySelectorAll('.handle').forEach((h) => h.remove());
    const r = c.getBoundingClientRect(), wr = wrap.getBoundingClientRect();
    const k = r.width / cropSrc.width;
    const svg = $('cropSvg');
    svg.setAttribute('width', r.width); svg.setAttribute('height', r.height);
    svg.style.left = `${r.left - wr.left}px`; svg.style.top = `${r.top - wr.top}px`;
    const poly = () => (svg.innerHTML = `<polygon points="${corners.map((p) => `${p.x * k},${p.y * k}`).join(' ')}" fill="rgba(255,107,44,.15)" stroke="#ff6b2c" stroke-width="2"/>`);
    poly();
    corners.forEach((p, i) => {
      const h = document.createElement('div');
      h.className = 'handle';
      const place = () => { h.style.left = `${r.left - wr.left + p.x * k}px`; h.style.top = `${r.top - wr.top + p.y * k}px`; };
      place();
      h.onpointerdown = (e) => {
        h.setPointerCapture(e.pointerId);
        h.onpointermove = (ev) => { p.x = Math.max(0, Math.min(cropSrc.width, (ev.clientX - r.left) / k)); p.y = Math.max(0, Math.min(cropSrc.height, (ev.clientY - r.top) / k)); place(); poly(); };
        h.onpointerup = () => { h.onpointermove = null; };
      };
      wrap.appendChild(h);
    });
  }
  addEventListener('resize', () => { if (!$('crop').hidden) drawCrop(); });
  $('cropAuto').onclick = () => { corners = window.Scan.suggestCorners(cropSrc); drawCrop(); };
  $('cropFull').onclick = () => { const w = cropSrc.width, h = cropSrc.height; corners = [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }]; drawCrop(); };
  const rotate = (deg) => { cropSrc = window.Scan.rotate(cropSrc, deg); corners = window.Scan.suggestCorners(cropSrc); drawCrop(); };
  $('cropRotL').onclick = () => rotate(-90);
  $('cropRotR').onclick = () => rotate(90);
  $('cropCancel').onclick = () => { $('crop').hidden = true; pending = []; cropped = []; };
  $('cropNext').onclick = () => {
    const full = window.Scan.isFullFrame(corners, cropSrc.width, cropSrc.height);
    cropped.push(full ? cropSrc : window.Scan.warp(cropSrc, corners, IMG_MAX));
    skipRest = $('cropSkip').checked;
    nextCrop();
  };

  // ======================================================================= options → recognise
  let optResolve = null;
  async function optionsDialog({ showTarget, title }) {
    const inst = await O.installed();
    prefs.langs = prefs.langs.filter((l) => inst[l]);
    if (!prefs.langs.length) prefs.langs = ['eng'];
    const drawLangs = () => ($('optLangs').innerHTML = Object.keys(inst).map((l) => `<button class="chip ${prefs.langs.includes(l) ? 'on' : ''}" data-l="${l}">${esc(O.LANGS[l] || l)}</button>`).join(''));
    drawLangs();
    $('optLangs').onclick = (e) => { const b = e.target.closest('[data-l]'); if (!b) return; const l = b.dataset.l; prefs.langs = prefs.langs.includes(l) ? prefs.langs.filter((x) => x !== l) : [...prefs.langs, l]; if (!prefs.langs.length) prefs.langs = [l]; drawLangs(); };
    const drawLayout = () => ($('optLayout').innerHTML = Object.entries(O.LAYOUTS).map(([k, v]) => `<button class="chip ${prefs.layout === k ? 'on' : ''}" data-y="${k}">${esc(v.label)}</button>`).join(''));
    drawLayout();
    $('optLayout').onclick = (e) => { const b = e.target.closest('[data-y]'); if (b) { prefs.layout = b.dataset.y; drawLayout(); } };
    const FL = [['clean', 'Clean'], ['gray', 'Grayscale'], ['enhanced', 'Enhanced'], ['original', 'As is']];
    const drawFilter = () => ($('optFilter').innerHTML = FL.map(([k, l]) => `<button class="chip ${prefs.filter === k ? 'on' : ''}" data-f="${k}">${l}</button>`).join(''));
    drawFilter();
    $('optFilter').onclick = (e) => { const b = e.target.closest('[data-f]'); if (b) { prefs.filter = b.dataset.f; drawFilter(); } };
    $('optFilter').parentElement && ($('optFilter').previousElementSibling.hidden = $('optFilter').hidden = !!title);
    $('optTarget').hidden = $('optTargetL').hidden = !showTarget;
    if (showTarget) $('optTarget').innerHTML = `<option value="">A new document</option>${docs.map((d) => `<option value="${d._id}" ${d._id === target ? 'selected' : ''}>${esc(d.title)}</option>`).join('')}`;
    $('dlgOpts').querySelector('h2').textContent = title || 'Recognise text';
    $('dlgOpts').showModal();
    return new Promise((res) => (optResolve = res));
  }
  $('optCancel').onclick = () => { $('dlgOpts').close(); optResolve && optResolve(null); };
  $('optGo').onclick = () => { $('dlgOpts').close(); wd.kv.set('prefs', prefs); optResolve && optResolve({ ...prefs, target: $('optTarget').hidden ? target : $('optTarget').value || null }); };
  $('optMore').onclick = (e) => { e.preventDefault(); openLangs(); };
  async function askOptions() {
    const o = await optionsDialog({ showTarget: true });
    if (!o) { cropped = []; return; }
    const pages = cropped;
    cropped = [];
    await recognisePages(pages, o);
  }

  // ---- progress
  let cancelled = false;
  function progress(t, s, k) { $('prog').hidden = false; $('progT').textContent = t; $('progS').textContent = s || ''; $('progB').style.width = `${Math.round((k || 0) * 100)}%`; }
  const doneProgress = () => ($('prog').hidden = true);
  $('progCancel').onclick = () => { cancelled = true; $('progS').textContent = 'Stopping after this page…'; };

  async function ensureDoc(id, title, langs) {
    if (id) return id;
    const now = new Date().toISOString();
    const d = await docsDb.insert({ title: title || `Scan ${fmtDate(now)}`, order: [], langs, created: now, updated: now, text: '', thumb: '' });
    return d._id;
  }
  async function recognisePages(canvases, o) {
    cancelled = false;
    let docId = null;
    try {
      docId = await ensureDoc(o.target, null, o.langs);
      const d = await docsDb.get(docId);
      const order = [...(d.order || [])];
      for (let i = 0; i < canvases.length && !cancelled; i++) {
        const src = canvases[i];
        const shown = window.Scan.filter(src, o.filter === 'clean' ? 'gray' : o.filter);
        const forOcr = o.filter === 'clean' ? window.Scan.filter(src, 'clean') : shown;
        const res = await O.recognize(forOcr, o, (label, k) => progress(`Page ${i + 1} of ${canvases.length}`, label, (i + k) / canvases.length));
        const p = await pagesDb(docId).insert({ image: shown.toDataURL('image/jpeg', 0.85), w: shown.width, h: shown.height, ocr: { words: res.words, w: res.w, h: res.h, conf: res.conf }, text: res.text, conf: res.conf, rtl: res.rtl, langs: o.langs, layout: o.layout, source: 'scan' });
        order.push(p._id);
        await docsDb.update(docId, { order, langs: [...new Set([...(d.langs || []), ...o.langs])] });
      }
      await refreshDocText(docId);
    } catch (e) { fail(e); }
    doneProgress();
    renderDocs();
    if (docId) openDoc(docId);
  }

  // ---- PDF → text
  async function pickPdf(docId) {
    try {
      const [f] = await wd.files.pick({ extensions: ['pdf'] });
      if (!f) return;
      progress('Opening PDF', f.name, 0);
      const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await (await fetch((await wd.files.url(f.path)).url)).arrayBuffer()) }).promise;
      const texts = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        const tc = await (await pdf.getPage(i)).getTextContent();
        let s = '', lastY = null;
        for (const it of tc.items) { const y = it.transform[5]; if (lastY !== null && Math.abs(y - lastY) > 2) s += '\n'; else if (s && !s.endsWith(' ')) s += ' '; s += it.str; lastY = y; }
        texts.push(s.replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim());
      }
      doneProgress();
      const withText = texts.filter((t) => t.replace(/\s/g, '').length > 30).length;
      let mode = 'ocr';
      if (withText) {
        $('pdfInfo').textContent = `${withText} of ${pdf.numPages} page${pdf.numPages === 1 ? '' : 's'} already ${withText === 1 ? 'contains' : 'contain'} text. Use it directly, or read every page again with text recognition (for scanned PDFs with a poor text layer).`;
        $('dlgPdf').showModal();
        mode = await new Promise((res) => { $('pdfUse').onclick = () => res('text'); $('pdfOcr').onclick = () => res('ocr'); $('pdfCancel').onclick = () => res(null); });
        $('dlgPdf').close();
        if (!mode) return;
      }
      let o = null;
      if (mode === 'ocr' || withText < pdf.numPages) { target = docId; o = await optionsDialog({ showTarget: !docId, title: mode === 'text' ? 'Pages without text: recognise them' : 'Recognise text' }); if (!o) return; }
      cancelled = false;
      const id = await ensureDoc(o ? o.target : docId, f.name.replace(/\.pdf$/i, ''), o ? o.langs : []);
      const d = await docsDb.get(id);
      const order = [...(d.order || [])];
      for (let i = 1; i <= pdf.numPages && !cancelled; i++) {
        progress(`Page ${i} of ${pdf.numPages}`, mode === 'text' && texts[i - 1].replace(/\s/g, '').length > 30 ? 'Copying text' : 'Rendering', (i - 1) / pdf.numPages);
        const page = await pdf.getPage(i);
        const vp = page.getViewport({ scale: Math.min(3, IMG_MAX / page.getViewport({ scale: 1 }).width) });
        const c = document.createElement('canvas');
        c.width = vp.width; c.height = vp.height;
        const g = c.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
        await page.render({ canvasContext: g, viewport: vp }).promise;
        let rec;
        if (mode === 'text' && texts[i - 1].replace(/\s/g, '').length > 30) rec = { text: texts[i - 1], words: [], w: c.width, h: c.height, conf: 100, source: 'pdf-text' };
        else {
          const forOcr = o.filter === 'clean' ? window.Scan.filter(c, 'clean') : window.Scan.filter(c, o.filter);
          rec = await O.recognize(forOcr, o, (label, k) => progress(`Page ${i} of ${pdf.numPages}`, label, (i - 1 + k) / pdf.numPages));
          rec.source = 'pdf-ocr';
        }
        const p = await pagesDb(id).insert({ image: c.toDataURL('image/jpeg', 0.82), w: c.width, h: c.height, ocr: { words: rec.words, w: rec.w, h: rec.h, conf: rec.conf }, text: rec.text, conf: rec.conf, rtl: !!rec.rtl, langs: o ? o.langs : [], layout: o ? o.layout : '', source: rec.source });
        order.push(p._id);
        await docsDb.update(id, { order });
      }
      await refreshDocText(id);
      doneProgress();
      renderDocs();
      openDoc(id);
    } catch (e) { doneProgress(); fail(e); }
  }

  // ======================================================================= document view
  let D = null; // {doc, pages(ordered), cur}
  let pTab = 'text';
  async function openDoc(id) {
    const doc = await docsDb.get(id);
    if (!doc) return;
    const all = await pagesDb(id).find();
    D = { doc, pages: (doc.order || []).map((pid) => all.find((p) => p._id === pid)).filter(Boolean), cur: 0 };
    $('docv').hidden = false;
    $('dvTitle').value = doc.title;
    renderToc();
    showPage(0);
  }
  function renderToc() {
    $('toc').innerHTML = D.pages.map((p, i) => `<div class="pg ${i === D.cur ? 'on' : ''}" data-i="${i}">${p.image ? `<img src="${p.image}" alt="">` : '<span class="ph">📝</span>'}<div style="min-width:0"><div class="wd-small"><b>Page ${i + 1}</b></div><div class="l">${esc((p.text || '(no text)').split('\n').find((l) => l.trim()) || '(no text)')}</div></div></div>`).join('') || '<div class="wd-muted wd-small" style="padding:10px">No pages yet.</div>';
  }
  $('toc').onclick = (e) => { const p = e.target.closest('[data-i]'); if (p) showPage(+p.dataset.i); };
  function confColor(c) { return c >= 85 ? 'var(--wd-green)' : c >= 60 ? 'var(--wd-amber)' : 'var(--wd-red)'; }
  function showPage(i) {
    flushText();
    D.cur = Math.max(0, Math.min(D.pages.length - 1, i));
    renderToc();
    const p = D.pages[D.cur];
    if (!p) { $('pText').value = ''; $('pInfo').textContent = ''; return; }
    $('pText').value = p.text || '';
    $('pText').dir = p.rtl ? 'rtl' : 'auto';
    const low = (p.ocr && p.ocr.words || []).filter((w) => w.c < 60).length;
    $('pInfo').innerHTML = p.source === 'pdf-text' ? 'Text taken from the PDF' : `Confidence <span class="conf-bar"><div style="width:${p.conf || 0}%;background:${confColor(p.conf || 0)}"></div></span> ${p.conf || 0}%${low ? ` · ${low} unsure word${low === 1 ? '' : 's'} (marked on the Page tab)` : ''}`;
    $('pImgBox').innerHTML = p.image ? `<img src="${p.image}" alt="">${(p.ocr && p.ocr.words || []).map((w) => `<div class="wb" title="${esc(w.t)} — ${w.c}%" style="left:${(w.x0 / p.ocr.w) * 100}%;top:${(w.y0 / p.ocr.h) * 100}%;width:${((w.x1 - w.x0) / p.ocr.w) * 100}%;height:${((w.y1 - w.y0) / p.ocr.h) * 100}%;border-color:${w.c < 60 ? 'rgba(248,113,113,.95)' : w.c < 85 ? 'rgba(251,191,36,.6)' : 'transparent'};background:${w.c < 60 ? 'rgba(248,113,113,.15)' : 'transparent'}"></div>`).join('')}` : '<div class="wd-muted">No picture for this page.</div>';
    setPTab(pTab);
  }
  function setPTab(t) {
    pTab = t;
    document.querySelectorAll('#pTabs [data-p]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.p === t)));
    $('pText').hidden = t !== 'text';
    $('pImgWrap').hidden = t !== 'image';
  }
  $('pTabs').onclick = (e) => { const b = e.target.closest('[data-p]'); if (b) setPTab(b.dataset.p); };
  // Clicking an unsure word on the page jumps to it in the text.
  $('pImgBox').onclick = (e) => {
    const w = e.target.closest('.wb');
    if (!w) return;
    const word = w.title.split(' — ')[0];
    const i = $('pText').value.indexOf(word);
    setPTab('text');
    if (i >= 0) { $('pText').focus(); $('pText').setSelectionRange(i, i + word.length); }
  };
  let dirty = false;
  const saveText = debounce(() => flushText(), 700);
  $('pText').oninput = () => { dirty = true; saveText(); };
  async function flushText() {
    if (!dirty || !D) return;
    dirty = false;
    const p = D.pages[D.cur];
    if (!p) return;
    p.text = $('pText').value;
    await pagesDb(D.doc._id).update(p._id, { text: p.text });
    await docsDb.update(D.doc._id, { text: D.pages.map((x) => x.text || '').join('\n\n').slice(0, 30000), updated: new Date().toISOString() });
    renderToc();
  }
  $('dvTitle').onchange = async () => { const t = $('dvTitle').value.trim(); if (!t) return; D.doc.title = t; await docsDb.update(D.doc._id, { title: t }); };
  $('dvBack').onclick = async () => { await flushText(); speechSynthesis && speechSynthesis.cancel(); $('docv').hidden = true; D = null; renderDocs(); };
  const allText = () => D.pages.map((p) => p.text || '').join('\n\n');
  $('dvCopy').onclick = async () => { await flushText(); await navigator.clipboard.writeText(allText()).then(() => toast('Copied all text', 'ok'), () => toast('Could not copy', 'error')); };
  $('pCopy').onclick = async () => { await flushText(); await navigator.clipboard.writeText(D.pages[D.cur]?.text || '').then(() => toast('Copied', 'ok'), () => {}); };
  // read aloud
  let speaking = false;
  $('dvSpeak').onclick = async () => {
    if (!window.speechSynthesis) return toast('Read aloud is not available on this device.', 'error');
    if (speaking) { speechSynthesis.cancel(); speaking = false; $('dvSpeak').textContent = '🔊 Read aloud'; return; }
    await flushText();
    const text = (D.pages[D.cur]?.text || '').trim() ? D.pages.slice(D.cur).map((p) => p.text || '').join('\n\n') : allText();
    const lang = BCP[(D.doc.langs || ['eng'])[0]] || 'en';
    const chunks = text.match(/[^.!?。！？\n]+[.!?。！？]*\s*|\n+/g) || [];
    speaking = true;
    $('dvSpeak').textContent = '■ Stop';
    const voice = speechSynthesis.getVoices().find((v) => v.lang.toLowerCase().startsWith(lang.toLowerCase()));
    for (const c of chunks) {
      if (!c.trim()) continue;
      const u = new SpeechSynthesisUtterance(c.trim());
      u.lang = lang;
      if (voice) u.voice = voice;
      u.onend = u.onerror = () => { if (!speechSynthesis.pending && !speechSynthesis.speaking) { speaking = false; $('dvSpeak').textContent = '🔊 Read aloud'; } };
      speechSynthesis.speak(u);
    }
  };
  // add pages
  $('dvAdd').onclick = (e) => menu([
    ['📷 Camera', () => openCamera(D.doc._id)],
    ['🖼 Images', () => pickImages(D.doc._id)],
    ['📄 PDF', () => pickPdf(D.doc._id)],
  ], e.target.getBoundingClientRect());
  // page actions
  $('pRedo').onclick = async () => {
    const p = D.pages[D.cur];
    if (!p || !p.image) return toast('This page has no picture to read.', 'error');
    prefs.langs = p.langs && p.langs.length ? p.langs : prefs.langs;
    prefs.layout = p.layout || prefs.layout;
    const o = await optionsDialog({ showTarget: false, title: 'Read this page again' });
    if (!o) return;
    const im = await loadCanvas(p.image);
    const forOcr = window.Scan.filter(im, o.filter === 'clean' ? 'clean' : o.filter);
    try {
      cancelled = false;
      const res = await O.recognize(forOcr, o, (label, k) => progress('Reading the page again', label, k));
      Object.assign(p, { ocr: { words: res.words, w: res.w, h: res.h, conf: res.conf }, text: res.text, conf: res.conf, rtl: res.rtl, langs: o.langs, layout: o.layout, source: 'scan' });
      await pagesDb(D.doc._id).update(p._id, { ocr: p.ocr, text: p.text, conf: p.conf, rtl: p.rtl, langs: p.langs, layout: p.layout, source: 'scan' });
      await refreshDocText(D.doc._id);
    } catch (e) { fail(e); }
    doneProgress();
    showPage(D.cur);
  };
  $('pMenu').onclick = (e) => menu([
    ['↑ Move page up', () => movePage(-1)],
    ['↓ Move page down', () => movePage(1)],
    ['⤓ Save page picture', async () => { const p = D.pages[D.cur]; if (!p || !p.image) return; const r = await wd.files.save({ name: `${D.doc.title} p${D.cur + 1}.jpg`, base64: p.image, subdir: 'Exports' }); toast(`Saved ${r.name}`, 'ok'); }],
    ['➜ Move page to a new document', async () => { const p = D.pages[D.cur]; const id = await ensureDoc(null, `${D.doc.title} (page ${D.cur + 1})`, p.langs); const { _id, _createdAt, _updatedAt, ...rest } = p; const n = await pagesDb(id).insert(rest); await docsDb.update(id, { order: [n._id] }); await refreshDocText(id); await deletePage(true); toast('Moved to a new document', 'ok'); }],
    ['🗑 Delete page', () => deletePage()],
  ], e.target.getBoundingClientRect());
  async function movePage(d) {
    const i = D.cur, j = i + d;
    if (j < 0 || j >= D.pages.length) return;
    [D.pages[i], D.pages[j]] = [D.pages[j], D.pages[i]];
    await docsDb.update(D.doc._id, { order: D.pages.map((p) => p._id) });
    await refreshDocText(D.doc._id);
    showPage(j);
  }
  async function deletePage(quiet) {
    const p = D.pages[D.cur];
    if (!p || (!quiet && !confirm('Delete this page?'))) return;
    await pagesDb(D.doc._id).remove(p._id);
    D.pages.splice(D.cur, 1);
    await docsDb.update(D.doc._id, { order: D.pages.map((x) => x._id) });
    await refreshDocText(D.doc._id);
    if (!D.pages.length) { if (confirm('The document is empty. Delete it?')) { await deleteDoc(D.doc._id); $('docv').hidden = true; D = null; return renderDocs(); } }
    showPage(Math.min(D.cur, D.pages.length - 1));
  }
  $('dvMore').onclick = (e) => menu([
    ['Rename', () => $('dvTitle').focus()],
    ['Delete document', async () => { if (!confirm(`Delete “${D.doc.title}”?`)) return; await deleteDoc(D.doc._id); $('docv').hidden = true; D = null; renderDocs(); }],
  ], e.target.getBoundingClientRect());

  // ======================================================================= export
  $('dvExport').onclick = async (e) => {
    await flushText();
    menu([
      ['Text file (.txt)', () => exportDoc(D.doc._id, 'txt')],
      ['Markdown (.md, one heading per page)', () => exportDoc(D.doc._id, 'md')],
      ['Searchable PDF (pictures + hidden text)', () => exportDoc(D.doc._id, 'pdf')],
      ['Text-only PDF', () => exportDoc(D.doc._id, 'textpdf')],
    ], e.target.getBoundingClientRect());
  };
  async function exportDoc(id, kind) {
    const d = await docsDb.get(id);
    const all = await pagesDb(id).find();
    const pages = (d.order || []).map((pid) => all.find((p) => p._id === pid)).filter(Boolean);
    const safe = d.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
    try {
      if (kind === 'txt') { const r = await wd.files.save({ name: `${safe}.txt`, text: pages.map((p) => p.text || '').join('\n\n\f\n\n'), subdir: 'Exports' }); return toast(`Saved ${r.name}`, 'ok'); }
      if (kind === 'md') { const r = await wd.files.save({ name: `${safe}.md`, text: `# ${d.title}\n\n` + pages.map((p, i) => `## Page ${i + 1}\n\n${p.text || ''}`).join('\n\n'), subdir: 'Exports' }); return toast(`Saved ${r.name}`, 'ok'); }
      progress('Making PDF', '', 0.3);
      let bytes, note = '';
      if (kind === 'pdf') {
        const withImg = pages.filter((p) => p.image);
        if (!withImg.length) throw new Error('No page pictures to put in a PDF. Use Text-only PDF.');
        const list = withImg.map((p) => ({ jpeg: Uint8Array.from(atob(p.image.split(',')[1]), (c) => c.charCodeAt(0)), w: p.w, h: p.h, ocr: p.ocr }));
        bytes = await O.searchablePdf(list, d.title);
      } else {
        const r = await O.textPdf(pages.map((p, i) => ({ heading: pages.length > 1 ? `Page ${i + 1}` : '', text: p.text || '' })), d.title);
        bytes = r.bytes;
        if (r.dropped) note = ` · ${r.dropped} characters outside the PDF font were left out — use .txt for those`;
      }
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      const r = await wd.files.save({ name: kind === 'pdf' ? `${safe}.pdf` : `${safe} (text).pdf`, base64: btoa(bin), subdir: 'Exports' });
      doneProgress();
      toast(`Saved ${r.name}${note}`, 'ok');
    } catch (e) { doneProgress(); fail(e); }
  }

  function menu(items, rect) {
    document.querySelector('.menu')?.remove();
    const el = document.createElement('div');
    el.className = 'menu';
    el.innerHTML = items.map((it, i) => `<button data-i="${i}">${esc(it[0])}</button>`).join('');
    document.body.appendChild(el);
    el.style.left = `${Math.max(8, Math.min(innerWidth - el.offsetWidth - 8, rect.left))}px`;
    el.style.top = `${Math.min(innerHeight - el.offsetHeight - 8, rect.bottom + 4)}px`;
    el.onclick = (e) => { const b = e.target.closest('[data-i]'); if (!b) return; el.remove(); items[+b.dataset.i][1](); };
    setTimeout(() => document.addEventListener('click', function off(ev) { if (!el.contains(ev.target)) { el.remove(); document.removeEventListener('click', off); } }), 0);
  }

  // ======================================================================= languages
  async function openLangs() {
    const draw = async () => {
      const inst = await O.installed();
      const q = $('lgQ').value.toLowerCase();
      const entries = Object.entries(O.LANGS).filter(([k, l]) => !q || l.toLowerCase().includes(q) || k.includes(q)).sort((a, b) => (!!inst[b[0]] - !!inst[a[0]]) || a[1].localeCompare(b[1]));
      $('lgList').innerHTML = entries.map(([k, l]) => `<div class="lr"><span style="flex:1">${esc(l)}${O.RTL.has(k) ? ' <span class="wd-small wd-muted">right-to-left</span>' : ''}</span>${inst[k] ? (inst[k].bundled ? '<span class="wd-small wd-muted">built in</span>' : `<span class="wd-small wd-muted">installed</span><button class="wd-btn wd-btn-sm wd-btn-ghost" data-rm="${k}">Remove</button>`) : `<button class="wd-btn wd-btn-sm" data-add="${k}">Download</button>`}</div>`).join('');
    };
    $('lgList').onclick = async (e) => {
      const a = e.target.closest('[data-add]'), r = e.target.closest('[data-rm]');
      if (a) { a.disabled = true; try { await O.install(a.dataset.add, (k) => (a.textContent = `${Math.round(k * 100)}%`)); toast(`${O.LANGS[a.dataset.add]} installed`, 'ok'); } catch (err) { fail(err); } draw(); refreshOptLangs(); }
      if (r) { await O.uninstall(r.dataset.rm); prefs.langs = prefs.langs.filter((x) => x !== r.dataset.rm); draw(); refreshOptLangs(); }
    };
    $('lgQ').oninput = draw;
    await draw();
    $('dlgLangs').showModal();
  }
  async function refreshOptLangs() {
    if (!$('dlgOpts').open) return;
    const inst = await O.installed();
    $('optLangs').innerHTML = Object.keys(inst).map((l) => `<button class="chip ${prefs.langs.includes(l) ? 'on' : ''}" data-l="${l}">${esc(O.LANGS[l] || l)}</button>`).join('');
  }
  $('btnLangs').onclick = openLangs;
  $('lgClose').onclick = () => $('dlgLangs').close();

  document.addEventListener('keydown', (e) => {
    if ($('docv').hidden || e.target.closest('input,textarea,select') || document.querySelector('dialog[open]')) return;
    if (e.key === 'ArrowDown' || e.key === 'PageDown') showPage(D.cur + 1);
    if (e.key === 'ArrowUp' || e.key === 'PageUp') showPage(D.cur - 1);
    if (e.key === 'Escape') $('dvBack').click();
  });

  (async () => {
    prefs = { ...prefs, ...(await wd.kv.get('prefs', {})) };
    await renderDocs();
  })();
})();
