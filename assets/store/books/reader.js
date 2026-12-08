/* Books reader: EPUB (epub.js), PDF (pdf.js + text layer), flowing text (TXT, FB2, HTML, feed articles)
 * and comics (CBZ). Highlights in six colours with notes, bookmarks, contents, search in book,
 * read aloud, speed reader, dictionary + vocabulary, reading-time tracking. */
window.BookReader = (() => {
  const wd = window.webdeck;
  const esc = wd.ui.escape;
  const $ = (id) => document.getElementById(id);
  const toast = (m, k) => wd.ui.toast(m, k);
  const annots = wd.db.collection('annotations');
  const vocab = wd.db.collection('vocab');
  if (window.pdfjsLib) pdfjsLib.GlobalWorkerOptions.workerSrc = '/__webdeck/vendor/pdf.worker.min.js';

  const COLORS = { yellow: '#facc15', green: '#4ade80', blue: '#60a5fa', red: '#f87171', orange: '#fb923c', purple: '#c084fc' };
  const THEMES = { light: { bg: '#faf7f0', fg: '#222222' }, sepia: { bg: '#f4ecd8', fg: '#5b4636' }, dark: { bg: '#141414', fg: '#d6d3cd' } };
  const FONTS = { original: '', serif: 'Georgia, "Iowan Old Style", "Times New Roman", serif', sans: '-apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif', mono: 'ui-monospace, Menlo, Consolas, monospace' };
  const DEFAULT_PREFS = { theme: 'light', font: 'original', size: 18, lh: 1.6, align: 'start', flow: 'paged', spread: true, bright: 1, width: 720, pdfZoom: 'width', comic: 'single', rtl: false };
  let prefs = { ...DEFAULT_PREFS };
  let hooks = { onClose() {}, onTick() {}, onProgress() {} };
  let book = null, eng = null, notes = [], sideTab = 'toc';

  // ======================================================================= helpers
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  const fetchBuf = async (url) => (await fetch(url)).arrayBuffer();
  const pctLabel = (p) => `${Math.round((p || 0) * 100)}%`;
  function excerpt(text, i, len, pad = 50) {
    const a = Math.max(0, i - pad), b = Math.min(text.length, i + len + pad);
    return `${a ? '…' : ''}${esc(text.slice(a, i))}<b>${esc(text.slice(i, i + len))}</b>${esc(text.slice(i + len, b))}${b < text.length ? '…' : ''}`;
  }
  function setPos(text) { $('rPos').textContent = text; }
  function setChapter(t) { $('rChap').textContent = t || ''; }

  // ======================================================================= EPUB
  async function epubEngine(url) {
    $('viewer').hidden = false;
    const data = await fetchBuf(url);
    const ebook = ePub(data);
    const rendition = ebook.renderTo('viewer', { width: '100%', height: '100%', flow: prefs.flow === 'scroll' ? 'scrolled-doc' : 'paginated', spread: prefs.spread ? 'auto' : 'none', allowScriptedContent: false });
    let loc = null, locReady = false, themeN = 0;
    const toc = [];
    const nav = await ebook.loaded.navigation.catch(() => null);
    const walk = (items, depth) => items.forEach((i) => { toc.push({ label: i.label.trim(), href: i.href, depth }); if (i.subitems) walk(i.subitems, depth + 1); });
    if (nav) walk(nav.toc, 0);
    const chapterOf = (href) => {
      if (!href) return '';
      const base = href.split('#')[0];
      let best = '';
      for (const t of toc) if (t.href.split('#')[0].endsWith(base) || base.endsWith(t.href.split('#')[0])) { best = t.label; break; }
      return best;
    };
    const applyPrefs = () => {
      const t = THEMES[prefs.theme];
      const rules = {
        'html, body': { background: `${t.bg} !important`, color: `${t.fg} !important` },
        'body': { 'line-height': `${prefs.lh} !important`, 'text-align': `${prefs.align === 'justify' ? 'justify' : 'start'} !important`, ...(FONTS[prefs.font] ? { 'font-family': `${FONTS[prefs.font]} !important` } : {}) },
        'p, li, div, span, blockquote': { 'line-height': `${prefs.lh} !important`, ...(prefs.align === 'justify' ? { 'text-align': 'justify !important' } : {}), ...(FONTS[prefs.font] ? { 'font-family': `${FONTS[prefs.font]} !important` } : {}) },
        'a': { color: `${t.fg} !important` },
        '::selection': { background: 'rgba(96,165,250,.35)' },
      };
      const name = `wd${++themeN}`;
      rendition.themes.register(name, rules);
      rendition.themes.select(name);
      rendition.themes.fontSize(`${prefs.size}px`);
    };
    applyPrefs();
    rendition.on('relocated', (l) => {
      loc = l;
      const pct = locReady ? ebook.locations.percentageFromCfi(l.start.cfi) : (book.progress || 0);
      const disp = l.start.displayed;
      setPos(locReady ? pctLabel(pct) : disp ? `${disp.page}/${disp.total}` : '');
      if (locReady) $('rProg').value = Math.round(pct * 1000);
      setChapter(chapterOf(l.start.href));
      hooks.onProgress(book, { cfi: l.start.cfi, progress: locReady ? pct : book.progress || 0, atEnd: !!l.atEnd });
      if (!$('side').hidden && sideTab === 'toc') renderSide();
      tts.onPage();
      rsvp.onPage();
    });
    rendition.on('selected', (cfiRange, contents) => {
      const sel = contents.window.getSelection();
      if (!sel || sel.isCollapsed) return;
      const r = sel.getRangeAt(0);
      const fr = contents.document.defaultView.frameElement.getBoundingClientRect();
      const rr = r.getBoundingClientRect();
      showPop({ text: sel.toString().trim(), loc: { cfi: cfiRange }, chapter: chapterOf(loc && loc.start.href), pct: loc && locReady ? ebook.locations.percentageFromCfi(loc.start.cfi) : null }, { left: fr.left + rr.left, top: fr.top + rr.top, bottom: fr.top + rr.bottom, width: rr.width }, () => contents.window.getSelection().removeAllRanges());
    });
    rendition.on('keyup', onKey);
    rendition.on('click', (e) => {
      const w = e.view;
      if (w && w.getSelection && !w.getSelection().isCollapsed) return;
      if (e.target.closest && e.target.closest('a')) return;
      const fr = w.frameElement.getBoundingClientRect();
      tapAt(fr.left + e.clientX);
    });
    const shown = {};
    const draw = (h) => {
      if (shown[h._id]) rendition.annotations.remove(h.loc.cfi, 'highlight');
      rendition.annotations.highlight(h.loc.cfi, { id: h._id }, (e) => { const r = e.target.getBoundingClientRect(); onHighlightClick(h, r); }, 'wd-hl', { fill: COLORS[h.color] || COLORS.yellow, 'fill-opacity': '0.35', 'mix-blend-mode': 'multiply' });
      shown[h._id] = true;
    };
    await rendition.display(book.cfi || undefined);
    ebook.ready.then(() => ebook.locations.generate(1200)).then(() => {
      locReady = true;
      if (loc) { const p = ebook.locations.percentageFromCfi(loc.start.cfi); setPos(pctLabel(p)); $('rProg').value = Math.round(p * 1000); }
    }).catch(() => {});
    const coverUrl = await ebook.coverUrl().catch(() => null);
    return {
      kind: 'epub', toc, highlights: true, coverUrl,
      next: () => (prefs.rtl ? rendition.prev() : rendition.next()),
      prev: () => (prefs.rtl ? rendition.next() : rendition.prev()),
      goTo: (l) => rendition.display(l.cfi || l.href || l),
      seek: (p) => { if (locReady) rendition.display(ebook.locations.cfiFromPercentage(p)); },
      here: () => (loc ? { cfi: loc.start.cfi } : null),
      herePct: () => (loc && locReady ? ebook.locations.percentageFromCfi(loc.start.cfi) : book.progress || 0),
      chapter: () => chapterOf(loc && loc.start.href),
      currentHref: () => loc && loc.start.href,
      applyPrefs: () => {
        applyPrefs();
        const flow = prefs.flow === 'scroll' ? 'scrolled-doc' : 'paginated';
        if (rendition.settings.flow !== flow) { rendition.flow(flow); rendition.display(loc ? loc.start.cfi : undefined); }
        rendition.spread(prefs.spread ? 'auto' : 'none');
      },
      draw, erase: (h) => { rendition.annotations.remove(h.loc.cfi, 'highlight'); delete shown[h._id]; },
      async search(q) {
        const out = [];
        for (const item of ebook.spine.spineItems) {
          try {
            await item.load(ebook.load.bind(ebook));
            for (const r of item.find(q)) out.push({ loc: { cfi: r.cfi }, html: esc(r.excerpt).replace(new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig'), (m) => `<b>${m}</b>`), chapter: chapterOf(item.href) });
          } catch {} finally { item.unload(); }
          if (out.length > 300) break;
        }
        return out;
      },
      async visibleText() {
        if (!loc) return '';
        try {
          const a = await ebook.getRange(loc.start.cfi), b = await ebook.getRange(loc.end.cfi);
          const r = a.startContainer.ownerDocument.createRange();
          r.setStart(a.startContainer, a.startOffset);
          r.setEnd(b.endContainer, b.endOffset);
          return r.toString();
        } catch {
          const c = rendition.getContents()[0];
          return c ? c.document.body.innerText.slice(0, 4000) : '';
        }
      },
      destroy: () => { try { ebook.destroy(); } catch {} },
    };
  }

  // ======================================================================= PDF
  async function pdfEngine(url) {
    $('pdfStage').hidden = false;
    const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await fetchBuf(url)) }).promise;
    const n = pdf.numPages;
    const stage = $('stage');
    let cur = Math.min(n, Math.max(1, book.page || 1));
    const first = await pdf.getPage(1);
    const vp1 = first.getViewport({ scale: 1 });
    const pages = [];
    const texts = {};
    const hlByPage = {};
    const scaleFor = (vp) => {
      const W = stage.clientWidth - 32, H = stage.clientHeight - 32;
      if (prefs.pdfZoom === 'width') return Math.min(W, 1400) / vp.width;
      if (prefs.pdfZoom === 'page') return Math.min(W / vp.width, H / vp.height);
      return +prefs.pdfZoom / 100;
    };
    function layout() {
      $('pdfStage').innerHTML = '';
      pages.length = 0;
      for (let i = 1; i <= n; i++) {
        const div = document.createElement('div');
        div.className = 'pdfpage';
        div.dataset.page = i;
        const s = scaleFor(vp1);
        div.style.width = `${vp1.width * s}px`;
        div.style.height = `${vp1.height * s}px`;
        div.style.display = prefs.flow === 'scroll' || i === cur ? '' : 'none';
        $('pdfStage').appendChild(div);
        pages.push({ div, rendered: 0 });
      }
      $('pdfStage').style.filter = prefs.theme === 'dark' ? 'invert(.88) hue-rotate(180deg)' : prefs.theme === 'sepia' ? 'sepia(.35)' : '';
      stage.classList.toggle('paged', false);
    }
    async function render(i) {
      const pg = pages[i - 1];
      if (!pg) return;
      const s = scaleFor(vp1);
      if (pg.rendered === s) return;
      pg.rendered = s;
      const page = await pdf.getPage(i);
      const vp = page.getViewport({ scale: scaleFor(page.getViewport({ scale: 1 })) });
      const dpr = window.devicePixelRatio || 1;
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(vp.width * dpr);
      canvas.height = Math.floor(vp.height * dpr);
      canvas.style.width = `${vp.width}px`;
      canvas.style.height = `${vp.height}px`;
      pg.div.style.width = `${vp.width}px`;
      pg.div.style.height = `${vp.height}px`;
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null }).promise;
      const tl = document.createElement('div');
      tl.className = 'textLayer';
      tl.style.setProperty('--scale-factor', vp.scale);
      const hl = document.createElement('div');
      hl.className = 'hls';
      pg.div.replaceChildren(canvas, hl, tl);
      try {
        const tc = await page.getTextContent();
        texts[i] = texts[i] || tc.items.map((x) => x.str).join(' ');
        await pdfjsLib.renderTextLayer({ textContentSource: tc, container: tl, viewport: vp, textDivs: [] }).promise;
      } catch {}
      drawPage(i);
    }
    function drawPage(i) {
      const pg = pages[i - 1];
      const box = pg && pg.div.querySelector('.hls');
      if (!box) return;
      box.innerHTML = (hlByPage[i] || []).map((h) => h.loc.rects.map((r) => `<div data-h="${h._id}" style="left:${r[0] * 100}%;top:${r[1] * 100}%;width:${r[2] * 100}%;height:${r[3] * 100}%;background:${COLORS[h.color] || COLORS.yellow}"></div>`).join('')).join('');
    }
    const io = new IntersectionObserver((ents) => { for (const e of ents) if (e.isIntersecting) render(+e.target.dataset.page); }, { root: stage, rootMargin: '600px 0px' });
    function observe() { pages.forEach((p) => io.observe(p.div)); }
    function show(i, scroll = true) {
      cur = Math.min(n, Math.max(1, i));
      if (prefs.flow !== 'scroll') { pages.forEach((p, k) => (p.div.style.display = k === cur - 1 ? '' : 'none')); stage.scrollTop = 0; render(cur); }
      else if (scroll) pages[cur - 1].div.scrollIntoView({ block: 'start' });
      update();
    }
    function update() {
      setPos(`${cur} / ${n}`);
      $('rProg').value = Math.round(((cur - 1) / Math.max(1, n - 1)) * 1000);
      setChapter(chapterFor(cur));
      hooks.onProgress(book, { page: cur, progress: n === 1 ? 1 : cur / n, atEnd: cur === n });
      tts.onPage();
      rsvp.onPage();
    }
    const onScroll = debounce(() => {
      if (prefs.flow !== 'scroll') return;
      const top = stage.getBoundingClientRect().top + stage.clientHeight / 3;
      const p = pages.find((x) => { const r = x.div.getBoundingClientRect(); return r.top <= top && r.bottom >= top; });
      if (p && +p.div.dataset.page !== cur) { cur = +p.div.dataset.page; update(); }
    }, 150);
    stage.addEventListener('scroll', onScroll);
    // Outline → page numbers.
    const toc = [];
    try {
      const outline = await pdf.getOutline();
      const walk = async (items, depth) => {
        for (const it of items || []) {
          let page = null;
          try {
            const dest = typeof it.dest === 'string' ? await pdf.getDestination(it.dest) : it.dest;
            if (dest && dest[0]) page = (await pdf.getPageIndex(dest[0])) + 1;
          } catch {}
          toc.push({ label: it.title, page, depth });
          await walk(it.items, depth + 1);
        }
      };
      await walk(outline, 0);
    } catch {}
    const chapterFor = (p) => { let c = ''; for (const t of toc) if (t.page && t.page <= p) c = t.label; return c; };
    // Selection → highlight rectangles normalised to the page box.
    const onUp = () => setTimeout(() => {
      const sel = getSelection();
      if (!sel || sel.isCollapsed) return;
      const r = sel.getRangeAt(0);
      const pdiv = (r.startContainer.parentElement || r.startContainer).closest('.pdfpage');
      if (!pdiv) return;
      const pb = pdiv.getBoundingClientRect();
      const rects = [...r.getClientRects()].filter((x) => x.width > 1 && x.height > 1).map((x) => [(x.left - pb.left) / pb.width, (x.top - pb.top) / pb.height, x.width / pb.width, x.height / pb.height]);
      const merged = [];
      for (const q of rects) {
        const m = merged.find((z) => Math.abs(z[1] - q[1]) < 0.004 && Math.abs(z[3] - q[3]) < 0.006 && q[0] <= z[0] + z[2] + 0.01);
        if (m) { const right = Math.max(m[0] + m[2], q[0] + q[2]); m[0] = Math.min(m[0], q[0]); m[2] = right - m[0]; } else merged.push(q.slice());
      }
      const page = +pdiv.dataset.page;
      const rr = r.getBoundingClientRect();
      showPop({ text: sel.toString().replace(/\s+/g, ' ').trim(), loc: { page, rects: merged }, chapter: chapterFor(page), pct: page / n }, rr, () => getSelection().removeAllRanges());
    }, 10);
    $('pdfStage').addEventListener('mouseup', onUp);
    $('pdfStage').addEventListener('touchend', onUp);
    const onHlClick = (e) => {
      if (!getSelection().isCollapsed) return;
      const pdiv = e.target.closest('.pdfpage');
      if (!pdiv) return;
      const page = +pdiv.dataset.page;
      const pb = pdiv.getBoundingClientRect();
      const x = (e.clientX - pb.left) / pb.width, y = (e.clientY - pb.top) / pb.height;
      const h = (hlByPage[page] || []).find((h) => h.loc.rects.some((r) => x >= r[0] && x <= r[0] + r[2] && y >= r[1] && y <= r[1] + r[3]));
      if (h) { e.stopPropagation(); onHighlightClick(h, { left: e.clientX, top: e.clientY, bottom: e.clientY + 4, width: 1 }); }
    };
    $('pdfStage').addEventListener('click', onHlClick, true);
    layout();
    observe();
    show(cur);
    const relayout = () => { layout(); observe(); show(cur); };
    addEventListener('resize', relayout);
    let coverUrl = null;
    try {
      const vp = first.getViewport({ scale: 240 / vp1.width });
      const c = document.createElement('canvas');
      c.width = vp.width; c.height = vp.height;
      await first.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      coverUrl = c.toDataURL('image/jpeg', 0.75);
    } catch {}
    return {
      kind: 'pdf', toc, highlights: true, coverUrl,
      next: () => show(cur + 1), prev: () => show(cur - 1),
      goTo: (l) => show(l.page || 1),
      seek: (p) => show(1 + Math.round(p * (n - 1))),
      here: () => ({ page: cur }),
      herePct: () => cur / n,
      chapter: () => chapterFor(cur),
      applyPrefs: relayout,
      draw: (h) => { const p = h.loc.page; hlByPage[p] = (hlByPage[p] || []).filter((x) => x._id !== h._id).concat(h); drawPage(p); },
      erase: (h) => { const p = h.loc.page; hlByPage[p] = (hlByPage[p] || []).filter((x) => x._id !== h._id); drawPage(p); },
      async search(q) {
        const out = [];
        const ql = q.toLowerCase();
        for (let i = 1; i <= n && out.length < 300; i++) {
          if (texts[i] == null) { try { texts[i] = (await (await pdf.getPage(i)).getTextContent()).items.map((x) => x.str).join(' '); } catch { texts[i] = ''; } }
          const t = texts[i], tl = t.toLowerCase();
          for (let k = tl.indexOf(ql); k >= 0 && out.length < 300; k = tl.indexOf(ql, k + ql.length)) out.push({ loc: { page: i }, html: excerpt(t, k, q.length), chapter: `Page ${i}` });
        }
        return out;
      },
      async visibleText() {
        if (texts[cur] == null) texts[cur] = (await (await pdf.getPage(cur)).getTextContent()).items.map((x) => x.str).join(' ');
        return texts[cur];
      },
      destroy: () => { io.disconnect(); stage.removeEventListener('scroll', onScroll); removeEventListener('resize', relayout); $('pdfStage').removeEventListener('mouseup', onUp); $('pdfStage').removeEventListener('touchend', onUp); $('pdfStage').removeEventListener('click', onHlClick, true); pdf.destroy(); },
    };
  }

  // ======================================================================= flowing text (TXT / FB2 / HTML / articles)
  function txtToHtml(text) {
    const paras = text.replace(/\r/g, '').split(/\n\s*\n/);
    return paras.map((p) => {
      const t = p.replace(/\n/g, ' ').trim();
      if (!t) return '';
      if (t.length < 80 && /^(chapter|book|part|section|prologue|epilogue|act|canto|letter)\b[\s\w.:'-]*$|^[IVXLC]+\.?$/i.test(t)) return `<h2>${esc(t)}</h2>`;
      return `<p>${esc(p.trim()).replace(/\n/g, '<br>')}</p>`;
    }).join('');
  }
  function fb2ToHtml(xml) {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const bins = {};
    for (const b of doc.getElementsByTagName('binary')) bins[b.getAttribute('id')] = `data:${b.getAttribute('content-type') || 'image/jpeg'};base64,${b.textContent.replace(/\s/g, '')}`;
    const conv = (el, depth) => {
      let out = '';
      for (const c of el.childNodes) {
        if (c.nodeType === 3) { out += esc(c.textContent); continue; }
        if (c.nodeType !== 1) continue;
        const n = c.localName;
        if (n === 'title') out += `<h${Math.min(4, depth + 1)}>${[...c.children].map((x) => conv(x, depth)).join(' ')}</h${Math.min(4, depth + 1)}>`;
        else if (n === 'section') out += `<section>${conv(c, depth + 1)}</section>`;
        else if (n === 'p') out += `<p>${conv(c, depth)}</p>`;
        else if (n === 'emphasis') out += `<em>${conv(c, depth)}</em>`;
        else if (n === 'strong') out += `<strong>${conv(c, depth)}</strong>`;
        else if (n === 'empty-line') out += '<br>';
        else if (n === 'epigraph' || n === 'cite') out += `<blockquote>${conv(c, depth)}</blockquote>`;
        else if (n === 'poem' || n === 'stanza') out += `<div style="margin:1em 2em">${conv(c, depth)}</div>`;
        else if (n === 'v') out += `${conv(c, depth)}<br>`;
        else if (n === 'image') { const h = (c.getAttribute('l:href') || c.getAttribute('xlink:href') || [...c.attributes].find((a) => /href$/.test(a.name))?.value || '').replace('#', ''); if (bins[h]) out += `<img src="${bins[h]}" alt="">`; }
        else if (n === 'a') out += conv(c, depth);
        else if (n === 'subtitle') out += `<h4>${conv(c, depth)}</h4>`;
        else out += conv(c, depth);
      }
      return out;
    };
    const ti = doc.getElementsByTagName('title-info')[0];
    const meta = { title: '', author: '', cover: null };
    if (ti) {
      meta.title = (ti.getElementsByTagName('book-title')[0] || {}).textContent || '';
      meta.author = [...ti.getElementsByTagName('author')].map((a) => ['first-name', 'last-name'].map((k) => (a.getElementsByTagName(k)[0] || {}).textContent || '').join(' ').trim()).filter(Boolean).join(', ');
      const ci = ti.getElementsByTagName('coverpage')[0];
      const img = ci && ci.getElementsByTagName('image')[0];
      if (img) meta.cover = bins[[...img.attributes].find((a) => /href$/.test(a.name))?.value.replace('#', '')] || null;
    }
    const bodies = [...doc.getElementsByTagName('body')].filter((b) => b.getAttribute('name') !== 'notes');
    return { html: bodies.map((b) => conv(b, 0)).join(''), meta };
  }
  function sanitize(html, base) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('script,style,iframe,object,embed,form,input,button,noscript,link,meta,svg').forEach((x) => x.remove());
    doc.querySelectorAll('*').forEach((el) => {
      for (const a of [...el.attributes]) if (/^on/i.test(a.name) || (a.name === 'style')) el.removeAttribute(a.name);
      if (el.tagName === 'A' && el.getAttribute('href') && base) { try { el.setAttribute('href', new URL(el.getAttribute('href'), base).href); } catch {} el.setAttribute('target', '_blank'); }
      if (el.tagName === 'IMG') { const s = el.getAttribute('data-src') || el.getAttribute('src'); if (s && base) { try { el.setAttribute('src', new URL(s, base).href); } catch {} } el.setAttribute('loading', 'lazy'); el.setAttribute('referrerpolicy', 'no-referrer'); }
    });
    return doc.body.innerHTML;
  }

  function flowEngine(html, opts = {}) {
    const root = $('flowStage');
    const stage = $('stage');
    root.hidden = false;
    root.innerHTML = html;
    root.classList.toggle('pre', !!opts.pre);
    const toc = [...root.querySelectorAll('h1,h2,h3')].map((h, i) => { h.id = h.id || `h${i}`; return { label: h.textContent.trim().slice(0, 90), href: h.id, depth: +h.tagName[1] - 1 }; }).filter((t) => t.label);
    let full = root.textContent;
    // offset ↔ DOM position
    function nodeAt(offset) {
      const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let n, pos = 0;
      while ((n = w.nextNode())) { if (pos + n.length >= offset) return [n, offset - pos]; pos += n.length; }
      return null;
    }
    function offsetOf(node, off) {
      const r = document.createRange();
      r.setStart(root, 0);
      r.setEnd(node, off);
      return r.toString().length;
    }
    function wrap(start, end, h) {
      const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let n, pos = 0;
      const parts = [];
      while ((n = w.nextNode())) {
        const a = pos, b = pos + n.length;
        if (b > start && a < end) parts.push([n, Math.max(0, start - a), Math.min(n.length, end - a)]);
        pos = b;
        if (pos >= end) break;
      }
      for (const [node, s, e] of parts) {
        if (!node.textContent.slice(s, e).trim()) continue;
        const r = document.createRange();
        r.setStart(node, s);
        r.setEnd(node, e);
        const m = document.createElement('mark');
        m.dataset.h = h._id;
        m.style.background = `${COLORS[h.color] || COLORS.yellow}66`;
        r.surroundContents(m);
      }
    }
    function unwrap(id) {
      root.querySelectorAll(`mark[data-h="${id}"]`).forEach((m) => { m.replaceWith(...m.childNodes); });
      root.normalize();
    }
    const pct = () => stage.scrollTop / Math.max(1, stage.scrollHeight - stage.clientHeight);
    function topOffset() {
      const r = root.getBoundingClientRect(), sr = stage.getBoundingClientRect();
      const x = r.left + 30, y = Math.max(sr.top + 8, r.top + 8);
      const c = document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null;
      if (c && root.contains(c.startContainer)) return offsetOf(c.startContainer, c.startOffset);
      return Math.round(pct() * full.length);
    }
    function scrollToOffset(off) {
      const at = nodeAt(off);
      if (!at) return;
      const r = document.createRange();
      r.setStart(at[0], Math.min(at[1], at[0].length));
      const rect = r.getBoundingClientRect();
      stage.scrollTop += rect.top - stage.getBoundingClientRect().top - 40;
    }
    const chapterNow = () => { let c = ''; const top = stage.getBoundingClientRect().top + 60; for (const t of toc) { const el = document.getElementById(t.href); if (el && el.getBoundingClientRect().top <= top) c = t.label; } return c; };
    const onScroll = debounce(() => {
      const p = pct();
      setPos(pctLabel(p));
      $('rProg').value = Math.round(p * 1000);
      setChapter(chapterNow());
      hooks.onProgress(book, { progress: p, pos: topOffset(), atEnd: p > 0.995 });
      if (!$('side').hidden && sideTab === 'toc') renderSide();
    }, 300);
    stage.addEventListener('scroll', onScroll);
    const onUp = () => setTimeout(() => {
      const sel = getSelection();
      if (!sel || sel.isCollapsed || !root.contains(sel.anchorNode)) return;
      const r = sel.getRangeAt(0);
      const start = offsetOf(r.startContainer, r.startOffset), end = offsetOf(r.endContainer, r.endOffset);
      showPop({ text: sel.toString().trim(), loc: { start, end }, chapter: chapterNow(), pct: start / full.length }, r.getBoundingClientRect(), () => getSelection().removeAllRanges());
    }, 10);
    root.addEventListener('mouseup', onUp);
    root.addEventListener('touchend', onUp);
    const onClick = (e) => {
      const m = e.target.closest('mark[data-h]');
      if (m && getSelection().isCollapsed) { const h = notes.find((x) => x._id === m.dataset.h); if (h) onHighlightClick(h, m.getBoundingClientRect()); return; }
      if (e.target.closest('a')) { e.preventDefault(); const a = e.target.closest('a'); if (/^https?:/.test(a.href)) wd.openUrl(a.href); return; }
      if (getSelection().isCollapsed) tapAt(e.clientX);
    };
    root.addEventListener('click', onClick);
    const page = (d) => stage.scrollBy({ top: d * (stage.clientHeight - 48), behavior: prefs.flow === 'paged' ? 'auto' : 'smooth' });
    const applyPrefs = () => {
      root.style.setProperty('--rd-font', FONTS[prefs.font] || 'Georgia, serif');
      root.style.setProperty('--rd-size', `${prefs.size}px`);
      root.style.setProperty('--rd-lh', prefs.lh);
      root.style.setProperty('--rd-align', prefs.align);
      root.style.setProperty('--rd-width', `${prefs.width}px`);
      stage.classList.toggle('paged', prefs.flow === 'paged');
    };
    applyPrefs();
    requestAnimationFrame(() => { if (book.pos) scrollToOffset(book.pos); else stage.scrollTop = (book.progress || 0) * (stage.scrollHeight - stage.clientHeight); onScroll(); });
    return {
      kind: 'flow', toc, highlights: true,
      next: () => page(1), prev: () => page(-1),
      goTo: (l) => { if (l.href) document.getElementById(l.href)?.scrollIntoView(); else if (l.start != null) scrollToOffset(l.start); else if (l.pos != null) scrollToOffset(l.pos); else if (l.pct != null) stage.scrollTop = l.pct * (stage.scrollHeight - stage.clientHeight); },
      seek: (p) => (stage.scrollTop = p * (stage.scrollHeight - stage.clientHeight)),
      here: () => ({ pos: topOffset(), pct: pct() }),
      herePct: pct,
      chapter: chapterNow,
      applyPrefs,
      draw: (h) => { unwrap(h._id); wrap(h.loc.start, h.loc.end, h); },
      erase: (h) => unwrap(h._id),
      async search(q) {
        const out = [];
        const tl = full.toLowerCase(), ql = q.toLowerCase();
        for (let k = tl.indexOf(ql); k >= 0 && out.length < 300; k = tl.indexOf(ql, k + ql.length)) out.push({ loc: { start: k }, html: excerpt(full, k, q.length), chapter: '' });
        return out;
      },
      async visibleText() {
        const a = topOffset();
        const sr = stage.getBoundingClientRect();
        const c = document.caretRangeFromPoint ? document.caretRangeFromPoint(sr.left + sr.width / 2, sr.bottom - 10) : null;
        const b = c && root.contains(c.startContainer) ? offsetOf(c.startContainer, c.startOffset) : a + 2500;
        return full.slice(a, Math.max(b, a + 200));
      },
      destroy: () => { stage.removeEventListener('scroll', onScroll); root.removeEventListener('mouseup', onUp); root.removeEventListener('touchend', onUp); root.removeEventListener('click', onClick); root.innerHTML = ''; stage.classList.remove('paged'); },
    };
  }

  // ======================================================================= comics (CBZ)
  async function comicEngine(url) {
    const root = $('comicStage');
    const stage = $('stage');
    root.hidden = false;
    const zip = await JSZip.loadAsync(await fetchBuf(url));
    const files = Object.values(zip.files).filter((f) => !f.dir && /\.(jpe?g|png|gif|webp|avif|bmp)$/i.test(f.name) && !/(^|\/)(__MACOSX\/|\._)/.test(f.name)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    if (!files.length) throw new Error('No pictures inside this comic archive.');
    const urls = {};
    const urlOf = async (i) => (urls[i] ||= URL.createObjectURL(await files[i].async('blob')));
    const n = files.length;
    let cur = Math.min(n - 1, Math.max(0, (book.page || 1) - 1));
    let io = null;
    async function layout() {
      root.className = prefs.comic === 'strip' ? '' : 'single';
      if (io) io.disconnect();
      if (prefs.comic === 'strip') {
        root.innerHTML = files.map((_, i) => `<img data-i="${i}" alt="" style="min-height:${i < 2 ? 0 : 400}px">`).join('');
        io = new IntersectionObserver((ents) => ents.forEach(async (e) => { if (e.isIntersecting && !e.target.src) { e.target.src = await urlOf(+e.target.dataset.i); e.target.style.minHeight = ''; } }), { root: stage, rootMargin: '1200px 0px' });
        root.querySelectorAll('img').forEach((im) => io.observe(im));
        requestAnimationFrame(() => root.querySelector(`[data-i="${cur}"]`)?.scrollIntoView());
      } else {
        root.innerHTML = '<img id="comicImg" alt="">';
        await show(cur);
      }
    }
    async function show(i) {
      cur = Math.min(n - 1, Math.max(0, i));
      if (prefs.comic === 'strip') root.querySelector(`[data-i="${cur}"]`)?.scrollIntoView();
      else { $('comicImg').src = await urlOf(cur); stage.scrollTop = 0; if (cur + 1 < n) urlOf(cur + 1); }
      update();
    }
    function update() {
      setPos(`${cur + 1} / ${n}`);
      $('rProg').value = Math.round((cur / Math.max(1, n - 1)) * 1000);
      hooks.onProgress(book, { page: cur + 1, progress: (cur + 1) / n, atEnd: cur === n - 1 });
    }
    const onScroll = debounce(() => {
      if (prefs.comic !== 'strip') return;
      const mid = stage.getBoundingClientRect().top + stage.clientHeight / 2;
      const im = [...root.querySelectorAll('img')].find((x) => { const r = x.getBoundingClientRect(); return r.top <= mid && r.bottom >= mid; });
      if (im && +im.dataset.i !== cur) { cur = +im.dataset.i; update(); }
    }, 150);
    stage.addEventListener('scroll', onScroll);
    const onClick = (e) => tapAt(e.clientX);
    root.addEventListener('click', onClick);
    await layout();
    const coverUrl = await new Promise((res) => {
      const im = new Image();
      im.onload = () => { const c = document.createElement('canvas'); c.width = 240; c.height = Math.round((240 * im.height) / im.width); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); res(c.toDataURL('image/jpeg', 0.75)); };
      im.onerror = () => res(null);
      urlOf(0).then((u) => (im.src = u));
    });
    const step = (d) => show(cur + (prefs.rtl ? -d : d));
    return {
      kind: 'comic', toc: [], highlights: false, coverUrl,
      next: () => step(1), prev: () => step(-1),
      goTo: (l) => show((l.page || 1) - 1),
      seek: (p) => show(Math.round(p * (n - 1))),
      here: () => ({ page: cur + 1 }),
      herePct: () => (cur + 1) / n,
      chapter: () => '',
      applyPrefs: layout,
      draw() {}, erase() {},
      async search() { return []; },
      async visibleText() { return ''; },
      destroy: () => { if (io) io.disconnect(); stage.removeEventListener('scroll', onScroll); root.removeEventListener('click', onClick); Object.values(urls).forEach(URL.revokeObjectURL); root.innerHTML = ''; },
    };
  }

  // ======================================================================= open / close
  async function open(b, at) {
    if (eng) close(true);
    book = b;
    prefs = { ...DEFAULT_PREFS, ...(await wd.kv.get('readerPrefs', {})) };
    $('reader').hidden = false;
    $('rTitle').textContent = book.title;
    setPos('Loading…');
    setChapter('');
    ['viewer', 'pdfStage', 'flowStage', 'comicStage'].forEach((id) => { $(id).hidden = true; $(id).innerHTML = ''; });
    $('side').hidden = true;
    applyChrome();
    try {
      let url = book.content != null ? null : (await wd.files.url(book.path)).url;
      if (book.format === 'epub') eng = await epubEngine(url);
      else if (book.format === 'pdf') eng = await pdfEngine(url);
      else if (book.format === 'cbz') eng = await comicEngine(url);
      else if (book.format === 'article') eng = flowEngine(sanitize(book.content, book.link), {});
      else if (book.format === 'fb2') { const { html } = fb2ToHtml(await (await fetch(url)).text()); eng = flowEngine(html); }
      else if (book.format === 'html' || book.format === 'htm') eng = flowEngine(sanitize(await (await fetch(url)).text(), null));
      else if (book.format === 'md') eng = flowEngine(mdToHtml(await (await fetch(url)).text()));
      else eng = flowEngine(txtToHtml(await (await fetch(url)).text()));
    } catch (err) {
      toast(`Could not open this book: ${err.message}`, 'error');
      close();
      return;
    }
    notes = await annots.find({ bookId: book._id }).catch(() => []);
    if (eng.highlights) for (const h of notes) if (h.type === 'highlight') try { eng.draw(h); } catch {}
    if (eng.coverUrl && !book.cover && hooks.onCover) hooks.onCover(book, eng.coverUrl);
    $('rTts').hidden = $('rRsvp').hidden = eng.kind === 'comic';
    $('rSearch').hidden = eng.kind === 'comic';
    if (at) setTimeout(() => eng.goTo(at), 300);
    startClock();
  }
  function close(silent) {
    tts.stop();
    rsvp.close();
    hidePop();
    $('defBox').hidden = true;
    $('aa').hidden = true;
    if (eng) { try { eng.destroy(); } catch {} }
    eng = null;
    stopClock();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    if (!silent) { $('reader').hidden = true; const b = book; book = null; hooks.onClose(b); }
  }
  function mdToHtml(md) {
    const lines = md.replace(/\r/g, '').split('\n');
    let out = '', para = [];
    const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\*(.+?)\*/g, '<em>$1</em>').replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '<a href="$2">$1</a>');
    const flush = () => { if (para.length) out += `<p>${inline(para.join(' '))}</p>`; para = []; };
    for (const l of lines) {
      const h = l.match(/^(#{1,6})\s+(.*)/);
      if (h) { flush(); out += `<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`; }
      else if (/^>\s?/.test(l)) { flush(); out += `<blockquote>${inline(l.replace(/^>\s?/, ''))}</blockquote>`; }
      else if (/^\s*[-*]\s+/.test(l)) { flush(); out += `<li>${inline(l.replace(/^\s*[-*]\s+/, ''))}</li>`; }
      else if (!l.trim()) flush();
      else para.push(l);
    }
    flush();
    return out;
  }

  // ======================================================================= reading clock (stats)
  let clock = null, lastActive = Date.now();
  const active = () => (lastActive = Date.now());
  ['mousemove', 'keydown', 'wheel', 'touchstart', 'click'].forEach((ev) => document.addEventListener(ev, active, { passive: true }));
  function startClock() {
    stopClock();
    lastActive = Date.now();
    clock = setInterval(() => {
      if (!book || document.hidden || (Date.now() - lastActive > 120000 && !tts.on)) return;
      hooks.onTick(book, 15);
    }, 15000);
  }
  function stopClock() { clearInterval(clock); clock = null; }

  // ======================================================================= chrome: theme, taps, keys
  function applyChrome() {
    const t = THEMES[prefs.theme];
    const r = $('reader');
    r.style.setProperty('--rd-bg', t.bg);
    r.style.setProperty('--rd-fg', t.fg);
    r.classList.toggle('dark', prefs.theme === 'dark');
    $('stage').style.setProperty('--rd-bright', prefs.bright);
  }
  function tapAt(x) {
    hidePop();
    const r = $('stage').getBoundingClientRect();
    const k = (x - r.left) / r.width;
    if (prefs.flow === 'scroll' && eng && eng.kind !== 'comic') { if (k > 0.3 && k < 0.7) $('reader').classList.toggle('immersive'); return; }
    if (k < 0.25) eng && eng.prev();
    else if (k > 0.75) eng && eng.next();
    else $('reader').classList.toggle('immersive');
  }
  $('zoneL').onclick = () => eng && eng.prev();
  $('zoneR').onclick = () => eng && eng.next();
  function onKey(e) {
    if ($('reader').hidden || document.querySelector('dialog[open]')) return;
    if (e.target && e.target.closest && e.target.closest('input,textarea,select')) return;
    const k = e.key;
    if (k === 'ArrowRight' || k === 'PageDown' || (k === ' ' && !e.shiftKey && eng && eng.kind !== 'flow')) { e.preventDefault && e.preventDefault(); eng && eng.next(); }
    else if (k === 'ArrowLeft' || k === 'PageUp') { eng && eng.prev(); }
    else if (k === 'Escape') { if (!$('pop').hidden || !$('defBox').hidden || !$('aa').hidden) { hidePop(); $('defBox').hidden = true; $('aa').hidden = true; } else if (!rsvpEl().hidden) rsvp.close(); else close(); }
    else if (k === 't') toggleSide('toc');
    else if (k === '/') { e.preventDefault && e.preventDefault(); toggleSide('search'); }
    else if (k === 'b') bookmarkHere();
    else if (k === 'f') fullscreen();
  }
  const rsvpEl = () => $('rsvp');
  document.addEventListener('keydown', onKey);
  const fullscreen = () => (document.fullscreenElement ? document.exitFullscreen() : $('reader').requestFullscreen?.().catch(() => {}));
  $('rClose').onclick = () => close();
  $('rNext').onclick = () => eng && eng.next();
  $('rPrev').onclick = () => eng && eng.prev();
  $('rFull').onclick = fullscreen;
  $('rProg').oninput = () => setPos(pctLabel(+$('rProg').value / 1000));
  $('rProg').onchange = () => eng && eng.seek(+$('rProg').value / 1000);

  // ======================================================================= Aa panel
  function renderAa() {
    const seg = (key, opts) => `<div class="seg">${opts.map(([v, l]) => `<button data-p="${key}" data-v="${v}" class="${String(prefs[key]) === String(v) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    const kind = eng ? eng.kind : '';
    $('aa').innerHTML = `
      <div class="r"><span>Theme</span>${seg('theme', [['light', 'Light'], ['sepia', 'Sepia'], ['dark', 'Dark']])}</div>
      ${kind === 'epub' || kind === 'flow' ? `
      <div class="r"><span>Font</span>${seg('font', [['original', 'Book'], ['serif', 'Serif'], ['sans', 'Sans'], ['mono', 'Mono']])}</div>
      <div class="r"><span>Size ${prefs.size}</span><input type="range" data-r="size" min="12" max="32" value="${prefs.size}"></div>
      <div class="r"><span>Spacing ${prefs.lh}</span><input type="range" data-r="lh" min="1" max="2.2" step="0.1" value="${prefs.lh}"></div>
      <div class="r"><span>Align</span>${seg('align', [['start', 'Left'], ['justify', 'Justified']])}</div>` : ''}
      ${kind === 'flow' ? `<div class="r"><span>Width</span><input type="range" data-r="width" min="480" max="1200" step="20" value="${prefs.width}"></div>` : ''}
      ${kind !== 'comic' ? `<div class="r"><span>Layout</span>${seg('flow', [['paged', 'Pages'], ['scroll', 'Scroll']])}</div>` : ''}
      ${kind === 'epub' ? `<div class="r"><span>Two pages</span>${seg('spread', [[true, 'On wide screens'], [false, 'Never']])}</div>` : ''}
      ${kind === 'pdf' ? `<div class="r"><span>Zoom</span>${seg('pdfZoom', [['width', 'Fit width'], ['page', 'Fit page']])}</div><div class="r"><span>${/^\d+$/.test(prefs.pdfZoom) ? prefs.pdfZoom + '%' : 'Custom'}</span><input type="range" data-r="pdfZoom" min="25" max="500" step="25" value="${/^\d+$/.test(prefs.pdfZoom) ? prefs.pdfZoom : 100}"></div>` : ''}
      ${kind === 'comic' ? `<div class="r"><span>Mode</span>${seg('comic', [['single', 'Pages'], ['strip', 'Vertical strip']])}</div>` : ''}
      ${kind === 'comic' || kind === 'epub' ? `<div class="r"><span>Direction</span>${seg('rtl', [[false, 'Left to right'], [true, 'Right to left']])}</div>` : ''}
      <div class="r"><span>Brightness</span><input type="range" data-r="bright" min="0.4" max="1" step="0.05" value="${prefs.bright}"></div>
      <div class="r" style="justify-content:flex-end"><button class="wd-btn wd-btn-sm" data-reset>Reset</button></div>`;
  }
  const savePrefs = debounce(() => wd.kv.set('readerPrefs', prefs).catch(() => {}), 400);
  function setPref(k, v) {
    if (k === 'size' || k === 'lh' || k === 'bright' || k === 'width') v = +v;
    if (k === 'spread' || k === 'rtl') v = v === true || v === 'true';
    if (k === 'pdfZoom') v = String(v);
    prefs[k] = v;
    applyChrome();
    if (eng && k !== 'bright') eng.applyPrefs();
    savePrefs();
  }
  $('rAa').onclick = () => { $('aa').hidden = !$('aa').hidden; if (!$('aa').hidden) renderAa(); };
  $('aa').addEventListener('click', (e) => {
    const b = e.target.closest('[data-p],[data-reset]');
    if (!b) return;
    if ('reset' in b.dataset) { prefs = { ...DEFAULT_PREFS }; applyChrome(); eng && eng.applyPrefs(); savePrefs(); }
    else setPref(b.dataset.p, b.dataset.v);
    renderAa();
  });
  $('aa').addEventListener('input', (e) => { const k = e.target.dataset.r; if (!k) return; setPref(k, e.target.value); e.target.previousElementSibling.textContent = k === 'size' ? `Size ${prefs.size}` : k === 'lh' ? `Spacing ${prefs.lh}` : k === 'pdfZoom' ? `${prefs.pdfZoom}%` : e.target.previousElementSibling.textContent; });

  // ======================================================================= side panel: contents, notes, search
  let searchHits = [], lastQ = '';
  function toggleSide(tab) {
    if (!$('side').hidden && sideTab === tab) { $('side').hidden = true; return; }
    sideTab = tab;
    $('side').hidden = false;
    renderSide();
    if (tab === 'search') setTimeout(() => $('sq')?.focus(), 30);
  }
  $('rToc').onclick = () => toggleSide('toc');
  $('rNotes').onclick = () => toggleSide('notes');
  $('rSearch').onclick = () => toggleSide('search');
  $('sideClose').onclick = () => ($('side').hidden = true);
  document.querySelector('#side .tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-st]'); if (b) { sideTab = b.dataset.st; renderSide(); } });
  function renderSide() {
    if (!eng) return;
    document.querySelectorAll('#side [data-st]').forEach((b) => b.classList.toggle('on', b.dataset.st === sideTab));
    const B = $('sideBody');
    if (sideTab === 'toc') {
      const ch = eng.chapter();
      B.innerHTML = eng.toc.length ? eng.toc.map((t, i) => `<button class="toc ${t.label === ch ? 'cur' : ''}" data-toc="${i}" style="padding-left:${8 + t.depth * 14}px">${esc(t.label)}${t.page ? `<span style="float:right;opacity:.6">${t.page}</span>` : ''}</button>`).join('') : '<p style="opacity:.7">This book has no table of contents.</p>';
    } else if (sideTab === 'notes') {
      const list = notes.slice().sort((a, b) => (a.pct || 0) - (b.pct || 0));
      B.innerHTML = list.map((h) => `<div class="an" data-an="${h._id}" style="--c:${h.type === 'bookmark' ? 'var(--wd-accent)' : COLORS[h.color] || COLORS.yellow}">
        ${h.type === 'bookmark' ? `<div>🔖 ${esc(h.chapter || 'Bookmark')}</div>` : `<q>${esc(h.text.slice(0, 280))}${h.text.length > 280 ? '…' : ''}</q>`}
        ${h.note ? `<div class="n">✎ ${esc(h.note)}</div>` : ''}
        <div style="font-size:11px;opacity:.6;margin-top:4px">${h.pct != null ? pctLabel(h.pct) : ''}${h.chapter && h.type !== 'bookmark' ? ' · ' + esc(h.chapter) : ''} <a href="#" data-del="${h._id}" style="float:right;color:inherit">Delete</a></div></div>`).join('') || '<p style="opacity:.7">Select text to highlight it in one of six colours and add notes. Press B to bookmark a page.</p>';
    } else {
      B.innerHTML = `<form id="sform" style="display:flex;gap:6px;margin-bottom:8px"><input class="wd-input" id="sq" placeholder="Search in this book" value="${esc(lastQ)}"><button class="rb">Go</button></form><div id="shits">${searchHits.length ? `<div style="font-size:12px;opacity:.7;margin-bottom:6px">${searchHits.length}${searchHits.length >= 300 ? '+' : ''} results</div>` + searchHits.map((h, i) => `<div class="hit" data-hit="${i}">${h.chapter ? `<div style="font-size:11px;opacity:.6">${esc(h.chapter)}</div>` : ''}${h.html}</div>`).join('') : lastQ ? '<p style="opacity:.7">No matches.</p>' : ''}</div>`;
      $('sform').onsubmit = async (e) => {
        e.preventDefault();
        lastQ = $('sq').value.trim();
        if (lastQ.length < 2) return;
        $('shits').innerHTML = '<p style="opacity:.7">Searching…</p>';
        searchHits = await eng.search(lastQ);
        renderSide();
      };
    }
  }
  $('sideBody').addEventListener('click', async (e) => {
    const del = e.target.closest('[data-del]');
    if (del) { e.preventDefault(); e.stopPropagation(); await removeNote(notes.find((x) => x._id === del.dataset.del)); return; }
    const t = e.target.closest('[data-toc]');
    if (t) { const it = eng.toc[+t.dataset.toc]; eng.goTo(it.page ? { page: it.page } : { href: it.href }); if (innerWidth < 760) $('side').hidden = true; return; }
    const a = e.target.closest('[data-an]');
    if (a) { const h = notes.find((x) => x._id === a.dataset.an); if (h) eng.goTo(h.loc); return; }
    const s = e.target.closest('[data-hit]');
    if (s) eng.goTo(searchHits[+s.dataset.hit].loc);
  });

  // ======================================================================= highlights, notes, bookmarks
  let popSel = null;
  function placeAt(el, rect) {
    el.hidden = false;
    const w = el.offsetWidth, h = el.offsetHeight;
    let left = rect.left + (rect.width || 0) / 2 - w / 2;
    left = Math.max(8, Math.min(innerWidth - w - 8, left));
    let top = rect.top - h - 10;
    if (top < 8) top = (rect.bottom || rect.top) + 10;
    el.style.left = `${left}px`;
    el.style.top = `${Math.min(innerHeight - h - 8, top)}px`;
  }
  const dots = (cur) => Object.entries(COLORS).map(([k, c]) => `<span class="dot ${k === cur ? 'on' : ''}" data-color="${k}" title="${k}" style="background:${c}"></span>`).join('');
  function showPop(sel, rect, clear) {
    if (!sel.text || !eng || !eng.highlights) return;
    popSel = { ...sel, clear };
    $('pop').innerHTML = `${dots()}<button data-a="note">✎ Note</button><button data-a="copy">Copy</button>${/^\S+$/.test(sel.text) && sel.text.length < 40 ? '<button data-a="define">Define</button>' : ''}<button data-a="speak">🔊</button><button data-a="card">Card</button>`;
    placeAt($('pop'), rect);
  }
  function onHighlightClick(h, rect) {
    popSel = { existing: h };
    $('pop').innerHTML = `${dots(h.color)}<button data-a="note">✎ ${h.note ? 'Edit note' : 'Note'}</button><button data-a="copy">Copy</button><button data-a="card">Card</button><button data-a="delete">Delete</button>`;
    placeAt($('pop'), rect);
  }
  function hidePop() { $('pop').hidden = true; popSel = null; }
  document.addEventListener('mousedown', (e) => { if (!$('pop').hidden && !e.target.closest('#pop')) setTimeout(() => { if (!getSelection().toString()) hidePop(); }, 200); if (!$('defBox').hidden && !e.target.closest('#defBox')) $('defBox').hidden = true; if (!$('aa').hidden && !e.target.closest('#aa,#rAa')) $('aa').hidden = true; });
  $('pop').addEventListener('mousedown', (e) => e.preventDefault());
  $('pop').addEventListener('click', async (e) => {
    const s = popSel;
    if (!s) return;
    const c = e.target.closest('[data-color]');
    const a = e.target.closest('[data-a]');
    if (c) {
      if (s.existing) { await annots.update(s.existing._id, { color: c.dataset.color }); s.existing.color = c.dataset.color; eng.draw(s.existing); }
      else await addHighlight(s, c.dataset.color);
      hidePop();
      return;
    }
    if (!a) return;
    const act = a.dataset.a;
    const text = s.existing ? s.existing.text : s.text;
    if (act === 'copy') { await navigator.clipboard.writeText(text).catch(() => {}); toast('Copied', 'ok'); s.clear && s.clear(); }
    if (act === 'note') { const h = s.existing || (await addHighlight(s, 'yellow')); if (h) editNote(h); }
    if (act === 'delete') await removeNote(s.existing);
    if (act === 'define') define(text, s);
    if (act === 'speak') tts.speakText(text);
    if (act === 'card') hooks.onCard({ text, book, chapter: s.existing ? s.existing.chapter : s.chapter, color: s.existing ? s.existing.color : 'yellow' });
    hidePop();
  });
  async function addHighlight(s, color) {
    // One highlight per passage: a selection overlapping an existing one (flowing text) replaces both with their union.
    let loc = s.loc, text = s.text;
    if (loc.start != null) {
      for (const h of notes.filter((x) => x.type === 'highlight' && x.loc.start != null && x.loc.start <= loc.end && x.loc.end >= loc.start)) {
        loc = { start: Math.min(loc.start, h.loc.start), end: Math.max(loc.end, h.loc.end) };
        await removeNote(h, true);
      }
      text = eng.kind === 'flow' ? $('flowStage').textContent.slice(loc.start, loc.end).trim() : text;
    }
    const h = await annots.insert({ bookId: book._id, bookTitle: book.title, author: book.author || '', type: 'highlight', color, text, note: '', loc, chapter: s.chapter || '', pct: s.pct });
    notes.push(h);
    s.clear && s.clear();
    eng.draw(h);
    if (!$('side').hidden && sideTab === 'notes') renderSide();
    return h;
  }
  async function removeNote(h, quiet) {
    if (!h) return;
    await annots.remove(h._id);
    notes = notes.filter((x) => x._id !== h._id);
    if (h.type === 'highlight') eng && eng.erase(h);
    if (!quiet && !$('side').hidden && sideTab === 'notes') renderSide();
  }
  let noteFor = null;
  function editNote(h) {
    noteFor = h;
    $('ntQuote').textContent = h.text.slice(0, 300);
    $('ntText').value = h.note || '';
    $('ntDelete').hidden = h.type !== 'highlight';
    $('dlgNote').showModal();
    $('ntText').focus();
  }
  $('ntCancel').onclick = () => $('dlgNote').close();
  $('ntSave').onclick = async () => { if (!noteFor || $('reader').hidden) return; noteFor.note = $('ntText').value.trim(); await annots.update(noteFor._id, { note: noteFor.note }); $('dlgNote').close(); if (!$('side').hidden) renderSide(); };
  $('ntDelete').onclick = async () => { await removeNote(noteFor); $('dlgNote').close(); };
  async function bookmarkHere() {
    if (!eng) return;
    const loc = eng.here();
    if (!loc) return;
    const pct = eng.herePct();
    const near = notes.find((x) => x.type === 'bookmark' && Math.abs((x.pct || 0) - pct) < 0.002);
    if (near) { await removeNote(near); toast('Bookmark removed'); return; }
    let snippet = '';
    try { snippet = (await eng.visibleText()).replace(/\s+/g, ' ').trim().slice(0, 140); } catch {}
    const h = await annots.insert({ bookId: book._id, bookTitle: book.title, author: book.author || '', type: 'bookmark', text: snippet, note: '', loc, chapter: eng.chapter() || (loc.page ? `Page ${loc.page}` : pctLabel(pct)), pct });
    notes.push(h);
    toast('Bookmarked', 'ok');
    if (!$('side').hidden && sideTab === 'notes') renderSide();
  }
  $('rBookmark').onclick = bookmarkHere;

  // ======================================================================= dictionary + vocabulary
  async function define(word, s) {
    const box = $('defBox');
    word = word.replace(/[^\p{L}'-]/gu, '').toLowerCase();
    box.innerHTML = `<b>${esc(word)}</b><p class="wd-muted">Looking up…</p>`;
    placeAt(box, $('pop').getBoundingClientRect());
    let entry = null;
    try {
      const r = await wd.net.fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`, { timeout: 15 });
      if (r.ok) entry = JSON.parse(r.text)[0];
    } catch {}
    if (!entry) {
      // Wiktionary fallback (many languages).
      try {
        const r = await wd.net.fetch(`https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(word)}`, { timeout: 15 });
        if (r.ok) {
          const j = JSON.parse(r.text);
          const langs = Object.values(j)[0] || [];
          entry = { word, phonetic: '', meanings: langs.slice(0, 3).map((m) => ({ partOfSpeech: m.partOfSpeech, definitions: (m.definitions || []).slice(0, 3).map((d) => ({ definition: d.definition.replace(/<[^>]+>/g, '') })) })) };
        }
      } catch {}
    }
    if (!entry || !entry.meanings || !entry.meanings.length) { box.innerHTML = `<b>${esc(word)}</b><p class="wd-muted">No definition found.</p>`; return; }
    const audio = (entry.phonetics || []).find((p) => p.audio);
    const first = entry.meanings[0].definitions[0].definition;
    box.innerHTML = `<div class="wd-row" style="gap:8px"><b style="font-size:17px">${esc(entry.word)}</b><span class="wd-muted">${esc(entry.phonetic || '')}</span>${audio ? `<button class="wd-btn wd-btn-sm wd-btn-ghost" id="defAudio">🔊</button>` : ''}<div class="wd-spacer"></div><button class="wd-btn wd-btn-sm wd-btn-primary" id="defSave">Save word</button></div>
      ${entry.meanings.slice(0, 3).map((m) => `<div style="margin-top:8px"><i class="wd-muted">${esc(m.partOfSpeech || '')}</i><ol style="margin:4px 0 0 18px;padding:0">${m.definitions.slice(0, 3).map((d) => `<li>${esc(d.definition)}${d.example ? `<div class="wd-muted wd-small">“${esc(d.example)}”</div>` : ''}</li>`).join('')}</ol></div>`).join('')}`;
    if (audio) $('defAudio').onclick = () => new Audio(audio.audio).play().catch(() => {});
    $('defSave').onclick = async () => {
      const exists = await vocab.find({ word: entry.word });
      if (!exists.length) await vocab.insert({ word: entry.word, phonetic: entry.phonetic || '', definition: first, meanings: entry.meanings.slice(0, 3).map((m) => ({ pos: m.partOfSpeech, defs: m.definitions.slice(0, 2).map((d) => d.definition) })), bookId: book._id, bookTitle: book.title, context: s && s.chapter ? s.chapter : '', due: new Date().toISOString(), interval: 0, ease: 2.5, reps: 0 });
      toast(exists.length ? 'Already in your vocabulary' : 'Saved to vocabulary', 'ok');
      $('defBox').hidden = true;
    };
  }

  // ======================================================================= read aloud
  const tts = (() => {
    const synth = window.speechSynthesis;
    const st = { on: false, paused: false, queue: [], voices: [], advancing: false };
    function loadVoices() {
      if (!synth) return;
      st.voices = synth.getVoices();
      wd.kv.get('ttsVoice', '').then((saved) => {
        $('ttsVoice').innerHTML = st.voices.map((v, i) => `<option value="${i}" ${v.name === saved ? 'selected' : ''}>${esc(v.name)} (${esc(v.lang)})</option>`).join('');
      });
    }
    if (synth) { loadVoices(); synth.onvoiceschanged = loadVoices; }
    const sentences = (t) => (t.replace(/\s+/g, ' ').match(/[^.!?…]+[.!?…]+["'”’)]*\s*|[^.!?…]+$/g) || []).map((s) => s.trim()).filter(Boolean);
    function say(text, onend) {
      const u = new SpeechSynthesisUtterance(text);
      const v = st.voices[+$('ttsVoice').value];
      if (v) u.voice = v;
      u.rate = +$('ttsRate').value;
      u.onend = onend;
      u.onerror = onend;
      synth.speak(u);
    }
    function pump() {
      if (!st.on || st.paused) return;
      const s = st.queue.shift();
      if (s) return say(s, pump);
      // Page done → turn the page and continue.
      st.advancing = true;
      eng && eng.next();
      setTimeout(() => { if (st.advancing) { st.advancing = false; readPage(); } }, 900);
    }
    async function readPage() {
      if (!eng) return stop();
      st.queue = sentences(await eng.visibleText());
      if (!st.queue.length) { if (eng.herePct() > 0.995) return stop(); return pump(); }
      pump();
    }
    function start() {
      if (!synth) return toast('Read aloud is not available on this device.', 'error');
      st.on = true; st.paused = false;
      $('ttsBar').hidden = false;
      $('ttsPause').textContent = '❚❚';
      $('rTts').classList.add('on');
      synth.cancel();
      readPage();
    }
    function stop() {
      st.on = false; st.queue = [];
      if (synth) synth.cancel();
      $('ttsBar').hidden = true;
      $('rTts').classList.remove('on');
    }
    $('rTts').onclick = () => (st.on ? stop() : start());
    $('ttsStop').onclick = stop;
    $('ttsPause').onclick = () => { if (st.paused) { st.paused = false; synth.resume(); $('ttsPause').textContent = '❚❚'; if (!synth.speaking) pump(); } else { st.paused = true; synth.pause(); $('ttsPause').textContent = '▶'; } };
    $('ttsVoice').onchange = () => { const v = st.voices[+$('ttsVoice').value]; if (v) wd.kv.set('ttsVoice', v.name); if (st.on) { synth.cancel(); readPage(); } };
    $('ttsRate').onchange = () => { if (st.on) { synth.cancel(); readPage(); } };
    return {
      get on() { return st.on; },
      stop,
      onPage() { if (st.on && st.advancing) { st.advancing = false; setTimeout(readPage, 250); } },
      speakText(t) { if (!synth) return; synth.cancel(); say(t, () => {}); },
    };
  })();

  // ======================================================================= speed reader (RSVP)
  const rsvp = (() => {
    let words = [], i = 0, timer = null, waitingPage = false;
    const orp = (w) => (w.length <= 1 ? 0 : w.length <= 5 ? 1 : w.length <= 9 ? 2 : w.length <= 13 ? 3 : 4);
    function show() {
      const w = words[i] || '';
      const k = orp(w);
      $('rsvpWord').innerHTML = `<span style="display:inline-block;text-align:right;width:8ch">${esc(w.slice(0, k))}</span><em>${esc(w[k] || '')}</em><span style="display:inline-block;width:12ch">${esc(w.slice(k + 1))}</span>`;
    }
    async function load() { words = (await eng.visibleText()).split(/\s+/).filter(Boolean); i = 0; show(); }
    function tick() {
      if (i >= words.length - 1) { waitingPage = true; eng.next(); return; }
      i++;
      show();
      const w = words[i] || '';
      const base = 60000 / +$('rsvpWpm').value;
      timer = setTimeout(tick, /[.!?;:]$/.test(w) ? base * 2.2 : /,$/.test(w) ? base * 1.5 : base * (w.length > 8 ? 1.3 : 1));
    }
    const play = () => { if (timer) { clearTimeout(timer); timer = null; $('rsvpPlay').textContent = '▶'; } else { $('rsvpPlay').textContent = '❚❚'; tick(); } };
    $('rRsvp').onclick = async () => { if (!eng) return; $('rsvp').hidden = false; await load(); };
    $('rsvpPlay').onclick = play;
    $('rsvpWpm').oninput = () => { $('rsvpWpmL').textContent = `${$('rsvpWpm').value} wpm`; wd.kv.set('rsvpWpm', +$('rsvpWpm').value); };
    wd.kv.get('rsvpWpm', 350).then((v) => { $('rsvpWpm').value = v; $('rsvpWpmL').textContent = `${v} wpm`; });
    function close() { clearTimeout(timer); timer = null; $('rsvp').hidden = true; $('rsvpPlay').textContent = '▶'; }
    $('rsvpClose').onclick = close;
    return { close, onPage() { if (waitingPage && !$('rsvp').hidden) { waitingPage = false; setTimeout(async () => { await load(); if (timer !== null || true) { timer = setTimeout(tick, 300); } }, 300); } } };
  })();

  return {
    init(h) { hooks = { ...hooks, ...h }; },
    open, close: () => close(), COLORS, THEMES, fb2ToHtml,
    get book() { return book; },
  };
})();
